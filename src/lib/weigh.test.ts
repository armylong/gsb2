import { describe, expect, it } from 'vitest';
import {
  analyzeContinuation,
  buildSheet,
  changeStep,
  computeSheet,
  defaultPracticeState,
  makeHalfGridSample,
  makeNoSolutionSample,
  moveLogStep,
  setLogCum,
  setLogNet,
  stepNetGrams,
  undoScaleChange,
  validateConfig,
  type ClayColorDef,
  type PracticeState,
} from './weigh';

const C = (id: string, name: string, portions: number, stock = 200): ClayColorDef => ({
  id,
  name,
  hex: '#000',
  portions,
  stockGrams: stock,
});

describe('称量单基础落格', () => {
  it('默认配方 3:2:1 / 目标 30g / 1g 刻度：理论值即整数，实称 [15,10,5]', () => {
    const s = defaultPracticeState();
    const { sheet, errors } = computeSheet(s.config);
    expect(errors).toEqual([]);
    expect(sheet).not.toBeNull();
    expect(sheet!.rows.map((r) => r.grams)).toEqual([15, 10, 5]);
    expect(sheet!.sumGrams).toBe(30);
    expect(sheet!.balanced).toBe(true);
    expect(sheet!.lastGridColorId).toBeNull();
  });

  it('所有实称值都落在刻度上且合计等于对齐目标（随机配置不变量）', () => {
    let seed = 42;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const steps = [0.1, 0.2, 0.5, 1, 2, 5];
    for (let i = 0; i < 300; i += 1) {
      const colors = [
        C('a', '甲', 1 + Math.floor(rand() * 9)),
        C('b', '乙', 1 + Math.floor(rand() * 9)),
        C('c', '丙', 1 + Math.floor(rand() * 9)),
      ];
      const step = steps[Math.floor(rand() * steps.length)];
      const target = 5 + rand() * 200;
      const sheet = buildSheet(colors, step, target, { kind: 'total', grams: target });
      for (const r of sheet.rows) {
        expect(Math.abs(r.grams / step - Math.round(r.grams / step))).toBeLessThan(1e-9);
        expect(r.ticks).toBeGreaterThanOrEqual(0);
      }
      expect(sheet.sumGrams).toBeCloseTo(sheet.alignedGrams, 9);
      expect(sheet.balanced).toBe(true);
      expect(sheet.assignments.length).toBeGreaterThanOrEqual(0);
      if (sheet.assignments.length > 0) {
        expect(sheet.lastGridColorId).toBe(sheet.assignments.at(-1)!.colorId);
      }
    }
  });
});

describe('半格样例：锁定重量后正好剩半格 + 同余固定顺序', () => {
  it('样例 A：固定朱红 6.5g（1g 刻度）→ 总重 39g，朱红/柠黄同为半格，最后一格按顺序判给朱红', () => {
    const s = makeHalfGridSample();
    const errors = validateConfig(s.config);
    expect(errors).toEqual([]);
    const sheet = buildSheet(
      s.config.colors,
      s.config.stepGrams,
      39,
      s.config.anchor,
    );
    expect(sheet.targetGrams).toBeCloseTo(39, 9);
    // 理论值
    expect(sheet.rows.map((r) => r.theoryGrams)).toEqual([6.5, 19.5, 13]);
    expect(sheet.rows.map((r) => r.frac)).toEqual([0.5, 0.5, 0]);
    expect(sheet.rows[0].exactHalf).toBe(true);
    expect(sheet.rows[1].exactHalf).toBe(true);
    // 实称：朱红 7（抢到唯一补差格），柠黄 19，湖蓝 13
    expect(sheet.rows.map((r) => r.grams)).toEqual([7, 19, 13]);
    expect(sheet.sumGrams).toBe(39);
    expect(sheet.assignments).toHaveLength(1);
    expect(sheet.assignments[0].gridNo).toBe(1);
    expect(sheet.assignments[0].colorId).toBe('red');
    expect(sheet.assignments[0].tieColorIds).toEqual(['yellow']);
    expect(sheet.lastGridColorId).toBe('red');
    expect(sheet.rows[0].extraGrid).toBe(true);
    expect(sheet.rows[1].extraGrid).toBe(false);
  });

  it('同余平局多次运行结果一致（固定顺序，不依赖随机）', () => {
    for (let i = 0; i < 20; i += 1) {
      const s = makeHalfGridSample();
      const sheet = buildSheet(s.config.colors, 1, 39, s.config.anchor);
      expect(sheet.lastGridColorId).toBe('red');
      expect(sheet.rows.map((r) => r.grams)).toEqual([7, 19, 13]);
    }
  });

  it('非平局的最大余数补差：5:3:2 锁定红 7g / 2g 刻度 → [8,8,12]，最后一格归朱红', () => {
    const colors = [C('red', '朱红', 4), C('yellow', '柠黄', 5), C('blue', '湖蓝', 7)];
    // 固定红 7g：T = 7 * 16 / 4 = 28
    const sheet = buildSheet(colors, 2, 28, { kind: 'color', colorId: 'red', grams: 7 });
    expect(sheet.rows.map((r) => r.theoryGrams)).toEqual([7, 8.75, 12.25]);
    expect(sheet.rows.map((r) => r.grams)).toEqual([8, 8, 12]);
    expect(sheet.lastGridColorId).toBe('red');
    expect(sheet.sumGrams).toBe(28);
  });
});

describe('连续加料：累计读数与改错级联', () => {
  function sampleLogState(): PracticeState {
    const s = defaultPracticeState();
    return s; // log: red 15 / yellow 25 / blue 30
  }

  it('每步净重 = 相邻累计之差，按加入顺序列出', () => {
    const s = sampleLogState();
    expect(stepNetGrams(s.log, 0)).toBe(15);
    expect(stepNetGrams(s.log, 1)).toBe(10);
    expect(stepNetGrams(s.log, 2)).toBe(5);
  });

  it('改一笔累计：本笔与下一笔净重联动，后续累计不动', () => {
    let s = sampleLogState();
    // 把第 1 笔（朱红）累计从 15 改成 16
    s = setLogCum(s, s.log[0].id, 16);
    expect(s.log[0].cumGrams).toBe(16);
    expect(stepNetGrams(s.log, 0)).toBe(16); // 本笔
    expect(stepNetGrams(s.log, 1)).toBe(9); // 下一笔 25-16
    expect(stepNetGrams(s.log, 2)).toBe(5); // 再下一笔不受影响
    expect(s.log[2].cumGrams).toBe(30);
  });

  it('修正某笔净重：该笔之后所有累计按差值平移，后续各笔净重不变', () => {
    let s = sampleLogState();
    // 第 1 笔净重 15 -> 18（+3），模拟发现朱红实际多加
    s = setLogNet(s, s.log[0].id, 18);
    expect(s.log.map((l) => l.cumGrams)).toEqual([18, 28, 33]);
    expect(stepNetGrams(s.log, 0)).toBe(18);
    expect(stepNetGrams(s.log, 1)).toBe(10); // 28-18，净重保持
    expect(stepNetGrams(s.log, 2)).toBe(5); // 33-28，净重保持
  });

  it('修正中间一笔净重：只平移该笔及之后累计', () => {
    let s = sampleLogState();
    // 第 2 笔（柠黄）净重 10 -> 12（+2）
    s = setLogNet(s, s.log[1].id, 12);
    expect(s.log.map((l) => l.cumGrams)).toEqual([15, 27, 32]);
    expect(stepNetGrams(s.log, 0)).toBe(15);
    expect(stepNetGrams(s.log, 1)).toBe(12);
    expect(stepNetGrams(s.log, 2)).toBe(5);
  });

  it('累计输入会吸附到当前刻度（0.5g 刻度下输入 10.3 -> 10.5？半入 20.6 格 -> 21 格 = 10.5）', () => {
    let s = sampleLogState();
    s = { ...s, config: { ...s.config, stepGrams: 0.5 } };
    s = setLogCum(s, s.log[0].id, 10.3);
    expect(s.log[0].cumGrams).toBeCloseTo(10.5, 9);
  });

  it('移动行后净重按新顺序重算', () => {
    let s = sampleLogState();
    s = moveLogStep(s, s.log[0].id, 1); // 朱红与柠黄交换
    expect(s.log.map((l) => l.colorId)).toEqual(['yellow', 'red', 'blue']);
    expect(stepNetGrams(s.log, 0)).toBe(25); // 首笔累计 25
    expect(stepNetGrams(s.log, 1)).toBe(-10); // 15 - 25（交换后累计未重排，出现负净重，交给 UI 告警）
  });
});

describe('超加放大诊断与无解样例', () => {
  it('样例 B：检测到朱红超加，最低目标 36g，瓶颈为朱红，柠黄库存不足定位为短缺项', () => {
    const s = makeNoSolutionSample();
    const a = analyzeContinuation(s);
    expect(a.triggered).toBe(true);
    expect(a.overAdded.map((o) => o.colorId)).toContain('red');
    expect(a.overAdded.find((o) => o.colorId === 'red')!.addedGrams).toBe(18);
    expect(a.bindingColorId).toBe('red');
    expect(a.minTargetGrams).toBe(36);
    expect(a.sheet).not.toBeNull();
    expect(a.sheet!.rows.map((r) => r.grams)).toEqual([18, 12, 6]);
    expect(a.feasible).toBe(false);
    expect(a.shortages.map((r) => r.colorId)).toEqual(['yellow']);
    const yellow = a.rows.find((r) => r.colorId === 'yellow')!;
    expect(yellow.usedGrams).toBe(10);
    expect(yellow.stockGrams).toBe(10);
    expect(yellow.remainingGrams).toBe(0);
    expect(yellow.finalGrams).toBe(12);
    expect(yellow.needAddGrams).toBe(2);
    expect(yellow.gapGrams).toBe(2);
    expect(yellow.finishGapGrams).toBe(2);
  });

  it('把样例 B 的柠黄库存放宽到 12g 后诊断变为可行，并给出补加量', () => {
    const s = makeNoSolutionSample();
    const config = {
      ...s.config,
      colors: s.config.colors.map((c) => (c.id === 'yellow' ? { ...c, stockGrams: 12 } : c)),
    };
    const a = analyzeContinuation({ ...s, config });
    expect(a.feasible).toBe(true);
    const yellow = a.rows.find((r) => r.colorId === 'yellow')!;
    expect(yellow.remainingGrams).toBe(2);
    expect(yellow.needAddGrams).toBe(2);
    expect(yellow.finishGapGrams).toBe(0);
  });

  it('正常日志（与计划一致）不触发超加诊断', () => {
    const a = analyzeContinuation(defaultPracticeState());
    expect(a.triggered).toBe(false);
    expect(a.feasible).toBe(true);
  });
});

describe('刻度变更对比与撤回', () => {
  it('改刻度会固化前后两份存档单，撤回恢复原刻度且记录保留', () => {
    const s0 = defaultPracticeState(); // step 1, T=30, [15,10,5]
    const s1 = changeStep(s0, 2);
    expect(s1.config.stepGrams).toBe(2);
    expect(s1.scaleChange).not.toBeNull();
    expect(s1.scaleChange!.fromStep).toBe(1);
    expect(s1.scaleChange!.toStep).toBe(2);
    expect(s1.archive).toHaveLength(2);
    const before = s1.archive.find((a) => a.id === s1.scaleChange!.beforeSnapshotId)!;
    const after = s1.archive.find((a) => a.id === s1.scaleChange!.afterSnapshotId)!;
    expect(before.sheet.stepGrams).toBe(1);
    expect(before.sheet.rows.map((r) => r.grams)).toEqual([15, 10, 5]);
    expect(after.sheet.stepGrams).toBe(2);
    // 30g / 2g：理论 [15,10,5] 都是 2g 的非整数格：t=[7.5,5,2.5]
    // floor [7,5,2] 合计 14，N=15，剩 1 格；余数 .5(红) vs .5(蓝)，顺序红在前 -> 红 +2
    expect(after.sheet.rows.map((r) => r.grams)).toEqual([16, 10, 4]);
    expect(after.sheet.lastGridColorId).toBe('red');

    const s2 = undoScaleChange(s1);
    expect(s2.config.stepGrams).toBe(1);
    expect(s2.scaleChange!.undone).toBe(true);
    expect(s2.archive).toHaveLength(2); // 原有实称记录保留
    // 再次撤回为空操作
    expect(undoScaleChange(s2)).toBe(s2);
  });

  it('非法/相同刻度不产生变更记录', () => {
    const s0 = defaultPracticeState();
    expect(changeStep(s0, 0)).toBe(s0);
    expect(changeStep(s0, 1)).toBe(s0);
    expect(changeStep(s0, -2)).toBe(s0);
  });
});
