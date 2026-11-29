import type { Batch, BatchComparison, BatchFilter, Dataset } from '../types';
import { buildCommonPairs, computeParticipation, computeStats, statsFromEffective } from './engine';

/** 组装两个批次的全范围 / 共同范围对照结果 */
export function compareBatches(dataset: Dataset, batchA: Batch, batchB: Batch, filters: Record<string, BatchFilter>): BatchComparison {
  const pa = computeParticipation(batchA, filters[batchA.id] ?? { boxMode: 'none', box: null, excludedCellIds: [], remeasures: [] }, dataset.cellAreaM2);
  const pb = computeParticipation(batchB, filters[batchB.id] ?? { boxMode: 'none', box: null, excludedCellIds: [], remeasures: [] }, dataset.cellAreaM2);

  const statsA = computeStats(batchA.id, batchA, pa);
  const statsB = computeStats(batchB.id, batchB, pb);

  const pairs = buildCommonPairs(pa.effective, pb.effective);
  const commonIds = new Set(pairs.map((p) => p.cellId));
  const onlyA = pa.effective.filter((c) => !commonIds.has(c.cellId));
  const onlyB = pb.effective.filter((c) => !commonIds.has(c.cellId));
  const commonAreaM2 = pairs.length * dataset.cellAreaM2;

  const commonCellsA = pa.effective.filter((c) => commonIds.has(c.cellId));
  const commonCellsB = pb.effective.filter((c) => commonIds.has(c.cellId));

  return {
    batchAId: batchA.id,
    batchBId: batchB.id,
    statsA,
    statsB,
    full: { statsA, statsB },
    common: {
      pairs,
      commonAreaM2,
      statsA: statsFromEffective(batchA.id, commonCellsA, commonAreaM2),
      statsB: statsFromEffective(batchB.id, commonCellsB, commonAreaM2),
      onlyA,
      onlyB,
    },
  };
}
