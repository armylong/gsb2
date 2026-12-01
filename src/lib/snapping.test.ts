import { describe, expect, it } from 'vitest';
import { applySnap, createSnapSession, SNAP_ENGAGE_DEG, SNAP_RELEASE_DEG } from './snapping';

describe('吸附迟滞', () => {
  it('进入吸附区时锁定界标', () => {
    const session = createSnapSession();
    const r1 = applySnap(88, true, session); // 距 90° 为 2°
    expect(r1.angle).toBe(90);
    expect(r1.landmark?.label).toContain('东');
  });

  it('锁定后在释放区内来回移动不会乱跳', () => {
    const session = createSnapSession();
    applySnap(90, true, session); // 锁住 90°
    // 来回移动，仍在 release 区内：始终保持 90°，不跳到 60° 或 135°
    for (const a of [93, 87, 94, 86, 92]) {
      const r = applySnap(a, true, session);
      expect(r.angle).toBe(90);
    }
  });

  it('离开释放区后才脱开', () => {
    const session = createSnapSession();
    applySnap(90, true, session);
    const still = applySnap(90 + SNAP_RELEASE_DEG - 1, true, session);
    expect(still.angle).toBe(90);
    const released = applySnap(90 + SNAP_RELEASE_DEG + 1, true, session);
    expect(released.angle).toBe(90 + SNAP_RELEASE_DEG + 1);
    expect(released.landmark).toBeNull();
  });

  it('关闭吸附时原样返回并清掉锁定', () => {
    const session = createSnapSession();
    applySnap(90, true, session);
    const r = applySnap(93, false, session);
    expect(r.angle).toBe(93);
    expect(session.lockedLandmark).toBeNull();
  });

  it('吸附区外不吸附', () => {
    const session = createSnapSession();
    const r = applySnap(90 + SNAP_ENGAGE_DEG + 2, true, session);
    expect(r.angle).toBe(90 + SNAP_ENGAGE_DEG + 2);
  });

  it('跨 0° 的最近界标判定', () => {
    const session = createSnapSession();
    const r = applySnap(358, true, session); // 离 0° 最近
    expect(r.angle).toBe(0);
  });
});
