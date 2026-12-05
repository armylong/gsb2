import { describe, expect, it } from 'vitest';
import {
  commitInput,
  formatValue,
  getDecimals,
  getTickCount,
  indexToValue,
  moveThumb,
  moveTrack,
  normalizeInitial,
  nudgeThumb,
  parseInput,
  pointerToIndex,
  remapRange,
  validateScale,
  valueToIndex,
  type RangeScale,
} from './logic';

const integerScale: RangeScale = { min: -20, max: 20, step: 1 };
const decimalScale: RangeScale = { min: 0, max: 1, step: 0.1 };

describe('刻度换算', () => {
  it('负数量程的索引与数值互转', () => {
    expect(valueToIndex(-20, integerScale)).toBe(0);
    expect(valueToIndex(0, integerScale)).toBe(20);
    expect(valueToIndex(20, integerScale)).toBe(40);
    expect(indexToValue(0, integerScale)).toBe(-20);
    expect(indexToValue(40, integerScale)).toBe(20);
  });

  it('小数步长反复换算不累积浮点误差', () => {
    // 模拟从一端拖到另一端再拖回来的 1000 次往返
    let index = 0;
    const tickCount = getTickCount(decimalScale);
    expect(tickCount).toBe(10);
    for (let round = 0; round < 100; round++) {
      while (index < tickCount) index += 1;
      while (index > 0) index -= 1;
    }
    expect(index).toBe(0);
    expect(indexToValue(3, decimalScale)).toBe(0.3);
    expect(indexToValue(7, decimalScale)).toBe(0.7);
    // 关键回归：不能出现 0.30000000000000004
    expect(formatValue(indexToValue(3, decimalScale), decimalScale)).toBe('0.3');
    expect(indexToValue(10, decimalScale)).toBe(1);
  });

  it('量化到最近刻度', () => {
    expect(valueToIndex(0.34, decimalScale)).toBe(3);
    expect(valueToIndex(0.35, decimalScale)).toBe(4);
    expect(valueToIndex(-5.4, integerScale)).toBe(15);
  });

  it('getDecimals 处理科学计数法', () => {
    expect(getDecimals(0.1)).toBe(1);
    expect(getDecimals(0.0001)).toBe(4);
    expect(getDecimals(5)).toBe(0);
    expect(getDecimals(1e-7)).toBe(7);
  });

  it('非法量程抛出明确错误', () => {
    expect(() => validateScale({ min: 0, max: 1, step: 0 })).toThrow(/正数/);
    expect(() => validateScale({ min: 1, max: 1, step: 1 })).toThrow(/max 必须大于/);
    expect(() => validateScale({ min: 0, max: 1, step: 0.3 })).toThrow(/整数倍/);
    expect(() => validateScale(decimalScale)).not.toThrow();
    expect(() => validateScale(integerScale)).not.toThrow();
  });
});

describe('moveThumb 单手柄约束', () => {
  it('受 minGap 约束且不会交叉', () => {
    const current = { low: 10, high: 30 };
    // minGap = 5：低手柄最高只能到 25
    expect(moveThumb(current, 'low', 28, 40, 5)).toEqual({ low: 25, high: 30 });
    // 高手柄最低只能到 15
    expect(moveThumb(current, 'high', 12, 40, 5)).toEqual({ low: 10, high: 15 });
    // 夹紧到量程
    expect(moveThumb(current, 'low', -99, 40, 5)).toEqual({ low: 0, high: 30 });
    expect(moveThumb(current, 'high', 99, 40, 5)).toEqual({ low: 10, high: 40 });
  });

  it('minGap=0 允许两个手柄重合在同一刻度', () => {
    const current = { low: 10, high: 10 };
    // 重合后拖低手柄，不能反过来接管高手柄
    expect(moveThumb(current, 'low', 5, 40, 0)).toEqual({ low: 5, high: 10 });
    expect(moveThumb(current, 'high', 20, 40, 0)).toEqual({ low: 10, high: 20 });
    // 可以重新挤到一起
    expect(moveThumb({ low: 5, high: 10 }, 'low', 10, 40, 0)).toEqual({
      low: 10,
      high: 10,
    });
    expect(moveThumb({ low: 5, high: 10 }, 'high', 5, 40, 0)).toEqual({
      low: 5,
      high: 5,
    });
  });

  it('minGap 超过量程时被压到量程内', () => {
    const current = { low: 0, high: 10 };
    expect(moveThumb(current, 'low', 9, 10, 99)).toEqual({ low: 0, high: 10 });
  });
});

describe('moveTrack 整段平移', () => {
  it('保持间隔整体移动', () => {
    expect(moveTrack({ low: 5, high: 8 }, 3, 40)).toEqual({ low: 8, high: 11 });
    expect(moveTrack({ low: 5, high: 8 }, -3, 40)).toEqual({ low: 2, high: 5 });
  });

  it('撞到边缘停住且间隔不被压缩', () => {
    expect(moveTrack({ low: 35, high: 38 }, 100, 40)).toEqual({ low: 37, high: 40 });
    expect(moveTrack({ low: 2, high: 5 }, -100, 40)).toEqual({ low: 0, high: 3 });
  });

  it('delta 为 0 时返回原对象', () => {
    const current = { low: 5, high: 8 };
    expect(moveTrack(current, 0, 40)).toBe(current);
  });
});

describe('nudgeThumb 键盘调整', () => {
  it('方向键与 PageUp/PageDown', () => {
    const current = { low: 10, high: 30 };
    expect(nudgeThumb(current, 'low', 'ArrowLeft', 40, 5)).toEqual({
      low: 9,
      high: 30,
    });
    expect(nudgeThumb(current, 'high', 'ArrowUp', 40, 5)).toEqual({
      low: 10,
      high: 31,
    });
    expect(nudgeThumb(current, 'low', 'PageDown', 40, 5, 10)).toEqual({
      low: 0,
      high: 30,
    });
    expect(nudgeThumb(current, 'high', 'Home', 40, 5)).toBeNull();
  });

  it('键盘调整同样受 minGap 约束', () => {
    const current = { low: 25, high: 30 };
    expect(nudgeThumb(current, 'low', 'ArrowRight', 40, 5)).toEqual({
      low: 25,
      high: 30,
    });
  });
});

describe('parseInput 数字框字面态', () => {
  it.each([
    ['', '空串'],
    ['-', '只有负号'],
    ['.', '只有小数点'],
    ['-.', '负号加小数点'],
    ['1.', '小数点后还没写'],
    ['  ', '空白'],
    ['abc', '非数字'],
    ['1.2.3', '多个小数点'],
  ])('%s 保留字面内容（%s）', (text) => {
    expect(parseInput(text).ok).toBe(false);
  });

  it('完整数字才解析成功', () => {
    expect(parseInput('12')).toEqual({ ok: true, value: 12 });
    expect(parseInput('-3.5')).toEqual({ ok: true, value: -3.5 });
    expect(parseInput('.5')).toEqual({ ok: true, value: 0.5 });
    expect(parseInput('  7 ')).toEqual({ ok: true, value: 7 });
  });

  it('commitInput 量化并走同一套约束', () => {
    // 0.34 -> 索引 3
    expect(commitInput({ low: 1, high: 8 }, 'low', 0.34, decimalScale, 0)).toEqual({
      low: 3,
      high: 8,
    });
    // minGap=5：低手柄想靠近高手柄时被挡在 high-gap
    expect(commitInput({ low: 0, high: 8 }, 'low', 0.9, decimalScale, 5)).toEqual({
      low: 3,
      high: 8,
    });
    // minGap=0：允许重合到同一刻度
    expect(commitInput({ low: 0, high: 5 }, 'low', 0.9, decimalScale, 0)).toEqual({
      low: 5,
      high: 5,
    });
    // 超出量程被夹紧
    expect(commitInput({ low: 2, high: 4 }, 'high', 99, decimalScale, 0)).toEqual({
      low: 2,
      high: 10,
    });
  });
});

describe('remapRange 量程/步长变更', () => {
  it('步长变细后就近量化并说明调整', () => {
    const result = remapRange(
      { low: 0.25, high: 0.75 },
      { min: 0, max: 1, step: 0.2 },
      0,
    );
    expect(result.ticks).toEqual({ low: 1, high: 4 });
    expect(result.changed).toBe(true);
    expect(result.adjustment).toContain('0.25');
    expect(result.adjustment).toContain('0.2');
  });

  it('新刻度上间隔不足时撑开并保住 minGap', () => {
    const result = remapRange(
      { low: 4, high: 5 },
      { min: 0, max: 10, step: 1 },
      3,
    );
    expect(result.ticks).toEqual({ low: 4, high: 7 });
    expect(result.ticks.high - result.ticks.low).toBe(3);
    expect(result.adjustment).toContain('高端 5 → 7');
  });

  it('旧值超出新量程被夹回边缘', () => {
    const result = remapRange(
      { low: -50, high: 150 },
      { min: 0, max: 10, step: 1 },
      2,
    );
    expect(result.ticks).toEqual({ low: 0, high: 10 });
    expect(result.adjustment).toContain('低端 -50 → 0');
    expect(result.adjustment).toContain('高端 150 → 10');
  });

  it('本来就合法时明确告知未变', () => {
    const result = remapRange(
      { low: 0.2, high: 0.8 },
      { min: 0, max: 1, step: 0.2 },
      0,
    );
    expect(result.ticks).toEqual({ low: 1, high: 4 });
    expect(result.changed).toBe(false);
    expect(result.adjustment).toContain('范围未变');
  });
});

describe('pointerToIndex 方向', () => {
  const rect = { left: 0, width: 100 } as DOMRect;
  it('LTR 左小右大', () => {
    expect(pointerToIndex(0, rect, 10, false)).toBe(0);
    expect(pointerToIndex(50, rect, 10, false)).toBe(5);
    expect(pointerToIndex(100, rect, 10, false)).toBe(10);
  });
  it('RTL 右小左大，与 LTR 镜像', () => {
    expect(pointerToIndex(0, rect, 10, true)).toBe(10);
    expect(pointerToIndex(50, rect, 10, true)).toBe(5);
    expect(pointerToIndex(100, rect, 10, true)).toBe(0);
  });
});

describe('normalizeInitial 初始化', () => {
  it('夹到合法区间并满足 minGap', () => {
    // -99 / 99 都落在量程外，先各自夹到 0 / 40，间隔天然满足
    expect(normalizeInitial({ low: -99, high: 99 }, integerScale, 4)).toEqual({
      low: 0,
      high: 40,
    });
    // 顺序颠倒会交换
    expect(normalizeInitial({ low: 10, high: 5 }, integerScale, 0)).toEqual({
      low: 25,
      high: 30,
    });
    // 间隔不足 minGap 时撑开（值 0/1 对应索引 20/21）
    expect(normalizeInitial({ low: 0, high: 1 }, integerScale, 4)).toEqual({
      low: 20,
      high: 24,
    });
  });
});
