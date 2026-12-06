/**
 * 自检、图例与高亮数据。
 *
 * - 独立模式下，每张图有自己的色阶与自检；
 * - 共用模式下，两张图共用一份色阶与一份合并自检（以 24 个读数来检查），
 *   但每张图仍按自己那 12 个街区着色；
 * - 图例高亮按「区间数值」在两个月里同时查找，因此两期各自定界时也能联动高亮。
 */

import { MONTH_LABEL, MONTH_IDS, type MonthId } from './model.ts';
import { runAudit, type AuditReport } from './audit.ts';
import { assignReadings, inBin, type Assigned, type Bin, type Scale } from './scales.ts';
import {
  effectiveBuckets,
  resolveBucket,
  type AppState,
  type BucketKey,
  type ResolvedBucket,
} from './state.ts';

export interface SpecialRows {
  missing: string[];
  noStations: string[];
  outside: string[];
}

export interface ChartAudit {
  /** 这张图当前生效的分段配置（共用模式下指向共用配置） */
  bucket: ResolvedBucket;
  /** 这张图（一期 12 块）的归段结果 */
  assigned: Assigned[];
  /** 这张图自身的每段计数 */
  counts: number[];
  /** 图例展示用的每段计数：共用模式为两期合计 */
  legendCounts: number[];
  report: AuditReport;
  sharedView: boolean;
  label: string;
  special: SpecialRows;
}

function specialOf(assigned: Assigned[]): SpecialRows {
  return {
    missing: assigned.filter((a) => a.reading.state === 'missing').map((a) => a.reading.blockId),
    noStations: assigned.filter((a) => a.reading.state === 'no-stations').map((a) => a.reading.blockId),
    outside: assigned.filter((a) => a.outside !== null).map((a) => a.reading.blockId),
  };
}

function countsOf(assigned: Assigned[], scale: Scale | null): number[] {
  return scale ? scale.bins.map((_, i) => assigned.filter((a) => a.binIndex === i).length) : [];
}

function reportOf(
  bucket: ResolvedBucket,
  entries: Assigned[],
  legendCounts: number[],
  label: string,
): AuditReport {
  return runAudit({
    label,
    scale: bucket.scale,
    entries,
    legendCounts,
    missingCount: bucket.readings.filter((r) => r.state === 'missing').length,
    noStationsCount: bucket.readings.filter((r) => r.state === 'no-stations').length,
    requested: bucket.config.requested,
    method: bucket.config.method,
    usingLastGood: bucket.usingLastGood,
    error: bucket.error,
  });
}

export function chartAudits(state: AppState): Record<MonthId, ChartAudit> {
  const eff = effectiveBuckets(state);
  if (state.link === 'separate') {
    return Object.fromEntries(
      MONTH_IDS.map((m) => {
        const bucket = eff[m];
        const assigned = bucket.scale ? assignReadings(m, bucket.readings, bucket.scale) : [];
        const counts = countsOf(assigned, bucket.scale);
        return [
          m,
          {
            bucket,
            assigned,
            counts,
            legendCounts: counts,
            report: reportOf(bucket, assigned, counts, MONTH_LABEL[m]),
            sharedView: false,
            label: MONTH_LABEL[m],
            special: specialOf(assigned),
          } satisfies ChartAudit,
        ];
      }),
    ) as Record<MonthId, ChartAudit>;
  }

  const sharedBucket = resolveBucket(state, 'shared');
  const perMonth = Object.fromEntries(
    MONTH_IDS.map((m) => {
      const bucket = eff[m];
      const assigned = bucket.scale ? assignReadings(m, bucket.readings, bucket.scale) : [];
      return [m, assigned];
    }),
  ) as Record<MonthId, Assigned[]>;
  const combined = [...perMonth.mar, ...perMonth.apr];
  const legendCounts = countsOf(combined, sharedBucket.scale);
  const report = reportOf(sharedBucket, combined, legendCounts, '共用色阶（两期合并）');
  const bucketView: ResolvedBucket = { ...sharedBucket };
  const result = {} as Record<MonthId, ChartAudit>;
  for (const m of MONTH_IDS) {
    const assigned = perMonth[m];
    result[m] = {
      bucket: bucketView,
      assigned,
      counts: countsOf(assigned, sharedBucket.scale),
      legendCounts,
      report,
      sharedView: true,
      label: '共用色阶（两期合并）',
      special: specialOf(assigned),
    };
  }
  return result;
}

export function auditForBucket(state: AppState, key: BucketKey): ChartAudit {
  if (key === 'shared') {
    // 复用 chartAudits 的合并自检
    const shared = chartAudits({ ...state, link: 'shared' }).mar;
    return shared;
  }
  const eff = effectiveBuckets(state);
  const bucket = eff[key as MonthId];
  const assigned = bucket.scale ? assignReadings(key as MonthId, bucket.readings, bucket.scale) : [];
  const counts = countsOf(assigned, bucket.scale);
  return {
    bucket,
    assigned,
    counts,
    legendCounts: counts,
    report: reportOf(bucket, assigned, counts, MONTH_LABEL[key as MonthId]),
    sharedView: false,
    label: MONTH_LABEL[key as MonthId],
    special: specialOf(assigned),
  };
}

export interface LegendBin {
  binIndex: number;
  bin: Bin;
  /** 两期各自落入该区间数值的街区（按区间匹配，不按各自段号） */
  ids: Record<MonthId, string[]>;
  total: number;
}

export interface LegendModel {
  scale: Scale | null;
  bins: LegendBin[];
  /** 手工边界外的读数（按区间数值落在边界之外） */
  outside: Record<MonthId, string[]>;
}

export function legendModel(state: AppState, scale: Scale | null): LegendModel {
  const eff = effectiveBuckets(state);
  const emptyScale = { method: 'manual' as const, requested: 0, bins: [], dropped: [], singleton: false };
  const perMonth = MONTH_IDS.map((m) => ({
    m,
    rows: eff[m].readings.map((r) => ({
      r,
      assigned: assignReadings(m, [r], scale ?? emptyScale)[0],
    })),
  }));
  const bins: LegendBin[] = (scale?.bins ?? []).map((bin, i) => {
    const ids: Record<MonthId, string[]> = { mar: [], apr: [] };
    for (const { m, rows } of perMonth) {
      ids[m] = rows
        .filter((x) => x.r.value !== null && inBin(bin, x.r.value))
        .map((x) => x.r.blockId);
    }
    return { binIndex: i, bin, ids, total: ids.mar.length + ids.apr.length };
  });
  const outside: Record<MonthId, string[]> = { mar: [], apr: [] };
  for (const { m, rows } of perMonth) {
    outside[m] = rows.filter((x) => x.assigned?.outside !== null && x.assigned !== undefined).map((x) => x.r.blockId);
  }
  return { scale, bins, outside };
}
