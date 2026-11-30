import { describe, expect, it } from 'vitest';
import { formV1, formV2 } from '../../src/engine/forms';
import { evaluateForm, sectionGate } from '../../src/engine/validation';
import { findConflicts, runTrialOnBoth, alignFields } from '../../src/engine/diff';
import { applyHiddenValuePolicy } from '../../src/engine/lifecycle';
import type { FormValues } from '../../src/engine/types';

/** 一组在 v1 可以一路通过、在 v2 会被拦住的典型输入 */
function passingV1Inputs(): FormValues {
  return {
    age: 20, // v1: 18-65 通过；v2: 下限 21 被拦
    travelType: ['flight', 'hotel'],
    startDate: '2026-03-01',
    endDate: '2026-03-02', // v1: 晚于出发即可；v2: 间隔不足 3 天
    amount: 4000, // v1: <=5000 通过；v2: 超 3000 上限
    budget: 5000,
    companion: true,
    invoiceChannels: ['email', 'sms', 'paper'], // v2: 超 2 项上限
    agreeTerms: true,
  };
}

describe('两版同输入结果冲突', () => {
  it('v1 分段全部可通过，v2 在 age/endDate/amount/invoiceChannels 被拦', () => {
    const values = passingV1Inputs();
    const run = runTrialOnBoth(formV1, formV2, values);

    expect(run.v1.canProceedBySection[1]).toBe(true);
    expect(run.v1.canProceedBySection[2]).toBe(true);

    expect(run.v2.canProceedBySection[1]).toBe(false);
    expect(run.v2.canProceedBySection[2]).toBe(false);

    const blockedIds = new Set(run.v2.violations.map((v) => v.fieldId));
    expect(blockedIds.has('age')).toBe(true);
    expect(blockedIds.has('endDate')).toBe(true);
    expect(blockedIds.has('amount')).toBe(true);
    expect(blockedIds.has('invoiceChannels')).toBe(true);
    // v1 同输入下这些字段都没有违规
    const v1Blocked = new Set(run.v1.violations.map((v) => v.fieldId));
    for (const id of ['age', 'endDate', 'amount', 'invoiceChannels']) {
      expect(v1Blocked.has(id)).toBe(false);
    }
  });

  it('findConflicts 只输出单边通过的字段并回指规则差异', () => {
    const conflicts = findConflicts(formV1, formV2, passingV1Inputs());
    const ids = conflicts.map((c) => c.fieldId);
    expect(ids).toContain('age');
    expect(ids).toContain('amount');
    const age = conflicts.find((c) => c.fieldId === 'age')!;
    expect(age.v1Violations).toHaveLength(0);
    expect(age.v2Violations[0].code).toBe('numberMin');
    expect(age.diff?.changes).toContain('ruleChanged');
    expect(age.diff?.changes).toContain('labelRenamed');
  });
});

describe('稳定 id 对齐与改名', () => {
  it('age/amount 改了 label 仍按 id 对齐', () => {
    const diffs = new Map(alignFields(formV1, formV2).map((d) => [d.id, d]));
    expect(diffs.get('age')?.changes).toContain('labelRenamed');
    expect(diffs.get('amount')?.changes).toContain('labelRenamed');
    expect(diffs.get('age')?.v1Field?.label).toBe('年龄');
    expect(diffs.get('age')?.v2Field?.label).toBe('申请人年龄');
  });
});

describe('日期边界与跨字段比较', () => {
  it('日期窗口边界值本身合法，越界被拦', () => {
    const ok = evaluateForm(formV1, {
      ...passingV1Inputs(),
      startDate: '2026-01-01',
      endDate: '2026-12-31',
    });
    expect(ok.violationsByField.startDate).toBeUndefined();
    expect(ok.violationsByField.endDate).toBeUndefined();

    const bad = evaluateForm(formV1, {
      ...passingV1Inputs(),
      startDate: '2025-12-31',
      endDate: '2027-01-01',
    });
    expect(bad.violationsByField.startDate[0].code).toBe('dateWindow');
    expect(bad.violationsByField.endDate[0].code).toBe('dateWindow');
  });

  it('v2 返程必须晚于出发至少 3 天，v1 只要求晚于', () => {
    const base = { ...passingV1Inputs(), amount: 200, invoiceChannels: ['email'] };
    const v1Near = evaluateForm(formV1, { ...base, startDate: '2026-03-01', endDate: '2026-03-02' });
    expect(v1Near.violationsByField.endDate).toBeUndefined();

    const v2Near = evaluateForm(formV2, { ...base, startDate: '2026-03-01', endDate: '2026-03-02' });
    expect(v2Near.violationsByField.endDate[0].code).toBe('dateDelta');

    const v2Ok = evaluateForm(formV2, { ...base, startDate: '2026-03-01', endDate: '2026-03-04' });
    expect(v2Ok.violationsByField.endDate).toBeUndefined();
  });

  it('同一天返程：v1 after 不允许，v2 onOrAfter 允许但仍受 3 天间隔限制', () => {
    const base = { ...passingV1Inputs(), amount: 200, invoiceChannels: ['email'] };
    const sameDay = { ...base, startDate: '2026-03-01', endDate: '2026-03-01' };
    expect(evaluateForm(formV1, sameDay).violationsByField.endDate[0].code).toBe('dateCompare');
    const v2 = evaluateForm(formV2, sameDay);
    expect(v2.violationsByField.endDate.some((v) => v.code === 'dateDelta')).toBe(true);
  });
});

describe('复选组互斥与数量限制', () => {
  it('互斥项同时勾选触发 exclusive', () => {
    const result = evaluateForm(formV1, {
      ...passingV1Inputs(),
      travelType: ['none', 'flight'],
    });
    expect(result.violationsByField.travelType[0].code).toBe('exclusive');
  });

  it('v2 发票最多 2 项，v1 无上限', () => {
    const values = { ...passingV1Inputs(), age: 30, endDate: '2026-03-10', amount: 200 };
    expect(evaluateForm(formV1, values).violationsByField.invoiceChannels).toBeUndefined();
    expect(evaluateForm(formV2, values).violationsByField.invoiceChannels[0].code).toBe('maxCount');
  });
});

describe('联动显隐与隐藏值生命周期', () => {
  it('companion 的显隐条件两版不同：hotel 驱动 v1，flight 驱动 v2', () => {
    const values = passingV1Inputs();
    expect(evaluateForm(formV1, values).visible.companion).toBe(true);
    // v2 改看 flight —— 输入里有 flight，所以仍可见；去掉 flight 后 v2 隐藏而 v1 仍可见
    const noFlight = { ...values, travelType: ['train', 'hotel'] };
    expect(evaluateForm(formV1, noFlight).visible.companion).toBe(true);
    expect(evaluateForm(formV2, noFlight).visible.companion).toBe(false);
  });

  it('v1 budget 隐藏时保留旧值，v2 budget 隐藏时清空', () => {
    const withFlight = passingV1Inputs();
    const patch = { travelType: ['train'] as string[] };

    const v1 = applyHiddenValuePolicy(formV1, withFlight, patch);
    expect(v1.visible.budget).toBe(false);
    expect(v1.values.budget).toBe(5000);
    expect(v1.events[0]).toMatchObject({ fieldId: 'budget', action: 'kept', policy: 'keep' });

    const v2 = applyHiddenValuePolicy(formV2, withFlight, patch);
    expect(v2.visible.budget).toBe(false);
    expect(v2.values.budget).toBeNull();
    expect(v2.events[0]).toMatchObject({ fieldId: 'budget', action: 'cleared', policy: 'clear' });
  });

  it('重新显示后：保留版仍持旧值，清空版保持默认空值，不会被共享草稿重新注入', () => {
    const withFlight = passingV1Inputs();
    const hidePatch = { travelType: ['train'] as string[] };
    const showPatch = { travelType: ['flight', 'hotel'] as string[] };
    const hiddenV1 = applyHiddenValuePolicy(formV1, withFlight, hidePatch);
    const hiddenV2 = applyHiddenValuePolicy(formV2, withFlight, hidePatch);
    const shownV1 = applyHiddenValuePolicy(formV1, hiddenV1.values, showPatch, hiddenV1.visible);
    const shownV2 = applyHiddenValuePolicy(formV2, hiddenV2.values, showPatch, hiddenV2.visible);
    expect(shownV1.visible.budget).toBe(true);
    expect(shownV2.visible.budget).toBe(true);
    expect(shownV1.values.budget).toBe(5000);
    expect(shownV2.values.budget).toBeNull();
  });

  it('隐藏字段不产生必填拦截', () => {
    const values = { ...passingV1Inputs(), travelType: ['train'], companion: false };
    const gate = sectionGate(formV2, values, 2);
    // companion 在 v2 下隐藏，不应报 mustCheck
    expect(gate.blocking.some((b) => b.fieldId === 'companion')).toBe(false);
  });
});
