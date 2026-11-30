import { describe, expect, it } from 'vitest';
import { PageRuntime } from '../core/PageRuntime';
import {
  FLAWED_CONFIG,
  PASSING_CONFIG,
  buildSeededSteps,
} from '../core/practiceConfigs';
import { alignRuns, hashSteps, runAcceptance } from '../core/runner';
import type { AcceptanceStep } from '../core/types';

const steps = buildSeededSteps();

describe('runAcceptance · 整套验收', () => {
  it('规范练习页上 19 步全部通过，无首次偏离', () => {
    const run = runAcceptance(PASSING_CONFIG.id, steps, () => new PageRuntime(PASSING_CONFIG));
    expect(run.passed).toBe(true);
    expect(run.firstDeviationIndex).toBeNull();
    expect(run.stepRecords).toHaveLength(19);
    expect(run.stepRecords.every((r) => r.matchesExpectation)).toBe(true);
  });

  it('缺陷练习页首次偏离定位在第 10 步（新建弹窗关闭焦点丢失）', () => {
    const run = runAcceptance(FLAWED_CONFIG.id, steps, () => new PageRuntime(FLAWED_CONFIG));
    expect(run.passed).toBe(false);
    expect(run.firstDeviationIndex).toBe(9);
    const first = run.stepRecords[9];
    expect(first.outcome).toBe('focus-lost');
    expect(first.after.focusControlId).toBeNull();
    expect(first.deviation).toContain('步骤「关闭新建弹窗');
    // 后续步骤仍完整留痕
    expect(run.stepRecords).toHaveLength(19);
    expect(run.stepRecords.filter((r) => !r.matchesExpectation).length).toBeGreaterThan(1);
  });

  it('每步都带动作前后快照与当时可操作区域', () => {
    const run = runAcceptance(PASSING_CONFIG.id, steps, () => new PageRuntime(PASSING_CONFIG));
    const openDialogStep = run.stepRecords[0];
    expect(openDialogStep.before.availableRegions.map((r) => r.id)).not.toContain('r-dlg-new');
    expect(openDialogStep.after.availableRegions.map((r) => r.id)).toEqual(['r-dlg-new']);
    expect(openDialogStep.before.focusControlId).toBe('btn-new');
    expect(openDialogStep.after.focusControlId).toBe('dlg-new-title');
  });

  it('动态移除步骤记录规则规定的替代位置说明', () => {
    const run = runAcceptance(PASSING_CONFIG.id, steps, () => new PageRuntime(PASSING_CONFIG));
    const removeStep = run.stepRecords[13];
    expect(removeStep.after.focusControlId).toBe('task-3-link');
    expect(removeStep.fallbackNote).toContain('已不存在');
    expect(removeStep.matchesExpectation).toBe(true);
  });

  it('隐藏跳过步骤记录被跳过的控件 id', () => {
    const run = runAcceptance(PASSING_CONFIG.id, steps, () => new PageRuntime(PASSING_CONFIG));
    const skipStep = run.stepRecords[15];
    expect(skipStep.outcome).toBe('hidden-skipped');
    expect(skipStep.skippedControlIds).toEqual(
      expect.arrayContaining(['task-2-link', 'task-2-delete', 'task-3-link', 'task-3-delete']),
    );
  });

  it('起始控件不可达时记录偏离而不中断整套运行', () => {
    const broken: AcceptanceStep[] = [
      {
        ...steps[0],
        id: 'broken-1',
        startControlId: 'dlg-new-title', // 初始无弹窗，不可达
      },
      ...steps.slice(1),
    ];
    const run = runAcceptance(PASSING_CONFIG.id, broken, () => new PageRuntime(PASSING_CONFIG));
    expect(run.firstDeviationIndex).toBe(0);
    expect(run.stepRecords[0].deviation).toContain('不可达');
    expect(run.stepRecords).toHaveLength(19);
  });
});

describe('hashSteps · 步骤版本', () => {
  it('同内容同顺序得到相同哈希，增删步骤后哈希变化', () => {
    expect(hashSteps(steps)).toBe(hashSteps(buildSeededSteps()));
    const edited = steps.slice(0, -1);
    expect(hashSteps(edited)).not.toBe(hashSteps(steps));
    const reordered = [steps[1], steps[0], ...steps.slice(2)];
    expect(hashSteps(reordered)).not.toBe(hashSteps(steps));
  });
});

describe('alignRuns · 两次结果对齐', () => {
  it('同步骤版本：标出第一处分歧，其余一致', () => {
    const good = runAcceptance(PASSING_CONFIG.id, steps, () => new PageRuntime(PASSING_CONFIG));
    const bad = runAcceptance(FLAWED_CONFIG.id, steps, () => new PageRuntime(FLAWED_CONFIG));
    const alignment = alignRuns(good, bad);
    expect(alignment.comparable).toBe(true);
    expect(alignment.firstDivergenceIndex).toBe(9);
    expect(alignment.diffs[9].same).toBe(false);
    expect(alignment.diffs[9].detail).toContain('btn-new');
    expect(alignment.diffs[9].detail).toContain('body');
    expect(alignment.diffs.slice(0, 9).every((d) => d.same)).toBe(true);
  });

  it('两次完全一致的运行没有分歧', () => {
    const a = runAcceptance(PASSING_CONFIG.id, steps, () => new PageRuntime(PASSING_CONFIG));
    const b = runAcceptance(PASSING_CONFIG.id, steps, () => new PageRuntime(PASSING_CONFIG));
    const alignment = alignRuns(a, b);
    expect(alignment.firstDivergenceIndex).toBeNull();
    expect(alignment.diffs.every((d) => d.same)).toBe(true);
  });

  it('步骤版本不同时拒绝对齐并给出原因', () => {
    const a = runAcceptance(PASSING_CONFIG.id, steps, () => new PageRuntime(PASSING_CONFIG));
    const b = runAcceptance(
      PASSING_CONFIG.id,
      steps.slice(0, 5),
      () => new PageRuntime(PASSING_CONFIG),
    );
    const alignment = alignRuns(a, b);
    expect(alignment.comparable).toBe(false);
    expect(alignment.reason).toContain('步骤版本不一致');
  });
});
