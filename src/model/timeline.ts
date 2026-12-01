import type { FrameCell, Project, Segment } from './types';
import { uid } from './id';

/** 取一条轨上的全部段，按起点排序 */
export function trackSegments(project: Project, trackId: string): Segment[] {
  return project.segments
    .filter((s) => s.trackId === trackId)
    .slice()
    .sort((a, b) => a.start - b.start);
}

/**
 * 把整张表展开成 [轨][帧] 的格子。
 * 三种状态：
 *  - drawing    该帧明确用某张画
 *  - empty      该帧落在明确留空段里
 *  - unassigned 没有任何段覆盖（草案里还没排）
 */
export function buildCells(project: Project): FrameCell[][] {
  return project.tracks.map((track) => {
    const segs = trackSegments(project, track.id);
    const cells: FrameCell[] = [];
    for (let frame = 0; frame < project.frameCount; frame++) {
      const seg = segs.find((s) => s.start <= frame && frame < s.end);
      if (!seg) {
        cells.push({ trackId: track.id, frame, kind: 'unassigned', held: false });
        continue;
      }
      const held = frame > seg.start;
      if (seg.drawingId === null) {
        cells.push({
          trackId: track.id,
          frame,
          kind: 'empty',
          segmentId: seg.id,
          held,
        });
      } else {
        cells.push({
          trackId: track.id,
          frame,
          kind: 'drawing',
          segmentId: seg.id,
          drawingId: seg.drawingId,
          note: seg.note,
          held,
        });
      }
    }
    return cells;
  });
}

/** 单帧查询：某条轨在某一帧真正在用的画（延用也算同一张） */
export function effectiveAt(
  project: Project,
  trackId: string,
  frame: number,
): FrameCell | undefined {
  if (frame < 0 || frame >= project.frameCount) return undefined;
  const seg = project.segments.find(
    (s) => s.trackId === trackId && s.start <= frame && frame < s.end,
  );
  if (!seg) {
    return { trackId, frame, kind: 'unassigned', held: false };
  }
  const held = frame > seg.start;
  if (seg.drawingId === null) {
    return { trackId, frame, kind: 'empty', segmentId: seg.id, held };
  }
  return {
    trackId,
    frame,
    kind: 'drawing',
    segmentId: seg.id,
    drawingId: seg.drawingId,
    note: seg.note,
    held,
  };
}

/**
 * 把选中的曝光段在 atFrame 处拆成两段。
 * atFrame 落在段内部（start < atFrame < end）才生效。
 * 备注跟画走：留在持有原画的前半段。
 */
export function splitSegment(project: Project, segmentId: string, atFrame: number): Project {
  const seg = project.segments.find((s) => s.id === segmentId);
  if (!seg) return project;
  if (!(seg.start < atFrame && atFrame < seg.end)) return project;

  const front: Segment = { ...seg, end: atFrame };
  const back: Segment = {
    ...seg,
    id: uid('seg'),
    start: atFrame,
    // 后半段默认先继承同一张画（仍是延用），用户可以再换成别的或留空
    drawingId: seg.drawingId,
    note: undefined,
  };
  return {
    ...project,
    segments: [...project.segments.filter((s) => s.id !== segmentId), front, back],
  };
}

/**
 * 拉长 / 缩短一个选段的边。
 *  - which='right' ripple=false：普通拉长，只改选段右边，顶到下一段就夹住
 *  - which='right' ripple=true ：后移模式，把该轨后面的段整体推开
 *  - which='left'：左边只允许在段内部收缩（左边通常顶着上一段，不做推开）
 * 向右拉长超出当前总帧数时，自动延长草案帧数。
 */
export function resizeSegment(
  project: Project,
  segmentId: string,
  which: 'left' | 'right',
  newEdge: number,
  ripple: boolean,
): Project {
  const seg = project.segments.find((s) => s.id === segmentId);
  if (!seg) return project;

  if (which === 'left') {
    const clamped = Math.min(Math.max(newEdge, seg.start + 1), seg.end - 1);
    if (clamped === seg.start) return project;
    const updated: Segment = { ...seg, start: clamped };
    return {
      ...project,
      segments: project.segments.map((s) => (s.id === segmentId ? updated : s)),
    };
  }

  // 右边
  const others = project.segments
    .filter((s) => s.trackId === seg.trackId && s.id !== seg.id)
    .sort((a, b) => a.start - b.start);
  const next = others.find((s) => s.start >= seg.end);

  if (!ripple) {
    const limit = next ? next.start : Infinity;
    const clamped = Math.min(Math.max(newEdge, seg.start + 1), limit);
    if (clamped === seg.end) return project;
    const updated: Segment = { ...seg, end: clamped };
    const frameCount = Math.max(project.frameCount, clamped);
    return {
      ...project,
      frameCount,
      segments: project.segments.map((s) => (s.id === segmentId ? updated : s)),
    };
  }

  // 后移模式
  const target = Math.max(newEdge, seg.start + 1);
  if (target === seg.end) return project;
  const delta = target - seg.end;

  let segments: Segment[];
  let frameCount = project.frameCount;

  if (delta > 0) {
    // 拉长：把后面的段（含从 seg.end 之后开始的）整体右推 delta
    segments = project.segments.map((s) => {
      if (s.id === seg.id) return { ...s, end: target };
      if (s.trackId === seg.trackId && s.start >= seg.end) {
        return { ...s, start: s.start + delta, end: s.end + delta };
      }
      return s;
    });
    frameCount = Math.max(project.frameCount, target);
  } else {
    // 后移模式下向左拖：只能缩到不越过自己左边，后面的段跟着收拢
    const limit = seg.start + 1;
    const realTarget = Math.max(target, limit);
    if (realTarget === seg.end) return project;
    const realDelta = realTarget - seg.end;
    segments = project.segments.map((s) => {
      if (s.id === seg.id) return { ...s, end: realTarget };
      if (s.trackId === seg.trackId && s.start >= seg.end) {
        return { ...s, start: s.start + realDelta, end: s.end + realDelta };
      }
      return s;
    });
  }

  return { ...project, frameCount, segments };
}

/** 给段换画；传 null 表示明确留空（同时清掉跟画走的备注） */
export function setSegmentDrawing(
  project: Project,
  segmentId: string,
  drawingId: string | null,
): Project {
  return {
    ...project,
    segments: project.segments.map((s) =>
      s.id === segmentId
        ? { ...s, drawingId, note: drawingId === null ? undefined : s.note }
        : s,
    ),
  };
}

/** 更新段上跟着画走的备注（留空段不允许有备注） */
export function setSegmentNote(
  project: Project,
  segmentId: string,
  note: string,
): Project {
  return {
    ...project,
    segments: project.segments.map((s) =>
      s.id === segmentId && s.drawingId !== null
        ? { ...s, note: note.trim() ? note : undefined }
        : s,
    ),
  };
}
