import type { Project, Segment } from './types';
import { uid } from './id';

export interface RangeConflict {
  trackId: string;
  frame: number;
  segmentId: string;
  drawingName: string;
}

export interface RangeMoveResult {
  /** check 模式且有冲突时为 null，表示没有执行 */
  project: Project | null;
  conflicts: RangeConflict[];
}

const clampShift = (shift: number, rangeStart: number): number => {
  if (-shift > rangeStart) return -rangeStart;
  return shift;
};

/**
 * 把指定轨上 [rangeStart, rangeEnd) 范围内的段整体平移 shift 帧。
 * 拍板（clapper）钉在帧号上、不参与移动；段备注跟段一起走。
 *
 * mode='check'    ：只看冲突，有冲突就不执行（project 返回 null）
 * mode='overwrite'：目标位置已有内容时，用移过来的新段覆盖掉旧内容
 */
export function rangeMove(
  project: Project,
  trackIds: string[],
  rangeStart: number,
  rangeEnd: number,
  shift: number,
  mode: 'check' | 'overwrite',
): RangeMoveResult {
  if (rangeEnd <= rangeStart || shift === 0) {
    return { project, conflicts: [] };
  }
  const s = clampShift(shift, rangeStart);
  if (s === 0) return { project, conflicts: [] };

  const targetStart = rangeStart + s;
  const targetEnd = rangeEnd + s;
  const trackSet = new Set(trackIds);

  // 1) 把每条参与轨的段切成「范围内 / 范围外」
  interface Partition {
    moving: Segment[];
    outside: Segment[];
  }
  const partitions = new Map<string, Partition>();
  for (const trackId of trackIds) {
    const moving: Segment[] = [];
    const outside: Segment[] = [];
    for (const seg of project.segments.filter((x) => x.trackId === trackId)) {
      const overlap = seg.start < rangeEnd && rangeStart < seg.end;
      if (!overlap) {
        outside.push(seg);
        continue;
      }
      const insideParts = clipSeg(seg, rangeStart, rangeEnd, true);
      moving.push(...insideParts);
      const outsideParts = clipSeg(seg, rangeStart, rangeEnd, false);
      outside.push(...outsideParts);
    }
    partitions.set(trackId, { moving, outside });
  }

  // 2) 检查移动后的段与范围外旧内容在目标位置的冲突
  const conflicts: RangeConflict[] = [];
  for (const trackId of trackIds) {
    const { moving, outside } = partitions.get(trackId)!;
    for (const m of moving) {
      const ns = m.start + s;
      const ne = m.end + s;
      for (const o of outside) {
        if (o.start < ne && ns < o.end) {
          for (let f = Math.max(ns, o.start); f < Math.min(ne, o.end); f++) {
            conflicts.push({
              trackId,
              frame: f,
              segmentId: o.id,
              drawingName:
                o.drawingId === null
                  ? '明确留空'
                  : project.drawings.find((d) => d.id === o.drawingId)?.name ?? '未知画',
            });
          }
        }
      }
    }
  }

  if (mode === 'check' && conflicts.length > 0) {
    return { project: null, conflicts };
  }

  // 3) 组装新段表
  let segments: Segment[] = project.segments.filter((x) => !trackSet.has(x.trackId));
  let frameCount = project.frameCount;

  for (const trackId of trackIds) {
    const { moving, outside } = partitions.get(trackId)!;
    const shifted = moving.map((m) => ({ ...m, start: m.start + s, end: m.end + s }));
    frameCount = Math.max(
      frameCount,
      ...shifted.map((m) => m.end),
      targetEnd,
    );

    let kept: Segment[];
    if (mode === 'overwrite') {
      // 目标区间里的旧段被覆盖：与目标区相交的段直接裁掉相交部分
      kept = [];
      for (const o of outside) {
        kept.push(...clipSeg(o, targetStart, targetEnd, false));
      }
    } else {
      kept = outside;
    }
    segments = segments.concat(kept, shifted);
  }

  return {
    project: { ...project, segments: normalize(segments), frameCount },
    conflicts,
  };
}

/**
 * keepInside=true：返回段与 [lo, hi) 的交集（完全包含时保留原 id）
 * keepInside=false：返回差集（0~2 段），差集片段是新 id
 */
function clipSeg(
  seg: Segment,
  lo: number,
  hi: number,
  keepInside: boolean,
): Segment[] {
  if (keepInside) {
    if (seg.start >= lo && seg.end <= hi) return [seg];
    const ns = Math.max(seg.start, lo);
    const ne = Math.min(seg.end, hi);
    if (ns >= ne) return [];
    return [{ ...seg, id: uid('seg'), start: ns, end: ne, note: undefined }];
  }
  const out: Segment[] = [];
  if (seg.start < lo) {
    const end = Math.min(seg.end, lo);
    if (end > seg.start) {
      out.push({ ...seg, id: uid('seg'), start: seg.start, end, note: undefined });
    }
  }
  if (seg.end > hi) {
    const start = Math.max(seg.start, hi);
    if (seg.end > start) {
      out.push({ ...seg, id: uid('seg'), start, end: seg.end, note: undefined });
    }
  }
  return out;
}

/** 相邻同画段不主动合并（保持拆段后的独立编辑能力），只做排序 */
function normalize(segments: Segment[]): Segment[] {
  return segments.slice().sort((a, b) => {
    if (a.trackId !== b.trackId) return a.trackId.localeCompare(b.trackId);
    return a.start - b.start;
  });
}
