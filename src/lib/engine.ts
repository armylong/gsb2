import type {
  Batch,
  BatchFilter,
  BatchStats,
  CommonCellPair,
  EffectiveCell,
  ExcludedCell,
  ExclusionReason,
  ParticipationBreakdown,
  RawReading,
} from '../types';
import { cellCenterInBox } from './geometry';

const REASON_TEXT: Record<ExclusionReason, string> = {
  unmeasured: '当天未测',
  unusable: '测了但不能用',
  'manual-excluded': '手动勾掉',
  'outside-include-box': '在框选范围之外',
  'inside-exclude-box': '落在剔除框内',
};

function emptyFilter(): BatchFilter {
  return { boxMode: 'none', box: null, excludedCellIds: [], remeasures: [] };
}

export function createEmptyFilters(batches: Batch[]): Record<string, BatchFilter> {
  const map: Record<string, BatchFilter> = {};
  for (const b of batches) map[b.id] = emptyFilter();
  return map;
}

/** 深拷贝试算条件,分享/重置时使用 */
export function cloneFilter(f: BatchFilter): BatchFilter {
  return {
    boxMode: f.boxMode,
    box: f.box ? { ...f.box } : null,
    excludedCellIds: [...f.excludedCellIds],
    remeasures: f.remeasures.map((r) => ({ ...r })),
  };
}

function readingMap(batch: Batch): Map<string, RawReading> {
  const m = new Map<string, RawReading>();
  for (const r of batch.readings) m.set(r.cellId, r);
  return m;
}

/**
 * 计算一个批次在给定试算条件下的参与情况。
 * 判定顺序: 框选 → 手动剔除 → 读数有效性(补测优先,且保留原始状态与理由)。
 */
export function computeParticipation(batch: Batch, filter: BatchFilter, cellAreaM2: number): ParticipationBreakdown {
  const readings = readingMap(batch);
  const remeasureMap = new Map(filter.remeasures.map((r) => [r.cellId, r]));
  const manual = new Set(filter.excludedCellIds);

  const effective: EffectiveCell[] = [];
  const excluded: ExcludedCell[] = [];

  for (const cell of batch.cells) {
    const reading = readings.get(cell.cellId);
    const originalStatus = reading?.status ?? 'unmeasured';
    const originalReason = reading?.reason ?? null;
    const pushExcluded = (reason: ExclusionReason) => {
      excluded.push({ cellId: cell.cellId, reason, reasonText: REASON_TEXT[reason], originalStatus, originalReason });
    };

    // 1. 框选(按小格中心归属,边界格不会被切成两半)
    if (filter.box && filter.boxMode !== 'none') {
      const inside = cellCenterInBox(cell, filter.box);
      if (filter.boxMode === 'include' && !inside) {
        pushExcluded('outside-include-box');
        continue;
      }
      if (filter.boxMode === 'exclude' && inside) {
        pushExcluded('inside-exclude-box');
        continue;
      }
    }

    // 2. 手动勾掉
    if (manual.has(cell.cellId)) {
      pushExcluded('manual-excluded');
      continue;
    }

    // 3. 读数有效性:补测优先
    const remeasure = remeasureMap.get(cell.cellId);
    if (remeasure) {
      effective.push({
        cellId: cell.cellId,
        value: remeasure.value,
        areaM2: cellAreaM2,
        source: 'remeasure',
        originalStatus,
        originalReason,
      });
      continue;
    }

    if (reading && reading.status === 'ok' && reading.value !== null) {
      effective.push({
        cellId: cell.cellId,
        value: reading.value,
        areaM2: cellAreaM2,
        source: 'raw',
        originalStatus: 'ok',
        originalReason: null,
      });
      continue;
    }

    // 未补测的未测/不能用格
    pushExcluded(originalStatus === 'unusable' ? 'unusable' : 'unmeasured');
  }

  const effectiveAreaM2 = effective.reduce((s, c) => s + c.areaM2, 0);
  const totalLayoutAreaM2 = batch.cells.length * cellAreaM2;
  return { effective, excluded, effectiveAreaM2, totalLayoutAreaM2 };
}

export function computeStats(
  batchId: string,
  batch: Batch,
  participation: ParticipationBreakdown,
): BatchStats {
  const { effective } = participation;
  const sumValue = effective.reduce((s, c) => s + c.value, 0);
  const effectiveCount = effective.length;
  const zeros = effective.filter((c) => c.value === 0).length;
  // 全批次原始状态计数(补测不抹掉原始状态,界面另以 source 标记补测格)
  const rawUnmeasured = batch.readings.filter((r) => r.status === 'unmeasured').length;
  const rawUnusable = batch.readings.filter((r) => r.status === 'unusable').length;

  return {
    batchId,
    cellCount: batch.cells.length,
    effectiveCount,
    sumValue,
    density: effectiveCount > 0 ? sumValue / participation.effectiveAreaM2 : null,
    meanPerCell: effectiveCount > 0 ? sumValue / effectiveCount : null,
    zeros,
    unmeasured: rawUnmeasured,
    unusable: rawUnusable,
  };
}

/**
 * 共同范围:两侧 effective 中 cellId 相同的小格配对。
 * 注意只按稳定编号配对,几何位置不参与。
 */
export function buildCommonPairs(cellsA: EffectiveCell[], cellsB: EffectiveCell[]): CommonCellPair[] {
  const mapB = new Map(cellsB.map((c) => [c.cellId, c]));
  const pairs: CommonCellPair[] = [];
  for (const a of cellsA) {
    const b = mapB.get(a.cellId);
    if (!b) continue;
    pairs.push({
      cellId: a.cellId,
      valueA: a.value,
      valueB: b.value,
      sourceA: a.source,
      sourceB: b.source,
      diff: b.value - a.value,
    });
  }
  return pairs.sort((p1, p2) => Math.abs(p2.diff) - Math.abs(p1.diff));
}

export function statsFromEffective(batchId: string, cells: EffectiveCell[], areaM2: number): BatchStats | null {
  if (cells.length === 0) return null;
  const sumValue = cells.reduce((s, c) => s + c.value, 0);
  return {
    batchId,
    cellCount: cells.length,
    effectiveCount: cells.length,
    sumValue,
    density: sumValue / areaM2,
    meanPerCell: sumValue / cells.length,
    zeros: cells.filter((c) => c.value === 0).length,
    unmeasured: 0,
    unusable: 0,
  };
}
