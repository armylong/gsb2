import type { ColumnCompare, ColumnId, ColumnMetrics, GridConfig, LineCompareRow, LineMetric } from './types';
import { hitGrid } from './grid';

/**
 * 变动前后逐行匹配：优先按字符区间重叠（重折行后行号会变，字符偏移稳定），
 * 同一块内找不到重叠时退回起始字符最近的行。
 */
function matchBefore(after: LineMetric, beforeLines: LineMetric[]): LineMetric | null {
  const sameBlock = beforeLines.filter((b) => b.blockId === after.blockId);
  let best: LineMetric | null = null;
  let bestOverlap = 0;
  for (const b of sameBlock) {
    const overlap = Math.min(after.charEnd, b.charEnd) - Math.max(after.charStart, b.charStart);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = b;
    }
  }
  if (best && bestOverlap > 0) return best;
  const sorted = sameBlock.slice().sort(
    (x, y) => Math.abs(x.charStart - after.charStart) - Math.abs(y.charStart - after.charStart),
  );
  return sorted[0] ?? null;
}

export function buildCompare(
  col: ColumnId,
  live: ColumnMetrics,
  before: ColumnMetrics | null,
  grid: GridConfig,
  originShift: number,
): ColumnCompare {
  const rows: LineCompareRow[] = live.lines.map((after) => {
    const bm = before ? matchBefore(after, before.lines) : null;
    const afterHit = hitGrid(after.baselineY, grid, originShift);
    const beforeHit = bm ? hitGrid(bm.baselineY, grid, originShift) : null;
    return {
      key: after.key,
      blockId: after.blockId,
      lineIndex: after.lineIndex,
      charStart: after.charStart,
      charEnd: after.charEnd,
      text: after.text,
      after,
      before: bm,
      afterHit,
      beforeHit,
    };
  });

  const driftAfter = rows.filter((r) => !r.afterHit.aligned).length;
  const driftBefore = rows.filter((r) => r.beforeHit && !r.beforeHit.aligned).length;

  let firstWorsen: LineCompareRow | null = null;
  let firstImprove: LineCompareRow | null = null;
  for (const r of rows) {
    const ad = Math.abs(r.afterHit.delta);
    const bd = r.beforeHit ? Math.abs(r.beforeHit.delta) : null;
    const afterDrift = ad > grid.tol;
    const beforeAligned = bd === null ? true : bd <= grid.tol;
    // 首次「变动后才脱节」：变动前在容差内，或偏移明显增大（>0.75px）
    if (
      !firstWorsen &&
      afterDrift &&
      (beforeAligned || (bd !== null && ad > bd + 0.75))
    ) {
      firstWorsen = r;
    }
    if (!firstImprove && r.beforeHit && !r.beforeHit.aligned && r.afterHit.aligned) {
      firstImprove = r;
    }
  }

  return { col, rows, firstWorsen, firstImprove, driftAfter, driftBefore };
}
