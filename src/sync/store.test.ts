import { beforeEach, describe, expect, it } from 'vitest';
import type { PublishInput } from './store';
import {
  LEASE_TTL_MS,
  claimLease,
  ensureShow,
  heartbeatDisplay,
  leaseHealth,
  listConfigs,
  publishScene,
  readConfig,
  readLease,
  readPresences,
  readScreen,
  registerDisplay,
  releaseLease,
  resetShow,
  setDisplayDelay,
  acknowledgeDisplay,
  readDisplayDelay,
} from './store';

const SHOW = '101';

function input(stepIndex: number, overrides: Partial<PublishInput> = {}): PublishInput {
  return {
    programTitle: '测试演示',
    programBadge: '测试',
    stepId: `step-${stepIndex}`,
    stepIndex,
    stepCount: 4,
    kicker: '观察',
    title: `第 ${stepIndex + 1} 步`,
    body: '正文',
    illustration: 'ice',
    accent: '#277da1',
    showLegend: true,
    showAnswer: false,
    legend: `图例 ${stepIndex}`,
    answer: '答案',
    ...overrides,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  ensureShow(SHOW, 'water-cycle');
});

describe('lease ownership', () => {
  it('grants the first control window and rejects a second one', () => {
    const first = claimLease(SHOW, 'owner-a');
    expect(first.ok).toBe(true);
    expect(first.lease.epoch).toBe(1);
    expect(first.lease.ownerLabel).toBe('控制端 A');

    const second = claimLease(SHOW, 'owner-b');
    expect(second.ok).toBe(false);
    expect(second.lease.ownerId).toBe('owner-a');
  });

  it('lets another window take over after the original releases', () => {
    const first = claimLease(SHOW, 'owner-a');
    expect(first.ok).toBe(true);
    expect(releaseLease(SHOW, 'owner-a')).toBe(true);

    const second = claimLease(SHOW, 'owner-b');
    expect(second.ok).toBe(true);
    expect(second.lease.epoch).toBe(2);
    expect(second.lease.takeover.reason).toBe('released');
    expect(second.lease.takeover.previousOwnerLabel).toBe('控制端 A');
  });

  it('lets another window take over after the original lease expires', () => {
    const t0 = 1000;
    const first = claimLease(SHOW, 'owner-a', t0);
    expect(first.ok).toBe(true);

    const before = claimLease(SHOW, 'owner-b', t0 + LEASE_TTL_MS - 1);
    expect(before.ok).toBe(false);

    const after = claimLease(SHOW, 'owner-b', t0 + LEASE_TTL_MS + 1);
    expect(after.ok).toBe(true);
    expect(after.lease.epoch).toBe(2);
    expect(after.lease.takeover.reason).toBe('stale-lease');
    expect(after.lease.takeover.basis).toContain('心跳');
  });

  it('records the on-air revision at takeover time', () => {
    claimLease(SHOW, 'owner-a');
    publishScene(SHOW, 'owner-a', input(1));
    releaseLease(SHOW, 'owner-a');
    const next = claimLease(SHOW, 'owner-b');
    expect(next.ok).toBe(true);
    expect(next.lease.takeover.screenRevision).toBe(1);
    expect(next.lease.takeover.screenStepIndex).toBe(1);
  });
});

describe('publishing', () => {
  it('rejects publishing from a window that does not own the lease', () => {
    claimLease(SHOW, 'owner-a');
    const result = publishScene(SHOW, 'owner-b', input(0));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('not-owner');
    expect(readScreen(SHOW)).toBeNull();
  });

  it('only changes the screen on publish, incrementing revision', () => {
    claimLease(SHOW, 'owner-a');
    publishScene(SHOW, 'owner-a', input(0));
    publishScene(SHOW, 'owner-a', input(1));
    publishScene(SHOW, 'owner-a', input(0));
    const screen = readScreen(SHOW);
    expect(screen?.revision).toBe(3);
    expect(screen?.stepIndex).toBe(0);
    expect(screen?.direction).toBe('backward');
  });

  it('rejects publish when the lease has expired', () => {
    const t0 = 5000;
    claimLease(SHOW, 'owner-a', t0);
    const result = publishScene(SHOW, 'owner-a', input(0), t0 + LEASE_TTL_MS + 1);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('expired');
  });

  it('keeps a fresh screen when the controller disappears', () => {
    claimLease(SHOW, 'owner-a');
    publishScene(SHOW, 'owner-a', input(2));
    releaseLease(SHOW, 'owner-a');
    expect(readScreen(SHOW)?.stepIndex).toBe(2);
  });
});

describe('show isolation', () => {
  it('resetting one show leaves the other show untouched', () => {
    ensureShow('202', 'color-mix');
    claimLease(SHOW, 'owner-a');
    publishScene(SHOW, 'owner-a', input(1));
    claimLease('202', 'owner-c');
    publishScene('202', 'owner-c', input(2));

    resetShow(SHOW, 'water-cycle');

    expect(readScreen(SHOW)).toBeNull();
    expect(readScreen('202')?.stepIndex).toBe(2);
    expect(readConfig('202')).not.toBeNull();
    expect(listConfigs().map((config) => config.showId).sort()).toEqual(['101', '202']);
  });

  it('keeps display presence per show', () => {
    registerDisplay(SHOW, 'water-cycle', { displayId: 'd1', label: null });
    registerDisplay('202', 'color-mix', { displayId: 'd2', label: null });
    expect(readPresences(SHOW).map((p) => p.displayId)).toEqual(['d1']);
    expect(readPresences('202').map((p) => p.displayId)).toEqual(['d2']);
  });
});

describe('displays', () => {
  it('assigns distinct labels A and B to two display windows', () => {
    const a = registerDisplay(SHOW, 'water-cycle', { displayId: 'd1', label: null });
    const b = registerDisplay(SHOW, 'water-cycle', { displayId: 'd2', label: null });
    expect(a.label).toBe('展示屏 A');
    expect(b.label).toBe('展示屏 B');
  });

  it('reclaims a label from an offline duplicate', () => {
    registerDisplay(SHOW, 'water-cycle', { displayId: 'd1', label: null }, 1000);
    const second = registerDisplay(SHOW, 'water-cycle', { displayId: 'd2', label: null }, 1000 + 60_000);
    expect(second.label).toBe('展示屏 A');
    const ids = readPresences(SHOW).map((p) => p.displayId);
    expect(ids).not.toContain('d1');
  });

  it('tracks each display ack separately', () => {
    registerDisplay(SHOW, 'water-cycle', { displayId: 'd1', label: null });
    registerDisplay(SHOW, 'water-cycle', { displayId: 'd2', label: null });
    acknowledgeDisplay(SHOW, 'd1', {
      revision: 3,
      stepIndex: 2,
      stepId: 'step-2',
      stepTitle: '第 3 步',
      publishedAt: 1000,
      appliedAt: 1100,
    });
    const presence = readPresences(SHOW).find((p) => p.displayId === 'd1');
    expect(presence?.ack?.revision).toBe(3);
    expect(presence?.ack?.stepIndex).toBe(2);
    expect(presence?.lagMs).toBe(100);
    expect(readPresences(SHOW).find((p) => p.displayId === 'd2')?.ack).toBeNull();
  });

  it('stores the simulated delay per display', () => {
    registerDisplay(SHOW, 'water-cycle', { displayId: 'd1', label: null });
    setDisplayDelay(SHOW, 'd1', 2400);
    expect(readDisplayDelay(SHOW, 'd1')).toBe(2400);
    expect(readPresences(SHOW)[0].simulatedDelayMs).toBe(2400);
  });
});

describe('lease health', () => {
  it('classifies none, active, stale and released', () => {
    expect(leaseHealth(null, 0)).toBe('none');
    claimLease(SHOW, 'owner-a', 1000);
    expect(leaseHealth(readLease(SHOW), 2000)).toBe('active');
    expect(leaseHealth(readLease(SHOW), 1000 + LEASE_TTL_MS + 1)).toBe('stale');
    releaseLease(SHOW, 'owner-a', 3000);
    expect(leaseHealth(readLease(SHOW), 3000)).toBe('released');
  });
});

describe('listConfigs', () => {
  it('lists configured shows with metadata', () => {
    ensureShow('303', 'color-mix');
    const configs = listConfigs();
    expect(configs.some((config) => config.showId === SHOW && config.programId === 'water-cycle')).toBe(true);
    expect(configs.some((config) => config.showId === '303' && config.programId === 'color-mix')).toBe(true);
  });
});

describe('display heartbeat keeps presence', () => {
  it('updates heartbeat without changing label', () => {
    const first = registerDisplay(SHOW, 'water-cycle', { displayId: 'd1', label: null }, 1000);
    const second = heartbeatDisplay(SHOW, { displayId: 'd1', label: null }, 5000);
    expect(second.label).toBe(first.label);
    expect(second.expiresAt).toBeGreaterThan(first.expiresAt);
  });
});
