/**
 * 分段一致性自检：每次定界变化后都跑一遍。
 *
 * 检查四件事：
 * 1. 有数据的区块要么落进某一段，要么明确标为「边界外」，不能无声消失；
 * 2. 同一个读数值一定落在同一段（跨两期共用色阶时也成立）；
 * 3. 图例每段计数与地图上着色区块的数量一致；
 * 4. 段的边界有序、互不重叠。
 */

import { fmtEdge, quant, type Assigned, type Scale } from './scales.ts';

export interface AuditCheck {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface AuditInput {
  label: string;
  scale: Scale | null;
  /** 该色阶覆盖的全部有数据区块（共用模式含两期） */
  entries: Assigned[];
  legendCounts: number[];
  missingCount: number;
  noStationsCount: number;
  requested: number;
  method: 'equal' | 'quantile' | 'manual';
  /** 手工输入有误、正在沿用旧色阶 */
  usingLastGood: boolean;
  error?: string;
}

export interface AuditReport {
  label: string;
  checks: AuditCheck[];
  ok: boolean;
  summary: string;
}

function groupByValue(entries: Assigned[]): Map<number, Assigned[]> {
  const map = new Map<number, Assigned[]>();
  for (const e of entries) {
    if (e.reading.value === null) continue;
    const v = quant(e.reading.value);
    const list = map.get(v);
    if (list) list.push(e);
    else map.set(v, [e]);
  }
  return map;
}

export function runAudit(input: AuditInput): AuditReport {
  const { label, scale, entries, legendCounts, missingCount, noStationsCount, requested, method } =
    input;
  const checks: AuditCheck[] = [];

  checks.push({
    id: 'scale-present',
    label: '色阶可用',
    ok: scale !== null && (scale.bins.length > 0 || entries.length === 0),
    detail: scale
      ? input.error
        ? `手工输入有误：「${input.error}」${input.usingLastGood ? '；地图沿用上一份可用色阶' : '；当前无可用旧色阶'}`
        : `${scale.bins.length} 段`
      : input.error ?? '没有可着色数据',
  });

  const boundariesOk = (() => {
    if (!scale) return false;
    if (scale.bins.length === 0) return entries.length === 0;
    for (let i = 0; i < scale.bins.length; i++) {
      const b = scale.bins[i];
      if (b.lo > b.hi) return false;
      if (b.lo === b.hi && !(b.loInc && b.hiInc)) return false;
      if (b.lo === b.hi && scale.bins.length > 1) return false;
      if (i > 0) {
        const prev = scale.bins[i - 1];
        if (prev.hi !== b.lo) return false;
        // 相邻段共用一条边：前一段不含上界、下一段含下界才算不重叠；
        // 两端都含同一条边则视为重叠。
        if (prev.hiInc && b.loInc) return false;
      }
    }
    return true;
  })();
  checks.push({
    id: 'bounds',
    label: '边界有序、区间互不重叠',
    ok: boundariesOk,
    detail: scale
      ? scale.bins
          .map((b) =>
            b.hiInc ? `[${fmtEdge(b.lo)}, ${fmtEdge(b.hi)}]` : `[${fmtEdge(b.lo)}, ${fmtEdge(b.hi)})`,
          )
          .join('  ') || '无区间'
      : '无可检查的边界',
  });

  const unaccounted = entries.filter(
    (e) => e.reading.value !== null && e.binIndex === null && e.outside === null,
  );
  checks.push({
    id: 'coverage',
    label: '每个有数据的区块都有归属',
    ok: unaccounted.length === 0,
    detail:
      unaccounted.length === 0
        ? `${entries.filter((e) => e.binIndex !== null).length} 块着色，${entries.filter((e) => e.outside !== null).length} 块边界外`
        : `${unaccounted.map((e) => e.reading.blockId).join('、')} 未着色也未标越界`,
  });

  const groups = groupByValue(entries);
  const splitValues: Array<{ value: number; bins: string[] }> = [];
  for (const [v, list] of groups) {
    const targets = new Set(
      list.map((e) => (e.binIndex !== null ? `B${e.binIndex + 1}` : e.outside ?? '未着色')),
    );
    if (targets.size > 1) splitValues.push({ value: v, bins: [...targets] });
  }
  checks.push({
    id: 'same-value',
    label: '相同的数值不会分到不同段',
    ok: splitValues.length === 0,
    detail:
      splitValues.length === 0
        ? `检查了 ${groups.size} 个不同读数，无拆分`
        : splitValues
            .map((s) => `${fmtEdge(s.value)} 同时落在 ${s.bins.join(' / ')}`)
            .join('；'),
  });

  const assignmentCounts = scale ? scale.bins.map(() => 0) : [];
  for (const e of entries) {
    if (e.binIndex !== null && assignmentCounts[e.binIndex] !== undefined) {
      assignmentCounts[e.binIndex]++;
    }
  }
  const legendOk =
    scale !== null &&
    legendCounts.length === assignmentCounts.length &&
    legendCounts.every((n, i) => n === assignmentCounts[i]);
  checks.push({
    id: 'legend-counts',
    label: '图例计数与地图着色一致',
    ok: legendOk,
    detail: scale
      ? `图例 ${legendCounts.join(' / ') || '空'}；地图 ${assignmentCounts.join(' / ') || '空'}`
      : '无图例',
  });

  const emptyBins = scale
    ? scale.bins
        .map((b, i) => ({ b, i, n: assignmentCounts[i] ?? 0 }))
        .filter((x) => x.n === 0)
    : [];
  if (scale && scale.bins.length > 0) {
    checks.push({
      id: 'empty-bins',
      label: '没有空段',
      ok: method === 'manual' || emptyBins.length === 0,
      detail:
        emptyBins.length === 0
          ? '每段都有区块'
          : `空段：${emptyBins.map((x) => `B${x.i + 1} [${fmtEdge(x.b.lo)}, ${fmtEdge(x.b.hi)}${x.b.hiInc ? ']' : ')'}`).join('、')}${
              method === 'manual' ? '（手工定界允许留空段）' : ''
            }`,
    });
  }

  checks.push({
    id: 'actual-bins',
    label: '实际区间数',
    ok: true,
    detail: scale
      ? `请求 ${requested} 段，实际 ${scale.bins.length} 段${
          method === 'quantile' && scale.bins.length < requested
            ? '（并列值跨切点，宁少不拆）'
            : method === 'equal' && scale.bins.length < requested
              ? `（${requested - scale.bins.length} 段没有数据，已收起）`
              : ''
        }`
      : '无',
  });

  checks.push({
    id: 'non-values',
    label: '缺数与无法折算已单列',
    ok: true,
    detail: `缺数 ${missingCount} 块；无法折算 ${noStationsCount} 块（不参与分段）`,
  });

  const ok = checks.every((c) => c.ok);
  const failed = checks.filter((c) => !c.ok);
  return {
    label,
    checks,
    ok,
    summary: ok ? '全部通过' : `${failed.length} 项未通过：${failed.map((c) => c.label).join('、')}`,
  };
}
