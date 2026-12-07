import type {
  CaseMode,
  CycleInfo,
  FakeFile,
  OverrideMap,
  PlanStep,
  PreviewIssue,
  PreviewResult,
  PreviewRow,
  Rule,
  RenamePlan,
  StaleProblem,
} from './types';

/* ---------------- 名字工具 ---------------- */

/** 目录规则下用于判同的键：不区分大小写时全部小写 */
export function nameKey(name: string, mode: CaseMode): string {
  return mode === 'insensitive' ? name.toLowerCase() : name;
}

/** 拆分主名与扩展名（扩展名含点；没有点时 ext 为 ''） */
export function splitExt(name: string): { base: string; ext: string } {
  const idx = name.lastIndexOf('.');
  if (idx <= 0) return { base: name, ext: '' };
  return { base: name.slice(0, idx), ext: name.slice(idx) };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 编号格式化：start + index*step，按 pad 补零 */
export function formatNumber(start: number, step: number, index: number, pad: number): string {
  const n = start + index * step;
  const digits = Math.max(0, Math.floor(pad));
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(n));
  const s = String(abs);
  return sign + (digits > s.length ? '0'.repeat(digits - s.length) + s : s);
}

/** 对一段文本应用单条规则；seqIndex 是该项在当前顺序中的 0-based 位置 */
export function applyRuleText(text: string, rule: Rule, seqIndex: number): string {
  if (!rule.enabled) return text;
  switch (rule.kind) {
    case 'stripPrefix': {
      if (rule.text && text.startsWith(rule.text)) return text.slice(rule.text.length);
      return text;
    }
    case 'stripSuffix': {
      if (rule.text && text.endsWith(rule.text)) return text.slice(0, text.length - rule.text.length);
      return text;
    }
    case 'replace': {
      if (rule.find === '') return text;
      const re = new RegExp(escapeRegExp(rule.find), rule.caseSensitive ? 'g' : 'gi');
      // 用函数替换，避免 replacement 中的 $ 被当作反向引用
      return text.replace(re, () => rule.replacement);
    }
    case 'number': {
      const num = formatNumber(rule.start, rule.step, seqIndex, rule.pad);
      const sep = rule.separator ?? '';
      return rule.placement === 'prefix' ? `${num}${sep}${text}` : `${text}${sep}${num}`;
    }
  }
}

/** 按规则顺序对文件名生成规则结果；keepExtension=true 时扩展名不参与规则 */
export function applyRulesToFile(fileName: string, rules: Rule[], seqIndex: number, keepExtension: boolean): string {
  const { base, ext } = splitExt(fileName);
  const working = keepExtension ? base : fileName;
  let out = working;
  for (const rule of rules) out = applyRuleText(out, rule, seqIndex);
  return keepExtension ? out + ext : out;
}

/* ---------------- 预览计算与问题分类 ---------------- */

export interface ComputePreviewArgs {
  files: FakeFile[];
  /** 已按当前排序排好序的选中文件（编号顺序就是这个数组的顺序） */
  orderedSelected: FakeFile[];
  rules: Rule[];
  overrides: OverrideMap;
  caseMode: CaseMode;
  /** 扩展名是否保持原样（默认 true） */
  keepExtension: boolean;
  /** 上一次排序/筛选基线的规则结果，用于标出“编号重算后变了”的项 */
  previousRuleNames?: Record<string, string>;
}

interface OccGroup {
  key: string;
  names: string[];
  ids: string[];
}

function occupancy(files: FakeFile[], mode: CaseMode): Map<string, OccGroup> {
  const map = new Map<string, OccGroup>();
  for (const f of files) {
    const key = nameKey(f.name, mode);
    const g = map.get(key);
    if (g) {
      g.names.push(f.name);
      g.ids.push(f.id);
    } else {
      map.set(key, { key, names: [f.name], ids: [f.id] });
    }
  }
  return map;
}

function makeIssue(
  code: PreviewIssue['code'],
  level: PreviewIssue['level'],
  title: string,
  message: string,
  relatedIds?: string[],
  names?: string[],
): PreviewIssue {
  return { code, level, title, message, relatedIds, names };
}

/** 在依赖图上找循环：i 的目标名恰好是 j 的当前名 => 边 i→j（j 占着 i 想要的名字） */
function detectCycles(
  rows: PreviewRow[],
  occ: Map<string, OccGroup>,
  mode: CaseMode,
): CycleInfo[] {
  const movingIds = new Set(
    rows.filter((r) => r.targetName !== r.currentName).map((r) => r.id),
  );
  // 邻接表
  const adj = new Map<string, string[]>();
  const rowById = new Map(rows.map((r) => [r.id, r]));
  for (const r of rows) {
    if (!movingIds.has(r.id)) continue;
    const targetKey = nameKey(r.targetName, mode);
    const g = occ.get(targetKey);
    const neighbors = (g?.ids ?? []).filter((id) => movingIds.has(id) && id !== r.id);
    // 自环：目标键等于自己当前键但全名不同（不区分大小写下的仅大小写变化）
    if (g && g.ids.includes(r.id) && nameKey(r.currentName, mode) === targetKey && r.targetName !== r.currentName) {
      adj.set(r.id, [r.id]);
    } else if (neighbors.length > 0) {
      adj.set(r.id, neighbors);
    }
  }

  const cycles: CycleInfo[] = [];
  const visited = new Set<string>();
  const stack: string[] = [];
  const stackPos = new Map<string, number>();

  const dfs = (id: string) => {
    visited.add(id);
    stackPos.set(id, stack.length);
    stack.push(id);
    for (const next of adj.get(id) ?? []) {
      if (next === id) {
        // 自环（仅大小写）
        const r = rowById.get(id)!;
        cycles.push({
          ids: [id],
          chain: [r.currentName, r.targetName],
          length: 1,
          kind: 'case-self',
        });
        continue;
      }
      if (!visited.has(next)) dfs(next);
      else if (stackPos.has(next)) {
        const start = stackPos.get(next)!;
        const cycleIds = stack.slice(start);
        // 只收录“回到起点”的环，避免重复
        if (adj.get(cycleIds[cycleIds.length - 1])?.includes(next)) {
          // 闭环名字链：[起点当前名, 第 0 项目标名(=下一项当前名), ..., 回到起点名]
          const chain: string[] = [rowById.get(cycleIds[0])!.currentName];
          for (const cid of cycleIds) chain.push(rowById.get(cid)!.targetName);
          cycles.push({
            ids: cycleIds,
            chain,
            length: cycleIds.length,
            kind: cycleIds.length === 2 ? 'swap' : 'multi',
          });
        }
      }
    }
    stack.pop();
    stackPos.delete(id);
  };
  for (const id of movingIds) if (!visited.has(id)) dfs(id);

  // 去重（同一环可能被多个起点触发）
  const seen = new Set<string>();
  return cycles.filter((c) => {
    const k = [...c.ids].sort().join('|') + (c.length === 1 ? `#${c.ids[0]}` : '');
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function computePreview(args: ComputePreviewArgs): PreviewResult {
  const { files, orderedSelected, rules, overrides, caseMode, keepExtension, previousRuleNames } = args;
  const filesById = new Map(files.map((f) => [f.id, f]));
  const occ = occupancy(files, caseMode);

  const rows: PreviewRow[] = orderedSelected.map((file, index) => {
    const ruleName = applyRulesToFile(file.name, rules, index, keepExtension);
    const manualOverride = overrides[file.id];
    const manual = typeof manualOverride === 'string' && manualOverride.trim() !== '';
    const targetName = manual ? manualOverride.trim() : ruleName;
    const { base: targetBase } = splitExt(targetName);
    const numberRule = rules.find((r) => r.kind === 'number' && r.enabled);
    const numberValue =
      numberRule && numberRule.kind === 'number'
        ? formatNumber(numberRule.start, numberRule.step, index, numberRule.pad)
        : undefined;

    const prev = previousRuleNames?.[file.id];
    const changedFrom = prev && prev !== ruleName ? prev : undefined;

    const row: PreviewRow = {
      id: file.id,
      currentName: file.name,
      base: splitExt(file.name).base,
      ext: splitExt(file.name).ext,
      ruleBase: splitExt(ruleName).base,
      ruleName,
      targetName,
      targetBase,
      manual,
      numberValue: numberValue === undefined ? undefined : Number(numberValue),
      issues: [],
      changedFrom,
    };
    return row;
  });

  const issues: PreviewIssue[] = [];
  const rowsById = new Map(rows.map((r) => [r.id, r]));

  // 1) 目标名为空
  for (const r of rows) {
    if (r.targetName.trim() === '') {
      const iss = makeIssue('empty-name', 'error', '目标名为空', `「${r.currentName}」的目标名是空的，无法执行。`, [r.id]);
      r.issues.push(iss);
      issues.push(iss);
    }
  }

  // 2) 多项抢同一个目标名（按目录大小写规则判同）
  const targetGroups = new Map<string, PreviewRow[]>();
  for (const r of rows) {
    if (r.targetName.trim() === '') continue;
    const key = nameKey(r.targetName, caseMode);
    const g = targetGroups.get(key);
    if (g) g.push(r);
    else targetGroups.set(key, [r]);
  }
  for (const [key, group] of targetGroups) {
    if (group.length < 2) continue;
    const ids = group.map((r) => r.id);
    const names = group.map((r) => r.targetName);
    const distinctDisplay = new Set(names.map((n) => n));
    const iss = makeIssue(
      'duplicate-target',
      'error',
      '多项抢同一个名字',
      distinctDisplay.size === 1
        ? `有 ${group.length} 项的目标名都是「${names[0]}」（${caseMode === 'insensitive' ? '不区分大小写规则下' : '当前规则下'}判为同名）。一次改名后只能留下一个文件，必须把目标改开。`
        : `有 ${group.length} 项的目标在当前${caseMode === 'insensitive' ? '不区分大小写' : '区分大小写'}规则下同名（${names.join(' / ')}）。必须消除冲突才能执行。`,
      ids,
      names,
    );
    issues.push(iss);
    group.forEach((r) => r.issues.push(iss));
    void key;
  }

  // 3) 目标名撞到目录中“不会移动”的文件（未选，或选了但目标与原名相同）
  const movingIdSet = new Set(rows.filter((r) => r.targetName !== r.currentName).map((r) => r.id));
  for (const r of rows) {
    if (r.targetName.trim() === '') continue;

    // 4) 仅大小写变化：是否“只有大小写不同”按小写比较识别（与目录规则无关）；
    //    严重程度与是否需要中转则由目录大小写规则决定。
    const caseOnlyByText =
      r.currentName.toLowerCase() === r.targetName.toLowerCase() && r.currentName !== r.targetName;
    if (caseOnlyByText) {
      const iss =
        caseMode === 'insensitive'
          ? makeIssue(
              'case-only-change',
              'warn',
              '仅大小写变化（当前规则视为同名）',
              `「${r.currentName}」→「${r.targetName}」只有大小写不同。在不区分大小写的目录规则下两者判为同一个名字，直接改可能被系统当作无变化；清单会安排临时名中转，分两步完成。`,
              [r.id],
              [r.currentName, r.targetName],
            )
          : makeIssue(
              'case-only-change',
              'info',
              '仅大小写变化（当前规则视为不同名）',
              `「${r.currentName}」→「${r.targetName}」只有大小写不同。当前目录规则区分大小写，二者是不同名字，可以直接改名；若把目录规则切到不区分大小写，就需要临时名中转。`,
              [r.id],
              [r.currentName, r.targetName],
            );
      r.issues.push(iss);
      issues.push(iss);
    }

    const targetKey = nameKey(r.targetName, caseMode);
    const g = occ.get(targetKey);
    if (!g) continue;
    const blockers = g.ids.filter((id) => id !== r.id && !movingIdSet.has(id));
    for (const bid of blockers) {
      const bf = filesById.get(bid)!;
      const iss = makeIssue(
        'collision-stationary',
        'error',
        '撞到不会移动的文件',
        `「${r.currentName}」要改成「${r.targetName}」，但这个名字已被${
          rowsById.has(bid) ? '已勾选但本次不改名的' : '未勾选的'
        }文件「${bf.name}」占用；该文件不在改名清单里，直接执行会覆盖它。`,
        [r.id, bid],
        [r.targetName, bf.name],
      );
      r.issues.push(iss);
      issues.push(iss);
    }
  }

  // 5) 目录中已存在的仅大小写变体对（按当前规则聚合）
  for (const g of occ.values()) {
    const distinct = new Set(g.names);
    if (distinct.size > 1) {
      const iss = makeIssue(
        'case-variant-in-dir',
        caseMode === 'insensitive' ? 'warn' : 'info',
        '目录中存在大小写变体',
        caseMode === 'insensitive'
          ? `目录里同时有 ${g.names.join('、')}，在不区分大小写规则下它们会被视为同一个名字，任何指向该键的改名都要小心覆盖。`
          : `目录里有 ${g.names.join('、')}，在区分大小写规则下它们是两个独立文件；切换规则后判定会变化。`,
        g.ids,
        g.names,
      );
      issues.push(iss);
    }
  }

  // 6) 互换 / 多向循环（可安全中转）
  const cycles = detectCycles(rows, occ, caseMode);
  for (const c of cycles) {
    const memberRows = c.ids.map((id) => rowsById.get(id)!).filter(Boolean);
    const label =
      c.kind === 'swap'
        ? '两项互换名字'
        : c.kind === 'multi'
          ? `${c.length} 项互相占用（循环）`
          : '大小写自循环';
    const message =
      c.kind === 'case-self'
        ? `「${c.chain[0]}」与「${c.chain[1]}」仅大小写不同且在当前规则下同名，需要临时名中转。`
        : `检测到${label}：${c.chain.join(' → ')}。这不是真正的重名冲突（每个目标名只有一个归属），清单会用唯一临时名打断循环，按顺序中转/归位，避免第一张直接覆盖第二张。`;
    const iss = makeIssue(
      c.kind === 'swap' ? 'swap-cycle' : 'multi-cycle',
      'info',
      label,
      message,
      c.ids,
      c.chain,
    );
    issues.push(iss);
    memberRows.forEach((r) => r.issues.push(iss));
  }

  // 7) 无变化项
  for (const r of rows) {
    if (r.targetName === r.currentName && r.issues.length === 0) {
      const iss = makeIssue('unchanged', 'info', '名字不变', `「${r.currentName}」的目标名与当前一致，清单中不会产生操作。`, [r.id]);
      r.issues.push(iss);
      issues.push(iss);
    }
  }

  const groups: Record<string, PreviewIssue[]> = {};
  for (const iss of issues) {
    (groups[iss.code] ??= []).push(iss);
  }

  const hasError = issues.some((i) => i.level === 'error');
  return { rows, issues, groups, hasError, cycles };
}

/* ---------------- 有序执行清单（含临时名中转调度） ---------------- */

const TEMP_MARKER = '~tmp-rn-';

export function isTempName(name: string): boolean {
  return name.includes(TEMP_MARKER);
}

function uniqueTempName(ext: string, counter: number, salt: string, live: Map<string, string>, mode: CaseMode): string {
  for (let i = 0; i < 1000; i += 1) {
    const candidate = `${TEMP_MARKER}${counter}-${salt}-${i}${ext}`;
    let clash = false;
    for (const n of live.values()) {
      if (nameKey(n, mode) === nameKey(candidate, mode)) {
        clash = true;
        break;
      }
    }
    if (!clash) return candidate;
  }
  return `${TEMP_MARKER}${counter}-${salt}-x${Date.now().toString(36)}${ext}`;
}

export interface BuildPlanArgs {
  scenarioId: string;
  caseMode: CaseMode;
  keepExtension: boolean;
  files: FakeFile[];
  preview: PreviewResult;
  rules: Rule[];
  overrides: OverrideMap;
  orderIds: string[];
}

export function buildPlan(args: BuildPlanArgs): RenamePlan {
  const { scenarioId, caseMode, keepExtension, files, preview, rules, overrides, orderIds } = args;
  const planId = `plan_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const baseline: Record<string, string> = {};
  for (const f of files) baseline[f.id] = f.name;

  const rowById = new Map(preview.rows.map((r) => [r.id, r]));
  // 有实际变化的项才进入清单
  const movers = preview.rows.filter((r) => r.targetName !== r.currentName);

  const live = new Map<string, string>(files.map((f) => [f.id, f.name]));
  const steps: PlanStep[] = [];
  const staged = new Set<string>();
  const done = new Set<string>();
  let counter = 0;
  let guard = 0;

  const occupants = (target: string): string[] => {
    const key = nameKey(target, caseMode);
    const ids: string[] = [];
    for (const [id, name] of live) if (nameKey(name, caseMode) === key) ids.push(id);
    return ids;
  };

  const emit = (step: Omit<PlanStep, 'no'>) => {
    steps.push({ ...step, no: steps.length + 1 });
  };

  while (done.size < movers.length && guard < 10000) {
    guard += 1;
    let acted = false;

    // 阶段三优先：已中转的文件，目标一空出来就归位
    for (const m of movers) {
      if (!staged.has(m.id) || done.has(m.id)) continue;
      if (occupants(m.targetName).length === 0) {
        const from = live.get(m.id)!;
        emit({
          kind: 'finish-temp',
          fileId: m.id,
          from,
          to: m.targetName,
          phase: '第三步 · 临时名归位到最终目标',
          title: `归位：${from}  →  ${m.targetName}`,
          detail: `循环已被前面的中转/改名解开，「${rowById.get(m.id)!.currentName}」现在可以从临时名改为最终目标名。`,
        });
        live.set(m.id, m.targetName);
        done.add(m.id);
        acted = true;
        break;
      }
    }
    if (acted) continue;

    // 阶段二：目标名当前空闲的项，直接改名（拓扑顺序：占着目标的文件先走）
    for (const m of movers) {
      if (staged.has(m.id) || done.has(m.id)) continue;
      if (occupants(m.targetName).length === 0) {
        const from = live.get(m.id)!;
        emit({
          kind: 'direct-rename',
          fileId: m.id,
          from,
          to: m.targetName,
          phase: '第二步 · 按占用顺序直接改名',
          title: `改名：${from}  →  ${m.targetName}`,
          detail: `目标名「${m.targetName}」此刻已没有占用者（占用它的文件已在前面改走），可以安全直接改名。`,
        });
        live.set(m.id, m.targetName);
        done.add(m.id);
        acted = true;
        break;
      }
    }
    if (acted) continue;

    // 阶段一：所有剩余项的目标都被占（形成循环或大小写同名）→ 选顺序最靠前的一项中转
    const victim = movers.find((m) => !staged.has(m.id) && !done.has(m.id));
    if (!victim) {
      // 理论上不会到这；保险起见把剩余标记完成以免死循环
      movers.forEach((m) => done.add(m.id));
      break;
    }
    counter += 1;
    const ext = splitExt(victim.currentName).ext;
    const salt = victim.id.replace(/[^a-z0-9]/gi, '').slice(-5) || 'f';
    const temp = uniqueTempName(ext, counter, salt, live, caseMode);
    const from = live.get(victim.id)!;
    emit({
      kind: 'stage-temp',
      fileId: victim.id,
      from,
      to: temp,
      phase: '第一步 · 临时名中转（打断互换/多向循环）',
      title: `中转：${from}  →  ${temp}`,
      detail:
        caseMode === 'insensitive' && nameKey(victim.targetName, caseMode) === nameKey(victim.currentName, caseMode)
          ? `目标与原名仅大小写不同，在不区分大小写规则下判为同名；先改成唯一临时名，稍后再归位，避免被系统当成无变化。`
          : `它的目标名正被另一个待改名文件占用，直接改会覆盖对方；先移到唯一临时名腾出原名，循环就此断开。`,
    });
    live.set(victim.id, temp);
    staged.add(victim.id);
    acted = true;
  }

  const targets: Record<string, string> = {};
  for (const r of preview.rows) targets[r.id] = r.targetName;

  const plan: RenamePlan = {
    id: planId,
    createdAt: Date.now(),
    scenarioId,
    caseMode,
    keepExtension,
    baseline,
    steps,
    preview,
    rules: rules.map((r) => ({ ...r })),
    overrides: { ...overrides },
    orderIds: orderIds.slice(),
    targets,
    hasCycles: preview.cycles.length > 0,
    staleProblems: [],
  };
  return plan;
}

/** 生成给人看的计划叙述（互换/三项互占如何避免覆盖） */
export function summarizePlan(plan: RenamePlan): string {
  const { preview, steps } = plan;
  const stageCount = steps.filter((s) => s.kind === 'stage-temp').length;
  const directCount = steps.filter((s) => s.kind === 'direct-rename').length;
  const finishCount = steps.filter((s) => s.kind === 'finish-temp').length;
  const parts: string[] = [];
  for (const c of preview.cycles) {
    if (c.kind === 'swap') {
      parts.push(`检测到两项互换（${c.chain.join('、')}）：清单先用临时名把其中一项挪开，让另一项先改到腾出的原名，最后第一项再归位`);
    } else if (c.kind === 'multi') {
      parts.push(`检测到 ${c.length} 项互相占用（${c.chain.join('、')}）：从中断环上最靠前的一项开始临时中转，其余项按“谁腾出名字谁先改”的顺序依次落位，最后中转项归位`);
    } else {
      parts.push(`检测到仅大小写变化（${c.chain.join(' → ')}）：经临时名中转分两步完成`);
    }
  }
  let text = parts.length ? parts.join('；') + '。' : '没有循环占用：各项目标名互不冲突，按占用依赖顺序直接改名即可。';
  text += ` 清单共 ${steps.length} 个有序操作（直接改名 ${directCount} 步、临时中转 ${stageCount} 步、临时归位 ${finishCount} 步），每一步执行前都会核对起点名。`;
  return text;
}

/* ---------------- 计划陈旧检查（预览后目录被模拟外部改动） ---------------- */

export function checkPlanStale(plan: RenamePlan, files: FakeFile[]): StaleProblem[] {
  const problems: StaleProblem[] = [];
  const currentById = new Map(files.map((f) => [f.id, f]));
  const participantIds = new Set(plan.steps.map((s) => s.fileId));
  const baselineIds = new Set(Object.keys(plan.baseline));

  // 1) 计划顺序预检：逐步核对起点名，并检查目标名是否被“计划外的当前文件”占据。
  //    按清单顺序模拟时，互换/循环中计划内的占用者会在前面的步骤里移走，不会误报。
  const live = new Map<string, string>(files.map((f) => [f.id, f.name]));
  let chainBroken = false;
  for (const step of plan.steps) {
    if (chainBroken) break;
    const curName = live.get(step.fileId);
    if (!currentById.has(step.fileId)) {
      problems.push({
        code: 'source-missing',
        message: `第 ${step.no} 步的文件「${plan.baseline[step.fileId] ?? step.from}」已不在模拟目录中，该步起点不成立。`,
        stepNo: step.no,
        relatedIds: [step.fileId],
      });
      chainBroken = true;
      break;
    }
    if (curName !== step.from) {
      problems.push({
        code: 'source-renamed',
        message: `第 ${step.no} 步起点核对失败：清单要求「${step.from}」，目录中当前是「${curName ?? '<缺失>'}」，说明预览后该文件被外部改动过。`,
        stepNo: step.no,
        relatedIds: [step.fileId],
      });
      chainBroken = true;
      break;
    }
    const targetKey = nameKey(step.to, plan.caseMode);
    const holders = [...live.entries()]
      .filter(([id, n]) => id !== step.fileId && nameKey(n, plan.caseMode) === targetKey)
      .map(([id, n]) => ({ id, name: n }));
    if (holders.length > 0) {
      problems.push({
        code: 'target-occupied',
        message: `第 ${step.no} 步要把文件改名为「${step.to}」，但该名字此刻还被 ${holders
          .map((h) => `「${h.name}」`)
          .join('、')} 占据（预览后目录发生了变化）；照清单执行会覆盖或失败。`,
        stepNo: step.no,
        relatedIds: [...holders.map((h) => h.id), step.fileId],
      });
    }
    live.set(step.fileId, step.to);
  }

  // 2) 计划生成后新增的文件
  for (const f of files) {
    if (!baselineIds.has(f.id)) {
      problems.push({
        code: 'extra-file',
        message: `目录中出现了计划生成后新增的文件「${f.name}」；若它占据清单目标名，上面的步骤预检已标出。`,
        relatedIds: [f.id],
      });
    }
  }

  // 3) 与清单无关的基线文件被改名/删除：不阻塞执行，但要告知
  for (const [id, baseName] of Object.entries(plan.baseline)) {
    if (participantIds.has(id)) continue; // 参与者的漂移已在顺序预检中报告
    const cur = currentById.get(id);
    if (!cur) {
      problems.push({
        code: 'dir-drift',
        message: `无关文件「${baseName}」已从目录中消失；它不在改名清单内，不影响本计划的步骤。`,
        relatedIds: [id],
      });
    } else if (cur.name !== baseName) {
      problems.push({
        code: 'dir-drift',
        message: `无关文件「${baseName}」被外部改名为「${cur.name}」；它不在改名清单内，不影响本计划的步骤。`,
        relatedIds: [id],
      });
    }
  }

  // 去重
  const seen = new Set<string>();
  return problems.filter((p) => {
    const k = `${p.code}|${p.stepNo ?? ''}|${p.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function blockingStale(problems: StaleProblem[]): StaleProblem[] {
  return problems.filter((p) => p.code !== 'extra-file' && p.code !== 'dir-drift');
}

/* ---------------- 排序 ---------------- */

export function sortFiles(files: FakeFile[], key: 'order' | 'name' | 'size' | 'mtime'): FakeFile[] {
  const arr = files.slice();
  switch (key) {
    case 'name':
      return arr.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true }));
    case 'size':
      return arr.sort((a, b) => b.sizeKb - a.sizeKb);
    case 'mtime':
      return arr.sort((a, b) => b.mtime.localeCompare(a.mtime));
    case 'order':
    default:
      return arr;
  }
}

export function filterFiles(files: FakeFile[], query: string): FakeFile[] {
  const q = query.trim().toLowerCase();
  if (!q) return files;
  return files.filter((f) => f.name.toLowerCase().includes(q) || f.kind.includes(q));
}
