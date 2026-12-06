import type {
  Attempt,
  AttemptVerdict,
  Candidate,
  CharacterDef,
  EvalResult,
  GeoVerdict,
  OrderVerdict,
  RuleProfile,
  SampleStepSpec,
  StrokeDef,
} from '../types';
import { MATCH, matchGesture, orientationScores, synthesizeStroke } from './geometry';

/** 求一套规则中每个笔的全部先行笔（约束边的传递闭包） */
export function buildPrereqMap(profile: RuleProfile): Map<string, Set<string>> {
  const direct = new Map<string, Set<string>>();
  for (const [a, b] of profile.before) {
    if (!direct.has(b)) direct.set(b, new Set());
    direct.get(b)!.add(a);
  }
  const closure = new Map<string, Set<string>>();
  const resolve = (id: string, seen: Set<string> = new Set()): Set<string> => {
    const cached = closure.get(id);
    if (cached) return cached;
    if (seen.has(id)) return new Set();
    seen.add(id);
    const out = new Set<string>();
    for (const pre of direct.get(id) ?? []) {
      out.add(pre);
      for (const p of resolve(pre, seen)) out.add(p);
    }
    closure.set(id, out);
    return out;
  };
  for (const b of direct.keys()) resolve(b);
  return closure;
}

export function computeAllowed(
  strokes: StrokeDef[],
  prereq: Map<string, Set<string>>,
  done: ReadonlySet<string>,
): string[] {
  return strokes
    .filter((s) => !done.has(s.id))
    .filter((s) => {
      const pre = prereq.get(s.id);
      if (!pre) return true;
      for (const p of pre) if (!done.has(p)) return false;
      return true;
    })
    .map((s) => s.id);
}

export function strokeById(char: CharacterDef, id: string | null | undefined): StrokeDef | null {
  if (!id) return null;
  return char.strokes.find((s) => s.id === id) ?? null;
}

export function strokeLabel(char: CharacterDef, id: string): string {
  const s = strokeById(char, id);
  return s ? `第${s.index}笔「${s.name}」` : `笔 ${id}`;
}

/** 易混邻笔判定：实际落到的笔与当前建议笔是否构成数据中声明的易混对（相交/平行挨近） */
function isJumpLike(char: CharacterDef, actualId: string, focusId: string | null): boolean {
  if (!focusId || actualId === focusId) return false;
  return (char.confusionPairs ?? []).some(
    ([a, b]) => (a === actualId && b === focusId) || (b === actualId && a === focusId),
  );
}

interface StateSnap {
  committed: string[];
  done: Set<string>;
}

function judgeOrder(
  char: CharacterDef,
  profile: RuleProfile,
  prereq: Map<string, Set<string>>,
  s: string,
  state: StateSnap,
): OrderVerdict {
  const allowedNow = computeAllowed(char.strokes, prereq, state.done);
  const base: OrderVerdict = {
    profileId: profile.id,
    outcome: 'correct',
    missing: [],
    message: '',
    allowedNext: allowedNow,
    committed: [...state.committed],
  };

  if (state.done.has(s)) {
    base.outcome = 'duplicate';
    base.message = `${strokeLabel(char, s)}已经完成，这是重复描画同一笔。`;
    return base;
  }

  const missing = [...(prereq.get(s) ?? [])].filter((p) => !state.done.has(p));
  if (missing.length > 0) {
    base.missing = missing;
    const names = missing.map((id) => strokeLabel(char, id)).join('、');
    if (profile.closing.includes(s)) {
      base.outcome = 'closing-early';
      base.message = `收尾过早：${strokeLabel(char, s)}是本字收尾笔，必须等 ${names} 全部结束后才能写。`;
    } else {
      base.outcome = 'early';
      base.message = `顺序与${profile.shortName}不符：${strokeLabel(char, s)}写早了，还需先完成 ${names}。`;
    }
    return base;
  }

  // 合法。再与解释甲（规范）的前置要求比较：若甲不允许而本解释允许 → 属于本套规则的换序
  const canonical = char.profiles[0];
  const canonicalPrereq = buildPrereqMap(canonical);
  const canonicalMissing = [...(canonicalPrereq.get(s) ?? [])].filter((p) => !state.done.has(p));
  if (profile.id !== 'A' && canonicalMissing.length > 0) {
    base.outcome = 'swap';
    const rule = profile.swapRules.find((r) => r.chains.some((chain) => chain.includes(s)));
    base.message = `按${profile.shortName}，这是允许的换序：${strokeLabel(char, s)}${
      rule ? `（${rule.label}）` : ''
    }。整段核对通过。`;
  } else {
    base.outcome = 'correct';
    base.message = `顺序正确：${strokeLabel(char, s)}在${profile.shortName}下可以写。`;
  }

  const nextDone = new Set(state.done);
  nextDone.add(s);
  base.allowedNext = computeAllowed(char.strokes, prereq, nextDone);
  base.committed = [...state.committed, s];
  return base;
}

function geoFromMatch(args: {
  char: CharacterDef;
  points: Attempt['points'];
  match: ReturnType<typeof matchGesture>;
  assignedId: string | null;
  wasPending: boolean;
  resolvedBy?: number;
  focusId: string | null;
  allowed: string[];
}): GeoVerdict {
  const { char, points, match, assignedId, wasPending, resolvedBy, focusId, allowed } = args;
  let orientation: GeoVerdict['orientation'] = null;
  let reversed = false;

  if (assignedId) {
    const stroke = strokeById(char, assignedId);
    if (stroke && match.status !== 'offpath') {
      const { forward, reverse } = orientationScores(points, stroke);
      orientation = reverse < forward ? 'reverse' : 'forward';
      reversed = forward - reverse > MATCH.reverseMargin;
    }
  } else if (match.best) {
    orientation = match.best.orientation;
    reversed = match.best.orientation === 'reverse' && match.best.score < MATCH.offPathScore;
  }

  const landedOther = !!assignedId && !allowed.includes(assignedId);
  const jumpLike = !!assignedId && isJumpLike(char, assignedId, focusId);

  return {
    status: match.status,
    strokeId: assignedId,
    orientation,
    reversed,
    landedOther,
    jumpLike,
    wasPending,
    candidateIds: match.status === 'ambiguous' ? match.candidates.map((c) => c.strokeId) : [],
    resolvedBy,
  };
}

interface PendingState {
  index: number;
  candidates: Candidate[];
  state: StateSnap;
}

/** 用后续一笔的识别结果 + 规则一致性，在两个候选中选出待判断笔的归属 */
function resolvePending(
  pending: PendingState,
  currentMatch: ReturnType<typeof matchGesture>,
  profile: RuleProfile,
  prereq: Map<string, Set<string>>,
): { assign: Candidate } {
  let bestChoice = pending.candidates[0];
  let bestPenalty = Infinity;

  for (const c of pending.candidates) {
    const doneBranch = new Set(pending.state.done);
    doneBranch.add(c.strokeId);
    let penalty = c.score * 0.05; // 几何贴合度作为平局依据

    const t = currentMatch.best?.strokeId ?? null;
    if (t) {
      if (doneBranch.has(t)) penalty += 5; // 后续笔与待判断笔被认成同一笔 → 矛盾
      const missing = [...(prereq.get(t) ?? [])].filter((p) => !doneBranch.has(p));
      penalty += missing.length * 3;
      penalty += (currentMatch.best?.score ?? 6) * 0.02;
    }
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestChoice = c;
    }
  }
  return { assign: bestChoice };
}

function buildSummary(
  char: CharacterDef,
  v: Pick<AttemptVerdict, 'attemptIndex' | 'attemptId' | 'geo' | 'order'>,
  candidates?: Candidate[],
): string {
  const { geo, order } = v;
  let head: string;
  if (geo.wasPending && geo.resolvedBy !== undefined && geo.strokeId) {
    head = `第 ${v.attemptIndex + 1} 笔为模糊笔道，经第 ${geo.resolvedBy + 1} 笔区分 → ${strokeLabel(char, geo.strokeId)}`;
  } else if (geo.status === 'ambiguous') {
    const names = (candidates ?? []).map((c) => strokeLabel(char, c.strokeId)).join(' / ');
    head = `第 ${v.attemptIndex + 1} 笔模糊，可能是 ${names}，待后续区分`;
  } else if (!geo.strokeId) {
    head = `第 ${v.attemptIndex + 1} 笔未贴合笔道`;
  } else {
    const s = strokeLabel(char, geo.strokeId);
    // 几何识别只陈述「落到哪笔、方向如何」；顺序问题交给 order.message，
    // 跳笔/串邻笔由日志徽章按 confusionPairs 单独提示，避免冲淡「收尾过早」等主诊断
    if (geo.reversed) head = `第 ${v.attemptIndex + 1} 笔落在${s}位置，但运笔方向反了（应起笔→收笔）`;
    else head = `第 ${v.attemptIndex + 1} 笔识别为${s}（${geo.orientation === 'reverse' ? '反向' : '顺向'}运笔）`;
  }
  return `${head}。顺序核对（${order.profileId === 'A' ? '解释甲' : '解释乙'}）：${order.message}`;
}

/**
 * 对某字的整段比划，按指定解释从头核对。
 * 纯函数：撤销一笔 / 切换解释时直接重算，历史判定整体回退或重新核对。
 */
export function evaluateCharacter(
  char: CharacterDef,
  attempts: Attempt[],
  profile: RuleProfile,
): EvalResult {
  const prereq = buildPrereqMap(profile);
  const verdicts: AttemptVerdict[] = [];
  const committed: string[] = [];
  const done = new Set<string>();
  let pending: PendingState | null = null;
  let pendingIndex: number | null = null;

  const focusOf = (doneSet: ReadonlySet<string>): string | null => {
    const allowed = computeAllowed(char.strokes, prereq, doneSet);
    return (
      char.strokes
        .filter((s) => allowed.includes(s.id))
        .sort((a, b) => a.index - b.index)[0]?.id ?? null
    );
  };

  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i];
    const match = matchGesture(attempt.points, char.strokes);

    // —— 上一笔若处于待判断，先用本笔区分并回填其判定 ——
    if (pending) {
      const { assign } = resolvePending(pending, match, profile, prereq);
      const pState = pending.state;
      const pOrder = judgeOrder(char, profile, prereq, assign.strokeId, pState);
      const pGeo = geoFromMatch({
        char,
        points: attempts[pending.index].points,
        match: { status: 'ambiguous', candidates: pending.candidates, best: pending.candidates[0] },
        assignedId: assign.strokeId,
        wasPending: true,
        resolvedBy: i,
        focusId: focusOf(pState.done),
        allowed: computeAllowed(char.strokes, prereq, pState.done),
      });
      const pVerdict: AttemptVerdict = {
        attemptIndex: pending.index,
        attemptId: attempts[pending.index].id,
        geo: pGeo,
        order: pOrder,
        summary: '',
      };
      pVerdict.summary = buildSummary(char, pVerdict, pending.candidates);
      verdicts[pending.index] = pVerdict;

      committed.push(assign.strokeId);
      done.add(assign.strokeId);
      pending = null;
      pendingIndex = null;
    }

    const state: StateSnap = { committed: [...committed], done: new Set(done) };
    const allowedBefore = computeAllowed(char.strokes, prereq, done);
    const focusBefore = focusOf(done);

    // —— 本笔为模糊笔道：挂起 ——
    if (match.status === 'ambiguous' && match.candidates.length >= 2) {
      const order: OrderVerdict = {
        profileId: profile.id,
        outcome: 'pending',
        missing: [],
        message: `笔道与 ${match.candidates.map((c) => strokeLabel(char, c.strokeId)).join('、')} 都相近，先挂起；再写一笔即可区分。`,
        allowedNext: allowedBefore,
        committed: [...committed],
      };
      const geo: GeoVerdict = {
        status: 'ambiguous',
        strokeId: null,
        orientation: match.best?.orientation ?? null,
        reversed: false,
        landedOther: false,
        jumpLike: false,
        wasPending: true,
        candidateIds: match.candidates.map((c) => c.strokeId),
      };
      const verdict: AttemptVerdict = {
        attemptIndex: i,
        attemptId: attempt.id,
        geo,
        order,
        summary: buildSummary(char, { attemptIndex: i, attemptId: attempt.id, geo, order }, match.candidates),
      };
      verdicts.push(verdict);
      pending = { index: i, candidates: match.candidates, state };
      pendingIndex = i;
      continue;
    }

    // —— 未贴合任何笔道 ——
    if (match.status === 'offpath' || !match.best) {
      const order: OrderVerdict = {
        profileId: profile.id,
        outcome: 'early',
        missing: [],
        message: '轨迹没有贴合任何内置笔道，请沿浅色笔道重新比划。',
        allowedNext: allowedBefore,
        committed: [...committed],
      };
      const geo = geoFromMatch({
        char,
        points: attempt.points,
        match,
        assignedId: null,
        wasPending: false,
        focusId: focusBefore,
        allowed: allowedBefore,
      });
      const verdict: AttemptVerdict = {
        attemptIndex: i,
        attemptId: attempt.id,
        geo,
        order,
        summary: buildSummary(char, { attemptIndex: i, attemptId: attempt.id, geo, order }),
      };
      verdicts.push(verdict);
      continue;
    }

    // —— 正常识别到一笔 ——
    const assignedId = match.best.strokeId;
    const geo = geoFromMatch({
      char,
      points: attempt.points,
      match,
      assignedId,
      wasPending: false,
      focusId: focusBefore,
      allowed: allowedBefore,
    });
    const order = judgeOrder(char, profile, prereq, assignedId, state);

    // 按学生实际所写落定状态（顺序错误也保留，便于逐笔核对；撤销即整体回退）
    if (order.outcome !== 'duplicate') {
      committed.push(assignedId);
      done.add(assignedId);
    }

    const verdict: AttemptVerdict = {
      attemptIndex: i,
      attemptId: attempt.id,
      geo,
      order,
      summary: buildSummary(char, { attemptIndex: i, attemptId: attempt.id, geo, order }),
    };
    verdicts.push(verdict);
  }

  return {
    profileId: profile.id,
    verdicts,
    committed,
    done: [...done],
    allowedNext: computeAllowed(char.strokes, prereq, done),
    focusStrokeId: focusOf(done),
    pendingIndex,
  };
}

/** 按示例脚本合成一次会话的全部 Attempt */
export function buildSampleAttempts(
  char: CharacterDef,
  sampleId: string,
  makeId: () => string,
  now: number,
): Attempt[] {
  const sample = char.samples.find((s) => s.id === sampleId);
  if (!sample) return [];
  return sample.steps.map((step: SampleStepSpec, i: number) => ({
    id: makeId(),
    charId: char.id,
    points: synthesizeWithSeed(char.strokes, step, `${char.id}:${sample.id}:${i}`),
    createdAt: now + i * 1200,
    source: 'sample' as const,
    sampleId: sample.id,
    sampleLabel: sample.title,
  }));
}

function synthesizeWithSeed(strokes: StrokeDef[], step: SampleStepSpec, seedKey: string) {
  let seed = 0;
  for (let i = 0; i < seedKey.length; i++) seed = (seed * 31 + seedKey.charCodeAt(i)) >>> 0;
  return synthesizeStroke(strokes, step, seed + 1);
}
