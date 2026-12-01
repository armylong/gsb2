import { describe, expect, it } from 'vitest';
import {
  arcEnd,
  arcsEqualSet,
  clockwiseDelta,
  intersectArcs,
  makeArc,
  norm,
  subtractOcclusions,
  unionArcs,
  withMovedEnd,
  withMovedStart,
} from './geometry';

describe('norm / delta', () => {
  it('规整到 [0,360)', () => {
    expect(norm(0)).toBe(0);
    expect(norm(360)).toBeCloseTo(0);
    expect(norm(-30)).toBeCloseTo(330);
    expect(norm(750)).toBeCloseTo(30);
  });

  it('顺时针有向差', () => {
    expect(clockwiseDelta(350, 10)).toBeCloseTo(20);
    expect(clockwiseDelta(10, 350)).toBeCloseTo(340);
  });

  it('弧终点可跨 0°', () => {
    expect(arcEnd({ start: 330, span: 60 })).toBeCloseTo(30);
  });
});

describe('withMovedStart / withMovedEnd', () => {
  it('移动起点时终点保持不动（跨过 0°）', () => {
    const arc = { start: 300, span: 90 }; // 300° -> 30°
    const moved = withMovedStart(arc, 340);
    expect(moved.start).toBeCloseTo(340);
    expect(arcEnd(moved)).toBeCloseTo(30);
    expect(moved.span).toBeCloseTo(50);
  });

  it('移动终点时起点保持不动', () => {
    const arc = { start: 20, span: 100 };
    const moved = withMovedEnd(arc, 350);
    expect(moved.start).toBeCloseTo(20);
    expect(arcEnd(moved)).toBeCloseTo(350);
    expect(moved.span).toBeCloseTo(330);
  });

  it('极小与接近整圈的跨度都被夹住但不塌成 0', () => {
    const tiny = withMovedEnd({ start: 10, span: 10 }, 10.2);
    expect(tiny.span).toBeGreaterThan(0);
    // 起点向后拖，跨度增大但被限制在 360° 以内
    const huge = withMovedStart({ start: 0, span: 350 }, 359.5);
    expect(huge.span).toBeLessThan(360);
    expect(huge.span).toBeGreaterThan(350);
  });
});

describe('subtractOcclusions', () => {
  it('普通遮挡把窗口切成两段', () => {
    const out = subtractOcclusions([{ start: 0, span: 100 }], [{ start: 40, span: 20 }]);
    expect(arcsEqualSet(out, [
      { start: 0, span: 40 },
      { start: 60, span: 40 },
    ])).toBe(true);
  });

  it('跨 0° 的遮挡正确切掉窗口两端', () => {
    const out = subtractOcclusions([{ start: 300, span: 90 }], [{ start: 330, span: 60 }]);
    // 窗口 300->30，遮挡 330->30，剩 300->330
    expect(out).toHaveLength(1);
    expect(out[0].start).toBeCloseTo(300);
    expect(out[0].span).toBeCloseTo(30);
  });

  it('窗口本身跨 0° 且遮挡在中间时，剩余两段在 0° 处不合并', () => {
    const out = subtractOcclusions([{ start: 340, span: 40 }], [{ start: 355, span: 10 }]);
    expect(arcsEqualSet(out, [
      { start: 340, span: 15 },
      { start: 5, span: 15 },
    ])).toBe(true);
  });

  it('刚好碰边：剩余区间总跨度不变、不产生零长段', () => {
    const out = subtractOcclusions([{ start: 40, span: 120 }], [
      { start: 0, span: 40 },
      { start: 160, span: 50 },
    ]);
    const total = out.reduce((s, a) => s + a.span, 0);
    expect(total).toBeCloseTo(120);
    expect(out.every((a) => a.span > 0.1)).toBe(true);
  });

  it('整圈遮挡时没有可见段', () => {
    const out = subtractOcclusions([{ start: 315, span: 120 }], [{ start: 0, span: 360 }]);
    expect(out).toHaveLength(0);
  });

  it('多窗口各自扣除遮挡', () => {
    const out = subtractOcclusions(
      [
        { start: 300, span: 90 },
        { start: 20, span: 100 },
      ],
      [{ start: 330, span: 60 }],
    );
    const total = out.reduce((s, a) => s + a.span, 0);
    // 窗口1 剩 300→330 = 30；窗口2 的 20→30 被遮，剩 30→120 = 90
    expect(total).toBeCloseTo(120);
  });
});

describe('union / intersect', () => {
  it('相接于 0° 的两段合并为一段跨 0° 弧', () => {
    const out = unionArcs([
      { start: 350, span: 10 },
      { start: 0, span: 20 },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].start).toBeCloseTo(350);
    expect(out[0].span).toBeCloseTo(30);
  });

  it('交集处理跨 0° 的共同可见段', () => {
    const out = intersectArcs(
      [{ start: 340, span: 40 }], // 340 -> 20
      [{ start: 350, span: 20 }], // 350 -> 10
    );
    expect(out).toHaveLength(1);
    expect(out[0].start).toBeCloseTo(350);
    expect(out[0].span).toBeCloseTo(20);
  });

  it('无交集返回空数组', () => {
    expect(intersectArcs([{ start: 0, span: 10 }], [{ start: 90, span: 10 }])).toEqual([]);
  });
});

describe('makeArc 容错', () => {
  it('NaN 跨度回退到最小跨度', () => {
    expect(makeArc(0, Number.NaN).span).toBeGreaterThan(0);
  });
});
