import { describe, expect, it } from 'vitest';
import { FilterPipeline, StaleRunError, ViewCommitGuard } from '../src/core/filter';
import type { CalibrationRecord, FilterCriteria } from '../src/core/types';

function makeRecords(n: number): CalibrationRecord[] {
  const out: CalibrationRecord[] = [];
  for (let i = 0; i < n; i++) {
    const id = `CAL-${String(i + 1).padStart(6, '0')}`;
    out.push({
      id,
      legacyCode: i % 50 === 0 ? `OLD-${i}` : '',
      name: i % 3 === 0 ? '标准铂电阻温度计 SPRT-25 校准记录' : `精密压力表 Y-${i % 12} 校准记录`,
      item: '示值',
      unit: 'MPa',
      instrumentId: `INS-${i % 100}`,
      instrumentSerial: `SN-${i}`,
      instrumentModel: '模型',
      batchId: `BATCH-${String(Math.floor(i / 50) + 1).padStart(3, '0')}`,
      organization: '实验室',
      operator: '操作员',
      calibratedAt: '2025-01-01',
      validUntil: '2026-01-01',
      status: (['valid', 'due-soon', 'expired', 'revised'] as const)[i % 4],
      result: 'pass',
      certificateNo: `CERT-${i}`,
    });
  }
  return out;
}

const criteria = (query: string, extra: Partial<FilterCriteria> = {}): FilterCriteria => ({
  query,
  status: 'all',
  batch: 'all',
  ...extra,
});

describe('FilterPipeline 代次守卫', () => {
  it('正确执行关键词与状态/批次过滤', async () => {
    const pipe = new FilterPipeline(makeRecords(3000));
    const r = await pipe.run(criteria('SPRT'));
    expect(r.gen).toBe(1);
    expect(r.items.every((x) => x.name.includes('SPRT'))).toBe(true);
    expect(r.matched).toBe(1000); // i % 3 === 0
    const byStatus = await pipe.run(criteria('', { status: 'expired' }));
    expect(byStatus.items.every((x) => x.status === 'expired')).toBe(true);
    expect(byStatus.matched).toBe(750); // i % 4 === 2
    const byBatch = await pipe.run(criteria('', { batch: 'BATCH-001' }));
    expect(byBatch.matched).toBe(50);
  });

  it('快速连续替换筛选时，只有最新运行能返回结果，旧运行抛 StaleRunError', async () => {
    const pipe = new FilterPipeline(makeRecords(6000));
    const p1 = pipe.run(criteria('压力表'));
    const p2 = pipe.run(criteria('SPRT'));
    const results = await Promise.allSettled([p1, p2]);
    expect(results[0].status).toBe('rejected');
    if (results[0].status === 'rejected') {
      expect(results[0].reason).toBeInstanceOf(StaleRunError);
    }
    expect(results[1].status).toBe('fulfilled');
    if (results[1].status === 'fulfilled') {
      expect(results[1].value.criteria.query).toBe('SPRT');
      expect(results[1].value.gen).toBe(2);
      expect(results[1].value.items.every((r) => r.name.includes('SPRT'))).toBe(true);
    }
    expect(pipe.currentGen).toBe(2);
    expect(pipe.staleAborts).toBeGreaterThanOrEqual(1);
    expect(pipe.lastCommittedGen).toBe(2);
  });

  it('8 路重叠运行只有最后一路提交', async () => {
    const pipe = new FilterPipeline(makeRecords(12000));
    const queries = ['压力', '温度', '质量', '长度', 'pH', '流量', '扭矩', '三坐标'];
    const settled = await Promise.allSettled(queries.map((q) => pipe.run(criteria(q))));
    const fulfilled = settled.filter((s) => s.status === 'fulfilled');
    expect(fulfilled.length).toBe(1);
    const last = fulfilled[0] as PromiseFulfilledResult<{ criteria: FilterCriteria }>;
    expect(last.value.criteria.query).toBe(queries[queries.length - 1]);
    expect(settled.filter((s) => s.status === 'rejected').length).toBe(7);
  });

  it('ViewCommitGuard 只接受当前令牌', () => {
    const guard = new ViewCommitGuard();
    const t1 = guard.next();
    const t2 = guard.next();
    expect(guard.isCurrent(t1)).toBe(false);
    expect(guard.isCurrent(t2)).toBe(true);
  });
});
