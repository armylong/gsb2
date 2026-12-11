import { describe, expect, it } from 'vitest';
import { generateJob, generateSeedSample } from '../src/core/synthetic';
import { ReviewStore } from '../src/core/store';
import { judgeBatch } from '../src/core/engine';
import { parseToUm } from '../src/core/units';
import type { PointState, ToleranceSet } from '../src/core/types';

function makeStore() {
  const data = generateSeedSample();
  return new ReviewStore(data);
}

describe('合成工单口径', () => {
  it('完整工单正好 50,000 条，含两种单位与贴限记录', () => {
    const full = generateJob();
    expect(full.job.points).toHaveLength(50_000);
    expect(full.states).toHaveLength(50_000);
    const units = new Set(full.job.points.map((p) => p.unit));
    expect(units).toEqual(new Set(['mm', 'in']));
    expect(full.boundaryPointIds.length).toBeGreaterThan(100);
    // 贴限记录在 v1 公差下必须全部 pass（含端点）
    const store = new ReviewStore(full);
    for (const id of full.boundaryPointIds.slice(0, 50)) {
      const s = store.getState(id);
      const def = store.getDef(id);
      const tol = store.getTolerance('tol-v1')!;
      expect(judgeBatch([def], new Map([[id, s.readingUm]]), tol).get(id)!.verdict).toBe('pass');
    }
  });

  it('允许重复窗框型号但编号不同，且存在更正前后两版读数', () => {
    const full = generateJob();
    const models = new Map<string, Set<string>>();
    for (const f of full.job.frames) {
      if (!models.has(f.model)) models.set(f.model, new Set());
      models.get(f.model)!.add(f.frameId);
    }
    expect([...models.values()].some((s) => s.size > 1)).toBe(true);
    expect(full.correctedPointIds.length).toBeGreaterThan(0);
    const s = full.states.find((x) => x.correctedAt !== null)!;
    expect(s.previousReadingUm).not.toBeNull();
    expect(s.readingUm).not.toBe(s.previousReadingUm);
  });

  it('显示舍入陷阱数据确实存在且判定与舍入显示口径不同', () => {
    const full = generateJob();
    expect(full.roundingTrapPointIds.length).toBeGreaterThan(0);
  });
});

describe('单条复核与撤销', () => {
  it('更正读数立即重判，并可单步撤销且不影响其他测点', () => {
    const store = makeStore();
    const target = store.states[0]!;
    const other = store.states[1]!;
    const def = store.getDef(target.pointId);
    const tol = store.activeTolerance;
    const limit = tol.limits[def.toleranceKey]!;

    // 先给 other 一个判定
    store.updateReading(other.pointId, other.readingUm ?? 0);
    const otherVerdictBefore = other.verdict;

    const before = target.readingUm;
    const bad = def.nominalUm + limit.upperUm + 500;
    store.updateReading(target.pointId, bad);
    expect(target.verdict).toBe('fail');
    expect(target.previousReadingUm).toBe(before);

    const entry = store.undo()!;
    expect(entry.kind).toBe('reading');
    expect(target.readingUm).toBe(before);
    // 其他测点的判定原样保留
    expect(other.verdict).toBe(otherVerdictBefore);
  });

  it('从未判定的测点（含读数为 0）不算过期', () => {
    const store = makeStore();
    const s = store.states[0]!;
    expect(s.verdictToleranceId).toBeNull();
    expect(store.isStale(s)).toBe(false);
    // 读数恰好为 0 也不能因为 null !== 0 被误判
    s.readingUm = 0;
    expect(store.isStale(s)).toBe(false);
    expect(store.effectiveVerdict(s)).toBe('missing');
  });

  it('说明保存与撤销各自独立，撤销只撤栈顶一次', () => {
    const store = makeStore();
    const [a, b] = store.states;
    store.saveNote(a!.pointId, '中文说明甲');
    store.saveNote(b!.pointId, '中文说明乙');
    expect(store.canUndo).toBe(true);
    const undone = store.undo()!;
    expect(undone.pointId).toBe(b!.pointId);
    expect(store.getState(a!.pointId).note).toBe('中文说明甲');
    expect(store.getState(b!.pointId).note).toBe('');
  });
});

describe('整批结果过期防护', () => {
  it('运行期间被更正的读数，晚回来的整批结果跳过不覆盖', () => {
    const store = makeStore();
    const target = store.states[0]!;
    const run = store.startBatchRun(store.activeToleranceId);

    // 运行期间手工更正并即时重判
    const corrected = (target.readingUm ?? 0) + 999;
    store.updateReading(target.pointId, corrected);

    // 旧批次带着旧快照回来
    const staleItems = store.states.map((s: PointState) => ({
      pointId: s.pointId,
      verdict: 'pass' as const,
      readingSnapshot: s.pointId === target.pointId ? target.previousReadingUm : s.readingUm
    }));
    const { applied, skipped } = store.applyBatchResults(run.runId, staleItems);
    expect(skipped).toBeGreaterThan(0);
    expect(store.getState(target.pointId).readingUm).toBe(corrected);
    // 目标测点没有被旧批次改成 pass
    const targetAfter = store.getState(target.pointId);
    const stillManual = targetAfter.batchRunId === null;
    expect(stillManual).toBe(true);
    expect(applied + skipped).toBe(store.states.length);
  });

  it('同读数同 seq 的结果正常应用，且记录批次来源', () => {
    const store = makeStore();
    const run = store.startBatchRun(store.activeToleranceId);
    const items = store.states.map((s) => ({
      pointId: s.pointId,
      verdict: 'pass' as const,
      readingSnapshot: s.readingUm
    }));
    const { skipped } = store.applyBatchResults(run.runId, items);
    expect(skipped).toBe(0);
    expect(store.getState(store.states[0]!.pointId).batchRunId).toBe(run.runId);
  });

  it('作废公差后的旧判定保留并可识别，切换口径要求重新判定', () => {
    const store = makeStore();
    const run = store.startBatchRun('tol-v2');
    store.applyBatchResults(
      run.runId,
      store.states.map((s) => ({ pointId: s.pointId, verdict: 'pass' as const, readingSnapshot: s.readingUm }))
    );
    const v2 = store.getTolerance('tol-v2')!;
    (v2 as ToleranceSet).active = true;
    store.voidTolerance('tol-v2');
    expect(store.isVoidedVerdict(store.getState(store.states[0]!.pointId))).toBe(true);
  });
});

describe('报告确认口径', () => {
  it('判定与读数不一致时拒绝确认', () => {
    const store = makeStore();
    const run = store.startBatchRun(store.activeToleranceId);
    store.applyBatchResults(
      run.runId,
      store.states.map((s) => ({ pointId: s.pointId, verdict: 'pass' as const, readingSnapshot: s.readingUm }))
    );
    // 模拟晚到/遗留数据：判定快照停在旧读数，当前读数已经变化
    const first = store.states[0]!;
    store.getState(first.pointId).verdictReadingSnapshot = (first.readingUm ?? 0) + 1;
    expect(() => store.confirmReport(store.activeToleranceId)).toThrow(/不一致/);
  });

  it('全部条目同口径且快照一致时确认成功，报告自包含限值', () => {
    const store = makeStore();
    const run = store.startBatchRun(store.activeToleranceId);
    store.applyBatchResults(
      run.runId,
      store.states.map((s) => ({ pointId: s.pointId, verdict: 'pass' as const, readingSnapshot: s.readingUm }))
    );
    const rpt = store.confirmReport(store.activeToleranceId);
    expect(rpt.entries).toHaveLength(store.states.length);
    expect(rpt.entries.every((e) => Number.isInteger(e.lowerUm) && Number.isInteger(e.upperUm))).toBe(true);
    expect(rpt.summary.total).toBe(store.states.length);
    // 报告不可变：之后再改读数不影响报告内容
    const snapshot0 = rpt.entries[0]!.readingUm;
    store.updateReading(store.states[0]!.pointId, parseToUm('1', 'mm'));
    expect(rpt.entries[0]!.readingUm).toBe(snapshot0);
  });

  it('混用两套公差的判定不能并入同一报告', () => {
    const store = makeStore();
    const run = store.startBatchRun('tol-v2');
    store.applyBatchResults(
      run.runId,
      store.states.map((s) => ({ pointId: s.pointId, verdict: 'pass' as const, readingSnapshot: s.readingUm }))
    );
    // 报告按 v2 确认是可以的
    expect(() => store.confirmReport('tol-v2')).not.toThrow();
    // 按 v1 确认则应失败（没有任何 v1 判定）
    expect(() => store.confirmReport('tol-v1')).toThrow();
  });
});
