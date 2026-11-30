import { describe, expect, it } from 'vitest';
import { computeOverflow } from '../hooks/useOverflow';

describe('computeOverflow 牌面预算判定', () => {
  it('全部在预算内时不标记', () => {
    const r = computeOverflow(
      300,
      260,
      {
        'zh:p1': { top: 20, bottom: 120 },
        'zh:p2': { top: 130, bottom: 260 },
      },
      300,
    );
    expect(r.panelOverflowed).toBe(false);
    expect(r.overflowBy).toBe(0);
    expect(r.paragraphs).toEqual({ 'zh:p1': false, 'zh:p2': false });
  });

  it('内容超出面板高度时整体与相关段落同时标记', () => {
    const r = computeOverflow(
      300,
      420,
      {
        'zh:p1': { top: 20, bottom: 200 },
        'zh:p2': { top: 210, bottom: 360 },
        'zh:p3': { top: 370, bottom: 420 },
      },
      300,
    );
    expect(r.panelOverflowed).toBe(true);
    expect(r.overflowBy).toBe(120);
    expect(r.paragraphs['zh:p1']).toBe(false);
    expect(r.paragraphs['zh:p2']).toBe(true);
    expect(r.paragraphs['zh:p3']).toBe(true);
  });
});
