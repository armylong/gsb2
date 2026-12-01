import { describe, expect, it } from 'vitest';
import { Virtualizer } from './virtualizer';

describe('Virtualizer', () => {
  it('未测量时用估算高度, total 与 offset 一致', () => {
    const v = new Virtualizer(10, 40, 2);
    expect(v.total).toBe(400);
    expect(v.offsetOf(0)).toBe(0);
    expect(v.offsetOf(3)).toBe(120);
  });

  it('测量后更新 total 与 offset', () => {
    const v = new Virtualizer(4, 40, 1);
    v.setHeight(0, 60);
    v.setHeight(2, 100);
    expect(v.offsetOf(0)).toBe(0);
    expect(v.offsetOf(1)).toBe(60);
    expect(v.offsetOf(2)).toBe(100); // 60 + 估算40
    expect(v.offsetOf(3)).toBe(200); // + 100
    expect(v.total).toBe(240);
  });

  it('相同高度回写不重建(幂等)', () => {
    const v = new Virtualizer(3, 40, 1);
    v.setHeight(1, 50);
    const total1 = v.total;
    v.setHeight(1, 50);
    expect(v.total).toBe(total1);
  });

  it('二分 indexAt 在跳滚时定位正确行', () => {
    const v = new Virtualizer(100, 30, 0);
    // 全部实测成不同高度
    for (let i = 0; i < 100; i++) v.setHeight(i, 20 + (i % 5) * 10);
    const target = v.offsetOf(73);
    expect(v.indexAt(target)).toBe(73);
    expect(v.indexAt(target + 1)).toBe(73);
    expect(v.indexAt(0)).toBe(0);
    expect(v.indexAt(v.total)).toBe(99);
  });

  it('range 带 overscan 并夹在边界内', () => {
    const v = new Virtualizer(50, 40, 3);
    const r = v.range(400, 200);
    expect(r.start).toBeGreaterThanOrEqual(0);
    expect(r.end).toBeLessThanOrEqual(50);
    expect(r.end).toBeGreaterThan(r.start);
    const top = v.range(0, 200);
    expect(top.start).toBe(0);
  });

  it('行数变化后保留旧测量并扩展', () => {
    const v = new Virtualizer(5, 40, 1);
    v.setHeight(0, 80);
    v.ensure(8);
    expect(v.getHeight(0)).toBe(80);
    expect(v.getHeight(7)).toBe(40);
    v.ensure(3);
    expect(v.getHeight(0)).toBe(80);
  });
});
