import type {
  Conflict,
  DancerFrame,
  Formation,
  Frame,
  FrameSource,
  FrameStatus,
  Pass,
  Routine,
  RoutineWarning,
  Segment,
  Timeline,
  Vec,
  Waypoint,
} from '../types';
import { dist, lerp, samePos } from './geometry';

// ---------- 队形解析(公用 + 遍次覆盖 + 双人互换) ----------

export function getFormation(routine: Routine, id: string): Formation {
  const f = routine.formations.find((x) => x.id === id);
  if (!f) throw new Error(`找不到队形 ${id}`);
  return f;
}

export function getSegment(routine: Routine, id: string): Segment {
  const s = routine.segments.find((x) => x.id === id);
  if (!s) throw new Error(`找不到段落 ${id}`);
  return s;
}

export interface ResolvedFormation {
  formation: Formation;
  positions: Record<string, Vec>;
  /** 每个位置的来源,用于面板/导出标注 */
  sources: Record<string, FrameSource>;
}

/**
 * 解析某一遍下的某队形:公用站位 -> 遍次覆盖 -> 双人互换。
 * 互换在覆盖之后执行,并把两人标成 swap 来源。
 */
export function resolveFormation(routine: Routine, pass: Pass, formationId: string): ResolvedFormation {
  const base = getFormation(routine, formationId);
  const positions: Record<string, Vec> = { ...base.positions };
  const sources: Record<string, FrameSource> = {};
  for (const id of Object.keys(base.positions)) sources[id] = 'shared';

  const override = pass.overrides.find((o) => o.formationId === formationId);
  if (override) {
    for (const [dancerId, pos] of Object.entries(override.positions)) {
      if (dancerId in positions) {
        positions[dancerId] = pos;
        sources[dancerId] = 'override';
      }
    }
    if (override.swap) {
      const [a, b] = override.swap;
      if (positions[a] && positions[b]) {
        const tmp = positions[a];
        positions[a] = positions[b];
        positions[b] = tmp;
        sources[a] = 'swap';
        sources[b] = 'swap';
      }
    }
  }
  return { formation: base, positions, sources };
}

// ---------- 插值关键帧 ----------

interface Key {
  beat: number;
  pos: Vec | null; // null = 台下哨兵帧
  source: FrameSource;
  status: FrameStatus;
}

function positionAt(keys: Key[], beat: number): Key | null {
  if (keys.length === 0) return null;
  if (beat <= keys[0].beat) return keys[0];
  for (let i = 0; i < keys.length - 1; i++) {
    const k0 = keys[i];
    const k1 = keys[i + 1];
    if (beat < k1.beat) {
      // 整拍命中关键帧(中途站/进出场拍)时原样返回,保留 entering/exiting 状态
      if (beat === k0.beat) return k0;
      // 任一相邻关键帧在台下:该拍处于台下,不做坐标插值
      if (!k0.pos || !k1.pos) return { beat, pos: null, source: k1.source, status: 'off' };
      const t = (beat - k0.beat) / (k1.beat - k0.beat);
      const status: FrameStatus =
        k1.status === 'entering' ? 'entering' : k0.status === 'exiting' ? 'exiting' : 'on';
      const source: FrameSource =
        k1.source === 'shared' && k0.source === 'shared' ? 'shared' : k1.source;
      return { beat, pos: lerp(k0.pos, k1.pos, t), source, status };
    }
  }
  return keys[keys.length - 1];
}

// ---------- 时间线 ----------

export function buildTimeline(routine: Routine): Timeline {
  const frames: Frame[] = [];
  const conflicts: Conflict[] = [];
  const warnings: RoutineWarning[] = [];
  let globalBeat = 0;

  const emit = (
    passId: string,
    segmentId: string,
    beatInSegment: number,
    formationId: string,
    kind: Frame['kind'],
    label: string,
    dancers: Record<string, DancerFrame>,
  ): Frame => {
    globalBeat += 1;
    const frame: Frame = {
      passId,
      segmentId,
      beatInSegment,
      globalBeat,
      formationId,
      kind,
      label,
      dancers,
    };
    frames.push(frame);
    detectConflicts(routine, frame, conflicts);
    return frame;
  };

  for (const pass of routine.passes) {
    const first = getFormation(routine, routine.segments[0].fromFormationId);
    const firstResolved = resolveFormation(routine, pass, first.id);

    // 起始队形保持帧:出现在起始队形里的人全部在台
    const startOnStage = new Set(Object.keys(firstResolved.positions));
    const startDancers = makeHoldDancers(routine, firstResolved, startOnStage);
    for (let b = 0; b < first.holdBeats; b++) {
      emit(pass.id, '__start__', b + 1, first.id, 'hold', `${first.name}·保持`, startDancers);
    }

    const onStage = new Set<string>(Object.keys(firstResolved.positions));

    for (const seg of routine.segments) {
      const from = resolveFormation(routine, pass, seg.fromFormationId);
      const to = resolveFormation(routine, pass, seg.toFormationId);
      const toDancerIds = new Set(Object.keys(to.positions));

      const exits = pass.exits.filter((e) => e.segmentId === seg.id);
      const entries = pass.entries.filter((e) => e.segmentId === seg.id);

      // ---- 校验:该进场却没安排入口 / 入口边界缺失 / 多余的入口 ----
      for (const dancerId of routine.dancers.map((d) => d.id)) {
        const wasOn = onStage.has(dancerId);
        const willBeOn = toDancerIds.has(dancerId);
        const entry = entries.find((e) => e.dancerId === dancerId);
        const exit = exits.find((e) => e.dancerId === dancerId);
        if (!wasOn && willBeOn && !exit) {
          if (!entry) {
            warnings.push({
              kind: 'missing-entry',
              passId: pass.id,
              segmentId: seg.id,
              beat: 1,
              dancerId,
              message: `${nameOf(routine, dancerId)} 在《${seg.name}》需回到台上,但未安排入口`,
            });
          } else if (!routine.boundaries.some((bd) => bd.id === entry.boundaryId)) {
            warnings.push({
              kind: 'missing-entry-boundary',
              passId: pass.id,
              segmentId: seg.id,
              beat: entry.atBeat,
              dancerId,
              message: `${nameOf(routine, dancerId)} 的入口边界已失效,请重新指定`,
            });
          }
        }
        if (entry && wasOn && !exit) {          warnings.push({
            kind: 'stale-entry',
            passId: pass.id,
            segmentId: seg.id,
            beat: entry.atBeat,
            dancerId,
            message: `${nameOf(routine, dancerId)} 本就在台上,《${seg.name}》的入口安排不会生效`,
          });
        }
        if (exit && exit.boundaryId && !routine.boundaries.some((bd) => bd.id === exit.boundaryId)) {
          warnings.push({
            kind: 'missing-exit-boundary',
            passId: pass.id,
            segmentId: seg.id,
            beat: exit.atBeat,
            dancerId,
            message: `${nameOf(routine, dancerId)} 的退场边界已失效,请重新指定`,
          });
        }
      }

      // ---- 为每人构造本段关键帧 ----
      const keysByDancer = new Map<string, Key[]>();
      for (const dancer of routine.dancers) {
        const id = dancer.id;
        const wasOn = onStage.has(id);
        const willBeOn = toDancerIds.has(id);
        const exit = exits.find((e) => e.dancerId === id);
        const entry = entries.find((e) => e.dancerId === id);
        const keys: Key[] = [];

        if (wasOn) {
          keys.push({ beat: 0, pos: from.positions[id], source: from.sources[id] ?? 'shared', status: 'on' });
          // 中途站(公用段定义,所有遍次共用)
          seg.waypoints
            .filter((w) => w.dancerId === id)
            .sort((a, b) => a.atBeat - b.atBeat)
            .forEach((w: Waypoint) => {
              if (w.atBeat >= 1 && w.atBeat < seg.beats) {
                keys.push({ beat: w.atBeat, pos: w.pos, source: 'shared', status: 'on' });
              }
            });
          if (exit) {
            const boundary = routine.boundaries.find((bd) => bd.id === exit.boundaryId);
            keys.push({
              beat: exit.atBeat,
              pos: boundary ? boundary.pos : interpolateFallback(keys, to.positions[id], exit.atBeat, seg.beats),
              source: 'shared',
              status: 'exiting',
            });
          }
          // 退场后同段再入场(临时退场):从指定边界回到目标站位
          const reEntry =
            exit && entry && routine.boundaries.some((bd) => bd.id === entry.boundaryId) && entry.atBeat > exit.atBeat;
          if (reEntry) {
            const boundary = routine.boundaries.find((bd) => bd.id === entry.boundaryId)!;
            keys.push({ beat: entry.atBeat, pos: boundary.pos, source: 'shared', status: 'entering' });
            if (willBeOn) {
              keys.push({ beat: seg.beats, pos: to.positions[id], source: to.sources[id] ?? 'shared', status: 'on' });
            }
          } else if (exit) {
            // 退场后不再回来:下一拍起台下
            if (exit.atBeat < seg.beats) {
              keys.push({ beat: exit.atBeat + 1, pos: null, source: 'shared', status: 'off' });
            }
          } else if (willBeOn) {
            keys.push({ beat: seg.beats, pos: to.positions[id], source: to.sources[id] ?? 'shared', status: 'on' });
          }
        } else if (willBeOn) {
          if (entry && routine.boundaries.some((bd) => bd.id === entry.boundaryId)) {
            const boundary = routine.boundaries.find((bd) => bd.id === entry.boundaryId)!;
            keys.push({ beat: entry.atBeat, pos: boundary.pos, source: 'shared', status: 'entering' });
            keys.push({ beat: seg.beats, pos: to.positions[id], source: to.sources[id] ?? 'shared', status: 'on' });
          }
          // 缺入口:keys 为空 -> 该段全程台下,但目标队形仍保留其位置,下一段起视为在台
        }

        keysByDancer.set(id, keys);
      }

      // ---- 移动帧 ----
      let lastMoveDancers: Record<string, DancerFrame> = {};
      for (let beat = 1; beat <= seg.beats; beat++) {
        const dancers: Record<string, DancerFrame> = {};
        for (const dancer of routine.dancers) {
          const k = positionAt(keysByDancer.get(dancer.id) ?? [], beat);
          const prev = beat > 1 ? positionAt(keysByDancer.get(dancer.id) ?? [], beat - 1) : null;
          if (!k) {
            dancers[dancer.id] = { dancerId: dancer.id, pos: null, source: 'shared', status: 'off', moving: false };
          } else {
            dancers[dancer.id] = {
              dancerId: dancer.id,
              pos: k.pos,
              source: k.source,
              status: k.status,
              moving: !!prev && !samePos(prev.pos, k.pos),
            };
          }
        }
        emit(pass.id, seg.id, beat, seg.toFormationId, 'move', `${seg.name}·第${beat}拍`, dancers);
        lastMoveDancers = dancers;
      }

      // ---- 目标队形保持帧:以移动段最后一拍的真实在台状态为准 ----
      const holdOnStage = new Set<string>(
        routine.dancers
          .map((d) => d.id)
          .filter((id) => lastMoveDancers[id]?.pos != null && lastMoveDancers[id].status !== 'off'),
      );
      const holdDancers = makeHoldDancers(routine, to, holdOnStage);
      for (let b = 0; b < to.formation.holdBeats; b++) {
        emit(pass.id, seg.id, seg.beats + b + 1, seg.toFormationId, 'hold', `${to.formation.name}·保持`, holdDancers);
      }

      // 更新在台集合,供下一段使用
      onStage.clear();
      holdOnStage.forEach((id) => onStage.add(id));
    }
  }

  return { frames, conflicts, warnings };
}

function interpolateFallback(keys: Key[], target: Vec | undefined, atBeat: number, totalBeats: number): Vec {
  const lastPos = [...keys].reverse().find((k) => k.pos)?.pos ?? { x: 0, y: 0 };
  if (!target) return lastPos;
  return lerp(lastPos, target, atBeat / totalBeats);
}

function makeHoldDancers(
  routine: Routine,
  resolved: ResolvedFormation,
  onStage: Set<string>,
): Record<string, DancerFrame> {
  const out: Record<string, DancerFrame> = {};
  for (const dancer of routine.dancers) {
    const pos = resolved.positions[dancer.id];
    if (pos && onStage.has(dancer.id)) {
      out[dancer.id] = {
        dancerId: dancer.id,
        pos,
        source: resolved.sources[dancer.id] ?? 'shared',
        status: 'on',
        moving: false,
      };
    } else {
      out[dancer.id] = { dancerId: dancer.id, pos: null, source: 'shared', status: 'off', moving: false };
    }
  }
  return out;
}

function detectConflicts(routine: Routine, frame: Frame, acc: Conflict[]): void {
  const on = routine.dancers
    .map((d) => ({ dancer: d, f: frame.dancers[d.id] }))
    .filter((x) => x.f && x.f.pos && (x.f.status === 'on' || x.f.status === 'entering' || x.f.status === 'exiting'));
  for (let i = 0; i < on.length; i++) {
    for (let j = i + 1; j < on.length; j++) {
      const pa = on[i].f.pos!;
      const pb = on[j].f.pos!;
      const d = dist(pa, pb);
      if (d < routine.collisionThreshold) {
        acc.push({
          passId: frame.passId,
          segmentId: frame.segmentId,
          beatInSegment: frame.beatInSegment,
          globalBeat: frame.globalBeat,
          frameLabel: frame.label,
          a: on[i].dancer.id,
          b: on[j].dancer.id,
          distance: Math.round(d * 100) / 100,
        });
      }
    }
  }
}

export function nameOf(routine: Routine, dancerId: string): string {
  return routine.dancers.find((d) => d.id === dancerId)?.name ?? dancerId;
}

/** 某人在整条时间线上的关键位置(起点/落点/中途站/进出场),跨段串联 */
export function dancerRoute(routine: Routine, timeline: Timeline, dancerId: string) {
  const points: { globalBeat: number; label: string; pos: Vec | null; status: FrameStatus }[] = [];
  for (const frame of timeline.frames) {
    const df = frame.dancers[dancerId];
    if (!df) continue;
    const prev = points[points.length - 1];
    if (!prev || prev.status !== df.status || (df.pos == null) !== (prev.pos == null) || (df.pos && prev.pos && !samePos(df.pos, prev.pos))) {
      points.push({ globalBeat: frame.globalBeat, label: frame.label, pos: df.pos, status: df.status });
    }
  }
  return points;
}
