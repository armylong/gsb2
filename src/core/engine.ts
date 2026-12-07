// 计数引擎: 输入样片 + 网格 + 口径 + 排除格集合, 输出完整可复核结果。
// 纯函数, 不依赖 React/DOM, 便于单元测试与导出复用。

import {
  cellKey,
  type CellKey,
  type CellResult,
  type CellStatus,
  type Convention,
  type CountResult,
  type PointAssignment,
  type Sample,
} from './types';
import {
  cellInSampleFrame,
  frameRelationOf,
  locateCenter,
  locateWholeCircle,
  sampleToLocal,
} from './geometry';

/** 网格配置是否在几何上相同(忽略无意义的 -0)。 */
export function sameGrid(a: CountResult['grid'], b: CountResult['grid']): boolean {
  return (
    a.ox === b.ox &&
    a.oy === b.oy &&
    a.angleDeg === b.angleDeg &&
    a.cell === b.cell &&
    a.cols === b.cols &&
    a.rows === b.rows
  );
}

export function gridDiff(a: CountResult['grid'], b: CountResult['grid']): string[] {
  const parts: string[] = [];
  if (a.ox !== b.ox) parts.push(`平移 X ${a.ox} → ${b.ox}`);
  if (a.oy !== b.oy) parts.push(`平移 Y ${a.oy} → ${b.oy}`);
  if (a.angleDeg !== b.angleDeg) parts.push(`旋转 ${a.angleDeg}° → ${b.angleDeg}°`);
  if (a.cell !== b.cell) parts.push(`格距 ${a.cell} → ${b.cell}`);
  if (a.cols !== b.cols) parts.push(`列数 ${a.cols} → ${b.cols}`);
  if (a.rows !== b.rows) parts.push(`行数 ${a.rows} → ${b.rows}`);
  return parts;
}

/**
 * 计算一次完整计数。
 * @param excluded 按格号 "col,row" 记录的破损勾除集合(与网格位置无关, 挪网格后保留)。
 */
export function countSample(
  sample: Sample,
  grid: CountResult['grid'],
  convention: Convention,
  excluded: Iterable<CellKey>,
): CountResult {
  const excludedSet = new Set<CellKey>(excluded);

  // 1) 先确定每个格的状态: 用户勾除优先; 否则按格心是否在样片外框内判定范围。
  const cells = new Map<CellKey, CellResult>();
  let observedCells = 0;
  let excludedCells = 0;
  let outOfRangeCells = 0;
  let observedZeroCells = 0;

  for (let row = 0; row < grid.rows; row += 1) {
    for (let col = 0; col < grid.cols; col += 1) {
      const key = cellKey(col, row);
      let status: CellStatus;
      if (excludedSet.has(key)) {
        status = 'excluded';
        excludedCells += 1;
      } else if (!cellInSampleFrame(grid, sample.frame, col, row)) {
        status = 'out-of-range';
        outOfRangeCells += 1;
      } else {
        status = 'observed';
        observedCells += 1;
      }
      cells.set(key, {
        col,
        row,
        key,
        status,
        pointIds: [],
        count: 0,
        centerPointIds: [],
      });
    }
  }

  // 2) 逐点归属。
  const assignments: PointAssignment[] = [];
  let countedPoints = 0;
  let centerAssignedPoints = 0;
  let outsideGridPoints = 0;
  let wholeRejectedPoints = 0;
  let dualBoundaryPoints = 0;
  let frameEdgePoints = 0;
  let outsideFramePoints = 0;

  for (const point of sample.dots) {
    const { u, v } = sampleToLocal(grid, point.x, point.y);
    const locate = locateCenter(grid, u, v);
    const frame = frameRelationOf(sample.frame, { x: point.x, y: point.y }, point.r);

    // 双压点: 圆心在样片外框周长上(容差) 且 圆心压网格线/外框/角。
    const onFrameLine = frame.relation === 'frame-line';
    const gridBoundary =
      locate.boundary === 'vertical-line' ||
      locate.boundary === 'horizontal-line' ||
      locate.boundary === 'corner' ||
      locate.boundary === 'outer-line' ||
      locate.boundary === 'outer-corner';
    const dualBoundary = onFrameLine && gridBoundary;
    if (dualBoundary) dualBoundaryPoints += 1;
    if (frame.relation === 'frame-line' || frame.relation === 'crosses-frame') {
      frameEdgePoints += 1;
    }
    if (frame.relation === 'outside') outsideFramePoints += 1;

    const centerCell = locate.inGrid ? { col: locate.col, row: locate.row, key: cellKey(locate.col, locate.row) } : null;
    if (centerCell) {
      centerAssignedPoints += 1;
      const c = cells.get(centerCell.key);
      if (c) c.centerPointIds.push(point.id);
    } else {
      outsideGridPoints += 1;
    }

    // 当前口径的计入格
    let counted = false;
    let countedCell: PointAssignment['countedCell'] = null;
    let wholeReason: string | null = null;

    if (convention === 'center') {
      if (centerCell) {
        counted = true;
        countedCell = centerCell;
      }
    } else {
      const whole = locateWholeCircle(grid, u, v, point.r);
      wholeReason = whole.reason;
      if (whole.cell) {
        const key = cellKey(whole.cell.col, whole.cell.row);
        counted = true;
        countedCell = { ...whole.cell, key };
      } else {
        wholeRejectedPoints += 1;
      }
    }

    // 计入的点写入对应格(即使该格被勾除/超出范围也记录归属, 由状态决定展示与合计口径)。
    if (counted && countedCell) {
      countedPoints += 1;
      const c = cells.get(countedCell.key);
      if (c) {
        c.pointIds.push(point.id);
        c.count += 1;
      }
    }

    const cellStatus: CellStatus | null = countedCell
      ? (cells.get(countedCell.key)?.status ?? null)
      : centerCell
        ? (cells.get(centerCell.key)?.status ?? null)
        : null;

    assignments.push({
      point,
      u,
      v,
      centerCell,
      boundary: locate.boundary,
      rule: locate.rule,
      dualBoundary,
      frameRelation: frame.relation,
      framePerimeterDistance: frame.perimeterDist,
      counted,
      countedCell,
      wholeReason,
      cellStatus,
    });
  }

  // 3) 统计观察格中的 0 颗格(仅 observed 状态; 排除/超出不计入这个数字)。
  for (const c of cells.values()) {
    if (c.status === 'observed' && c.count === 0) observedZeroCells += 1;
  }

  return {
    sampleId: sample.id,
    grid: { ...grid },
    convention,
    excluded: [...excludedSet].sort(),
    cells,
    assignments,
    totals: {
      pointCount: sample.dots.length,
      observedCells,
      excludedCells,
      outOfRangeCells,
      observedZeroCells,
      countedPoints,
      centerAssignedPoints,
      outsideGridPoints,
      wholeRejectedPoints,
      dualBoundaryPoints,
      frameEdgePoints,
      outsideFramePoints,
    },
  };
}

/** 取某格的结果(不存在于当前网格行列范围时返回 undefined)。 */
export function getCellResult(result: CountResult, key: CellKey): CellResult | undefined {
  return result.cells.get(key);
}

/**
 * 变化排序分: 状态变化(排除/范围)权重最高, 其次计数差绝对值。
 * 返回排序后的格号列表(变化最大在前)。
 */
export function rankChangedCells(a: CountResult, b: CountResult): Array<{
  key: CellKey;
  score: number;
  reason: string;
}> {
  const keys = new Set<CellKey>([...a.cells.keys(), ...b.cells.keys()]);
  const rows: Array<{ key: CellKey; score: number; reason: string }> = [];
  for (const key of keys) {
    const ca = a.cells.get(key);
    const cb = b.cells.get(key);
    const va = ca && ca.status === 'observed' ? ca.count : null;
    const vb = cb && cb.status === 'observed' ? cb.count : null;
    let score: number;
    let reason: string;
    if (!ca || !cb) {
      score = 1000 + Math.max(va ?? 0, vb ?? 0);
      reason = '网格行列数变化, 该格号只在一次计数中存在';
    } else if (ca.status === 'excluded' || cb.status === 'excluded') {
      score = 900 + Math.max(ca.count, cb.count);
      reason = '排除区变化(勾除/取消勾除)';
    } else if (ca.status === 'out-of-range' || cb.status === 'out-of-range') {
      score = 800 + Math.max(ca.count, cb.count);
      reason = '格子范围状态变化(网格移动导致格心越过样片外框)';
    } else {
      const delta = (vb ?? 0) - (va ?? 0);
      score = Math.abs(delta) * 10;
      reason = delta === 0 ? '计数相同' : `计数 ${va} → ${vb} (Δ ${delta > 0 ? '+' : ''}${delta})`;
    }
    rows.push({ key, score, reason });
  }
  return rows.sort((x, y) => y.score - x.score || x.key.localeCompare(y.key));
}
