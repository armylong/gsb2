import type { CardRect, MasonryLayout, SelectionMode } from '../types';

export interface RectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function intersects(a: RectBox, r: CardRect): boolean {
  return a.left < r.x + r.w && a.right > r.x && a.top < r.y + r.h && a.bottom > r.y;
}

/**
 * 框选命中：按真实卡片区域算，不看卡片当前是否被渲染。
 * 每列用二分缩小范围后逐张判定。
 */
export function rectHits(layout: MasonryLayout, box: RectBox): number[] {
  const hits: number[] = [];
  for (const col of layout.columns) {
    if (col.length === 0) continue;
    let lo = 0;
    let hi = col.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (col[mid].y + col[mid].h < box.top) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < col.length; i++) {
      const r = col[i];
      if (r.y > box.bottom) break;
      if (intersects(box, r)) hits.push(r.id);
    }
  }
  return hits;
}

export function boxFromPoints(x1: number, y1: number, x2: number, y2: number): RectBox {
  return {
    left: Math.min(x1, x2),
    right: Math.max(x1, x2),
    top: Math.min(y1, y2),
    bottom: Math.max(y1, y2),
  };
}

/**
 * 一轮拖框的临时结果。
 * - replace：按下时的快照只保留“曾经碰过”的卡，没碰过的回到快照状态
 * - add：快照 ∪ 碰过的卡
 * - invert：仅对“第一次碰到时”的状态取反一次；同轮反复经过同一区域不会来回切换，
 *   因此 invert 的决策冻结在 touchedFirst 里
 */
export function previewSelection(
  baseline: Set<number>,
  touched: Set<number>,
  mode: SelectionMode,
  invertSnapshot: Set<number> | null,
): Set<number> {
  if (mode === 'add') {
    const next = new Set(baseline);
    for (const id of touched) next.add(id);
    return next;
  }
  if (mode === 'invert') {
    const snapshot = invertSnapshot ?? baseline;
    const next = new Set(baseline);
    for (const id of touched) {
      if (snapshot.has(id)) next.delete(id);
      else next.add(id);
    }
    return next;
  }
  // replace：碰过的卡全选，没碰过的恢复按下前状态
  const next = new Set(baseline);
  for (const id of next) {
    if (touched.has(id)) next.delete(id);
  }
  for (const id of touched) next.add(id);
  return next;
}

export function rangeIds(idsInOrder: number[], fromId: number, toId: number): number[] {
  const from = idsInOrder.indexOf(fromId);
  const to = idsInOrder.indexOf(toId);
  if (from === -1 || to === -1) return [];
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  return idsInOrder.slice(lo, hi + 1);
}
