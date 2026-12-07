// 两次计数的并排对比与归因。
// 核心思路: 对每个点同时计算「A 配置」「B 配置」以及两个反事实
// (A 网格 + B 口径、B 网格 + A 口径), 从而把一个点在某格的进出
// 精确分解为网格变化、口径变化、排除/范围状态变化。

import type { CellKey, CellResult, CountResult, PointAssignment } from './types';
import { cellLabel, parseCellKey } from './types';
import { locateCenter, locateWholeCircle, sampleToLocal } from './geometry';
import { gridDiff, rankChangedCells, sameGrid } from './engine';

export type ChangeCause = 'grid' | 'convention' | 'exclusion' | 'scope' | 'dims';

export interface PointTrace {
  pointId: string;
  x: number;
  y: number;
  r: number;
  /** 该点在 A/B 两次实际计数中计入的格(未计入为 null)。 */
  aCountedKey: CellKey | null;
  bCountedKey: CellKey | null;
  /** 圆心口径下的格号(剥离口径影响, 只看网格)。 */
  aCenterKey: CellKey | null;
  bCenterKey: CellKey | null;
  /** 相对选中格 K, 该点是否在 A/B 计入 K。 */
  inA: boolean;
  inB: boolean;
  /** 归因标签(可多个)。 */
  causes: ChangeCause[];
  /** 给人看的归因说明。 */
  detail: string;
  /** 边界标记(双压/压线等), 用于在清单里加图标。 */
  dualBoundary: boolean;
  boundary: PointAssignment['boundary'];
  frameRelation: PointAssignment['frameRelation'];
}

export interface CellDiff {
  key: CellKey;
  label: string;
  aCell: CellResult | null;
  bCell: CellResult | null;
  aValue: number | null;
  bValue: number | null;
  delta: number | null;
  traces: PointTrace[];
  entering: PointTrace[];
  leaving: PointTrace[];
  /** 该格实际生效的原因(带证据文案)。 */
  causes: Array<{ cause: ChangeCause; label: string; evidence: string }>;
}

function assignmentIndex(result: CountResult): Map<string, PointAssignment> {
  return new Map(result.assignments.map((a) => [a.point.id, a]));
}

/** 反事实: 同一枚点在指定网格 + 指定口径下计入的格号(从样片坐标重新变换)。 */
function counterfactualKey(
  result: CountResult,
  pointId: string,
  grid: CountResult['grid'],
  convention: CountResult['convention'],
): CellKey | null {
  const a = result.assignments.find((x) => x.point.id === pointId);
  if (!a) return null;
  const local = sampleToLocal(grid, a.point.x, a.point.y);
  if (convention === 'center') {
    const loc = locateCenter(grid, local.u, local.v);
    return loc.inGrid ? `${loc.col},${loc.row}` : null;
  }
  const whole = locateWholeCircle(grid, local.u, local.v, a.point.r);
  return whole.cell ? `${whole.cell.col},${whole.cell.row}` : null;
}

function tracePoint(key: CellKey, a: CountResult, b: CountResult, id: string): PointTrace {
  const am = assignmentIndex(a).get(id);
  const bm = assignmentIndex(b).get(id);
  const pa = am ?? bm!;
  const point = pa.point;

  const aCountedKey = am?.countedCell?.key ?? null;
  const bCountedKey = bm?.countedCell?.key ?? null;
  const aCenterKey = am?.centerCell?.key ?? null;
  const bCenterKey = bm?.centerCell?.key ?? null;

  const inA = aCountedKey === key;
  const inB = bCountedKey === key;

  const causes: ChangeCause[] = [];
  const details: string[] = [];

  const gridChanged = !sameGrid(a.grid, b.grid);
  const conventionChanged = a.convention !== b.convention;

  // 反事实键, 用于分离两种变化的贡献。
  const bGrid_aConv = counterfactualKey(b, id, b.grid, a.convention);
  const gridOnlyMoved = gridChanged && aCountedKey !== bGrid_aConv;
  const convOnlyMoved = conventionChanged && bGrid_aConv !== bCountedKey;

  if (inA !== inB) {
    if (gridOnlyMoved) {
      causes.push('grid');
      details.push(`网格变化使该点归属格 ${aCenterKey ?? '网格外'} → ${bCenterKey ?? '网格外'}`);
    }
    if (convOnlyMoved) {
      causes.push('convention');
      if (b.convention === 'whole') {
        details.push('口径由「圆心落格」改为「整圆入格」: 该圆压线/跨格, 整颗未完全落入, 不再计入');
      } else {
        details.push('口径由「整圆入格」改为「圆心落格」: 圆心所在格计入(压线按约定归一个格)');
      }
    }
    if (causes.length === 0) {
      details.push(`归属由 ${aCountedKey ?? '未计入'} 变为 ${bCountedKey ?? '未计入'}`);
      if (gridChanged) causes.push('grid');
      if (conventionChanged) causes.push('convention');
    }
  } else if (gridChanged && aCenterKey !== bCenterKey) {
    causes.push('grid');
    details.push(`网格移动后圆心格号 ${aCenterKey ?? '网格外'} → ${bCenterKey ?? '网格外'}`);
  }

  // 排除/范围状态(针对选中格): 只有当该点在被置为异常状态的一侧确实归属本格时,
  // 才把状态变化记为该点的直接原因; 格级的原因 chips 仍会完整列出状态变化。
  const aCell = a.cells.get(key);
  const bCell = b.cells.get(key);
  if (aCell?.status === 'excluded' || bCell?.status === 'excluded') {
    if (aCell?.status !== bCell?.status) {
      const excludedSide = aCell?.status === 'excluded' ? 'a' : 'b';
      const relevant =
        excludedSide === 'a'
          ? aCountedKey === key || aCenterKey === key
          : bCountedKey === key || bCenterKey === key;
      if (relevant) {
        causes.push('exclusion');
        details.push(
          excludedSide === 'a'
            ? `该格在基准 A 中被勾为破损(未观察), 该点原本归属本格但结果不显示计数`
            : `该格在当前 B 中被勾为破损(未观察), 该点归属本格但结果不显示计数`,
        );
      }
    }
  }
  if (aCell?.status === 'out-of-range' || bCell?.status === 'out-of-range') {
    if (aCell?.status !== bCell?.status) {
      const outSide = aCell?.status === 'out-of-range' ? 'a' : 'b';
      const relevant =
        outSide === 'a'
          ? aCountedKey === key || aCenterKey === key
          : bCountedKey === key || bCenterKey === key;
      if (relevant) {
        causes.push('scope');
        details.push('格心相对样片外框的范围状态改变(超出范围 / 回到范围内), 该格不再计入观察结果');
      }
    }
  }
  if (!aCell || !bCell) {
    causes.push('dims');
    details.push('两次网格行列数不同, 该格号只存在于其中一次');
  }

  if (details.length === 0) {
    details.push('该点在两次计数中对本格的归属一致');
  }

  return {
    pointId: id,
    x: point.x,
    y: point.y,
    r: point.r,
    aCountedKey,
    bCountedKey,
    aCenterKey,
    bCenterKey,
    inA,
    inB,
    causes: Array.from(new Set(causes)),
    detail: details.join('; '),
    dualBoundary: pa.dualBoundary,
    boundary: pa.boundary,
    frameRelation: pa.frameRelation,
  };
}

export function buildCellDiff(key: CellKey, a: CountResult, b: CountResult): CellDiff {
  const aCell = a.cells.get(key) ?? null;
  const bCell = b.cells.get(key) ?? null;
  const aValue = aCell && aCell.status === 'observed' ? aCell.count : null;
  const bValue = bCell && bCell.status === 'observed' ? bCell.count : null;
  const delta = aValue === null || bValue === null ? null : bValue - aValue;

  const ids = new Set<string>([
    ...a.assignments.map((x) => x.point.id),
    ...b.assignments.map((x) => x.point.id),
  ]);
  const traces = Array.from(ids).map((id) => tracePoint(key, a, b, id));
  const entering = traces.filter((t) => t.inB && !t.inA);
  const leaving = traces.filter((t) => t.inA && !t.inB);

  const causes: CellDiff['causes'] = [];
  const gridParts = gridDiff(a.grid, b.grid);
  if (gridParts.length > 0) {
    causes.push({
      cause: 'grid',
      label: '网格变了',
      evidence: gridParts.join('；'),
    });
  }
  if (a.convention !== b.convention) {
    causes.push({
      cause: 'convention',
      label: '计数口径变了',
      evidence: `基准 A：${a.convention === 'center' ? '按圆心落格' : '只数整圆入格'}；当前 B：${
        b.convention === 'center' ? '按圆心落格' : '只数整圆入格'
      }`,
    });
  }
  if (aCell?.status !== bCell?.status) {
    const statusText = (s: CellResult | null | undefined) =>
      !s ? '网格中不存在' : s.status === 'excluded' ? '未观察(勾除)' : s.status === 'out-of-range' ? '超出范围' : '已观察';
    causes.push({
      cause: aCell?.status === 'excluded' || bCell?.status === 'excluded' ? 'exclusion' : 'scope',
      label: aCell?.status === 'excluded' || bCell?.status === 'excluded' ? '排除区变了' : '范围状态变了',
      evidence: `A：${statusText(aCell)} → B：${statusText(bCell)}`,
    });
  }
  if (!aCell || !bCell) {
    causes.push({ cause: 'dims', label: '网格行列数变了', evidence: '格号在两次网格中的存在性不同' });
  }

  return {
    key,
    label: cellLabel(parseCellKey(key) ?? key),
    aCell,
    bCell,
    aValue,
    bValue,
    delta,
    traces,
    entering,
    leaving,
    causes,
  };
}

export interface CompareModel {
  ranking: ReturnType<typeof rankChangedCells>;
  /** 自动推荐的变化最大格(第一个有实际变化的)。 */
  topKey: CellKey | null;
  diffs: Map<CellKey, CellDiff>;
  configChanged: { grid: boolean; convention: boolean; exclusion: boolean };
  changedCellCount: number;
}

export function buildCompare(a: CountResult, b: CountResult): CompareModel {
  const ranking = rankChangedCells(a, b);
  const diffs = new Map<CellKey, CellDiff>();
  for (const row of ranking) diffs.set(row.key, buildCellDiff(row.key, a, b));

  const exclusionA = new Set(a.excluded);
  const exclusionB = new Set(b.excluded);
  const exclusionChanged =
    exclusionA.size !== exclusionB.size || [...exclusionA].some((k) => !exclusionB.has(k));

  const changedCellCount = ranking.filter((r) => r.score > 0 && r.reason !== '计数相同').length;
  const top = ranking.find((r) => r.reason !== '计数相同') ?? ranking[0] ?? null;

  return {
    ranking,
    topKey: top?.key ?? null,
    diffs,
    configChanged: {
      grid: !sameGrid(a.grid, b.grid),
      convention: a.convention !== b.convention,
      exclusion: exclusionChanged,
    },
    changedCellCount,
  };
}
