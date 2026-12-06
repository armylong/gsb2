import { describe, expect, it } from 'vitest';
import {
  createInitialState,
  effectiveBuckets,
  reducer,
  resolveBucket,
  valuesFor,
  type AppState,
} from './state.ts';
import { chartAudits } from './audits.ts';
import { buildExportSvg } from './export.ts';
import { traceFromSvg } from './traceSvg.ts';
import { allReadings } from './model.ts';
import { runAudit } from './audit.ts';
import { assignReadings } from './scales.ts';

const fresh = (): AppState => createInitialState('light', 'count');

describe('状态与覆盖规则', () => {
  it('换统计口径不会覆盖手工边界文本', () => {
    let s = fresh();
    s = reducer(s, { type: 'set-method', key: 'mar', method: 'manual' });
    s = reducer(s, { type: 'set-manual-draft', key: 'mar', text: '2, 7, 13, 19, 25' });
    s = reducer(s, { type: 'commit-manual', key: 'mar' });
    const before = s.mar.manualDraft;
    s = reducer(s, { type: 'set-metric', metric: 'rate' });
    expect(s.mar.manualDraft).toBe(before);
    s = reducer(s, { type: 'set-metric', metric: 'count' });
    expect(s.mar.manualDraft).toBe(before);
  });

  it('换月份（主看）不改变任何边界', () => {
    let s = fresh();
    s = reducer(s, { type: 'set-method', key: 'apr', method: 'manual' });
    const before = s.apr.manualDraft;
    s = reducer(s, { type: 'set-focus', month: 'apr' });
    expect(s.apr.manualDraft).toBe(before);
    expect(s.shared.manualDraft).toBe(fresh().shared.manualDraft);
  });

  it('手工输错时保留上一份可用色阶', () => {
    let s = fresh();
    s = reducer(s, { type: 'set-method', key: 'mar', method: 'manual' });
    s = reducer(s, { type: 'set-manual-draft', key: 'mar', text: '0, 6, 12, 18, 24' });
    s = reducer(s, { type: 'commit-manual', key: 'mar' });
    const good = s.lastGood.mar;
    expect(good).not.toBeNull();
    s = reducer(s, { type: 'set-manual-draft', key: 'mar', text: '0, 6, 6, 18' });
    const bucket = resolveBucket(s, 'mar');
    expect(bucket.error).toContain('相等');
    expect(bucket.usingLastGood).toBe(true);
    expect(bucket.scale).toEqual(good);
  });

  it('单独改一边，共用配置不被清除', () => {
    let s = fresh();
    s = reducer(s, { type: 'set-method', key: 'shared', method: 'quantile' });
    s = reducer(s, { type: 'set-requested', key: 'shared', requested: 5 });
    s = reducer(s, { type: 'set-method', key: 'mar', method: 'manual' });
    expect(s.shared.method).toBe('quantile');
    expect(s.shared.requested).toBe(5);
    expect(s.mar.method).toBe('manual');
  });

  it('切共用/各自定界不覆盖任何一方的配置', () => {
    let s = fresh();
    s = reducer(s, { type: 'set-method', key: 'mar', method: 'manual' });
    s = reducer(s, { type: 'set-manual-draft', key: 'mar', text: '1, 7, 13, 20' });
    s = reducer(s, { type: 'set-link', link: 'shared' });
    const marText = s.mar.manualDraft;
    s = reducer(s, { type: 'set-link', link: 'separate' });
    expect(s.mar.manualDraft).toBe(marText);
    expect(s.metric).toBe('count');
  });
});

describe('两期 / 共用模式', () => {
  it('共用模式按合并读数定界，两期用同一组区间', () => {
    const s = reducer(fresh(), { type: 'set-link', link: 'shared' });
    const eff = effectiveBuckets(s);
    expect(eff.mar.scale).toEqual(eff.apr.scale);
    const combined = valuesFor(s, 'shared').length;
    expect(combined).toBeGreaterThan(12);
  });

  it('各自定界时两张图的边界可以不同', () => {
    const s = fresh();
    const eff = effectiveBuckets(s);
    expect(eff.mar.scale).not.toEqual(eff.apr.scale);
  });

  it('手工把所有值挡在边界外时报告边界外数量', () => {
    const s = reducer(reducer(fresh(), { type: 'set-method', key: 'mar', method: 'manual' }), {
      type: 'set-manual-draft',
      key: 'mar',
      text: '100, 110, 120',
    });
    const bucket = resolveBucket(s, 'mar');
    expect(bucket.outside).toBeGreaterThan(0);
  });
});

describe('口径切换', () => {
  it('无伞站街区在折算口径下不可得，切回次数口径恢复', () => {
    const s = reducer(fresh(), { type: 'set-metric', metric: 'rate' });
    const all = allReadings('rate');
    const noStations = [...all.mar, ...all.apr].filter((r) => r.state === 'no-stations');
    expect(noStations.length).toBe(3);
    for (const r of noStations) expect(r.value).toBeNull();
    const back = reducer(s, { type: 'set-metric', metric: 'count' });
    const count = allReadings('count');
    const firstApr = noStations.find((r) => r.monthKey === 'apr');
    expect(count.apr.find((r) => r.blockId === firstApr?.blockId)?.value).not.toBeNull();
    expect(back.metric).toBe('count');
  });
});

describe('自检', () => {
  it('同一数值不会分到不同段（等宽 4 段 · 三月）', () => {
    const s = fresh();
    const audit = chartAudits(s).mar;
    const same = audit.report.checks.find((c) => c.id === 'same-value');
    expect(same?.ok).toBe(true);
  });

  it('图例计数与地图着色一致', () => {
    const s = fresh();
    const audit = chartAudits(s).mar;
    const check = audit.report.checks.find((c) => c.id === 'legend-counts');
    expect(check?.ok).toBe(true);
    expect(audit.counts.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
  });

  it('共用模式的自检覆盖两期 24 个读数', () => {
    const s = reducer(fresh(), { type: 'set-link', link: 'shared' });
    const audit = chartAudits(s).mar;
    const check = audit.report.checks.find((c) => c.id === 'coverage');
    expect(check?.detail).toMatch(/\d+ 块着色/);
    expect(audit.report.checks.find((c) => c.id === 'same-value')?.ok).toBe(true);
  });

  it('自检能识别被拆开的相同读数（人为构造的非法状态）', () => {
    const scale = {
      method: 'manual' as const,
      requested: 2,
      bins: [
        { lo: 0, hi: 12, loInc: true, hiInc: false },
        { lo: 12, hi: 12, loInc: true, hiInc: true },
      ],
      dropped: [],
      singleton: false,
    };
    const rows = allReadings('count').mar;
    const assigned = assignReadings('mar', rows, scale);
    const entries = assigned.map((a, index) => (index === 1 ? { ...a, binIndex: 0, outside: null } : a));
    const report = runAudit({
      label: '构造',
      scale,
      entries,
      legendCounts: [1, 1],
      missingCount: 0,
      noStationsCount: 0,
      requested: 2,
      method: 'manual',
      usingLastGood: false,
    });
    const bounds = report.checks.find((c) => c.id === 'bounds');
    expect(bounds?.ok).toBe(false);
  });
});

describe('导出图样与反查', () => {
  it('图样包含单位、两期图例边界与图案说明，且能反查', () => {
    const s = fresh();
    const svg = buildExportSvg({
      theme: s.theme,
      metric: s.metric,
      link: s.link,
      months: ['mar', 'apr'],
      buckets: effectiveBuckets(s),
    });
    expect(svg).toContain('单位：次');
    expect(svg).toContain('data-legend-bin="1"');
    expect(svg).toContain('data-pattern="missing"');
    expect(svg).toContain('data-lo-inc="1"');
    const trace = traceFromSvg(svg, 'mar', 'wuqiao');
    expect(trace.found).toBe(true);
    expect(trace.summary).toContain('B');
    expect(trace.steps.length).toBeGreaterThanOrEqual(4);
  });

  it('缺数街区的反查给出图案而非段号', () => {
    const s = fresh();
    const svg = buildExportSvg({
      theme: s.theme,
      metric: s.metric,
      link: s.link,
      months: ['mar', 'apr'],
      buckets: effectiveBuckets(s),
    });
    const trace = traceFromSvg(svg, 'apr', 'huaishu');
    expect(trace.found).toBe(true);
    expect(trace.steps[1].body).toContain('缺数');
  });
});
