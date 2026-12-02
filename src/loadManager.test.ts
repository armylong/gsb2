import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockNetwork } from './mock/network';
import { LoadManager } from './loadManager';
import { buildCatalog, GROUPS } from './data';
import type { BatchId } from './data';
import type { Quality } from './types';

const ALL_IDS = GROUPS.flatMap((g) => g.cards.map((c) => c.id));
const FAIL_ID = ALL_IDS.find((id) => id === 'A-05')!; // fail-recover
const SLOW_ID = ALL_IDS.find((id) => id === 'A-08')!; // very-slow
const RENAMED_ID = ALL_IDS.find((id) => id === 'A-10')!; // renamed

function makeHarness(concurrency = 2) {
  const network = new MockNetwork({
    scenarioId: 'deterministic',
    batchId: 'b1',
    catalog: buildCatalog('b1'),
  });
  const manager = new LoadManager(network);
  manager.setConcurrency(concurrency);
  return { network, manager };
}

function acquire(
  manager: LoadManager,
  cardId: string,
  quality: Quality,
  holder: string,
  context: 'grid' | 'detail' | 'prefetch' = 'grid',
) {
  return manager.acquire({
    cardId,
    batchId: 'b1',
    quality,
    context,
    reason: 'test',
    holder,
  });
}

describe('LoadManager 调度', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('并发上限之外的请求排队，完成一个补一个', async () => {
    const { manager } = makeHarness(2);
    manager.registerHolder('h1', [`${ALL_IDS[0]}:low`, `${ALL_IDS[1]}:low`, `${ALL_IDS[2]}:low`, `${ALL_IDS[3]}:low`]);
    for (let i = 0; i < 4; i++) acquire(manager, ALL_IDS[i], 'low', 'h1');

    let stats = manager.getStats();
    expect(stats.inflight).toBe(2);
    expect(stats.queued).toBe(2);
    expect(manager.getSlot(ALL_IDS[2], 'low').phase).toBe('queued');
    expect(manager.getSlot(ALL_IDS[2], 'low').queueAhead).toBe(0); // 排序后它是队首

    await vi.advanceTimersByTimeAsync(3000);
    stats = manager.getStats();
    expect(stats.completed).toBe(4);
    expect(stats.inflight).toBe(0);
    expect(stats.queued).toBe(0);
  });

  it('详情优先级高于预取，入队即插队', async () => {
    const { network, manager } = makeHarness(1);
    manager.registerHolder('p', ALL_IDS.slice(1, 4).map((id) => `${id}:high`));
    for (let i = 1; i < 4; i++) acquire(manager, ALL_IDS[i], 'high', 'p', 'prefetch');
    expect(manager.getStats().queued).toBe(2);

    manager.registerHolder('d', [`${ALL_IDS[5]}:high`]);
    acquire(manager, ALL_IDS[5], 'high', 'd', 'detail');

    const queuedEvents = manager.getEvents().filter((e) => e.type === 'queued');
    expect(queuedEvents[0].cardId).toBe(ALL_IDS[5]); // 最新事件在前，详情插队事件最新
    // 等第一个在途请求完成，下一个开传的应当是详情卡片而不是队首预取
    await vi.advanceTimersByTimeAsync(network.delayFor(ALL_IDS[1], 'high') + 50);
    const startCards = manager.getEvents().filter((e) => e.type === 'start').map((e) => e.cardId);
    // 事件流最新在前：详情卡片的开传事件排在最前，且早于任何预取开传
    expect(startCards[0]).toBe(ALL_IDS[5]);
    expect(startCards).toContain(ALL_IDS[1]);
  });

  it('滚远释放 holder：排队请求立即取消，在途请求 abort', async () => {
    const { manager } = makeHarness(1);
    const release = manager.registerHolder('g1', [`${SLOW_ID}:low`, `${ALL_IDS[2]}:low`]);
    acquire(manager, SLOW_ID, 'low', 'g1'); // very-slow 6000ms，占住唯一通道
    acquire(manager, ALL_IDS[2], 'low', 'g1'); // 只能排队
    expect(manager.getStats().queued).toBe(1);

    release(); // 滚远

    expect(manager.getSlot(ALL_IDS[2], 'low').phase).toBe('cancelled');
    expect(manager.getSlot(SLOW_ID, 'low').phase).toBe('cancelled');
    expect(manager.getStats().cancelled).toBe(2);
    expect(manager.getStats().inflight).toBe(0);

    await vi.advanceTimersByTimeAsync(7000);
    // 取消后即使定时器触发也不会产生完成 / 错误
    expect(manager.getStats().completed).toBe(0);
  });

  it('详情 holder 存在时，网格释放不取消在途请求', async () => {
    const { manager } = makeHarness(2);
    const releaseGrid = manager.registerHolder('grid', [`${ALL_IDS[1]}:low`]);
    manager.registerHolder('detail', [`${ALL_IDS[1]}:low`]);
    acquire(manager, ALL_IDS[1], 'low', 'grid');
    acquire(manager, ALL_IDS[1], 'low', 'detail');

    releaseGrid();
    expect(manager.getSlot(ALL_IDS[1], 'low').phase).toBe('loading');
    await vi.advanceTimersByTimeAsync(3000);
    expect(manager.getSlot(ALL_IDS[1], 'low').phase).toBe('loaded');
  });

  it('先失败后恢复：前两次报错，重试到第三次成功并写缓存', async () => {
    const { manager } = makeHarness(2);
    manager.registerHolder('h', [`${FAIL_ID}:low`]);
    acquire(manager, FAIL_ID, 'low', 'h');
    await vi.advanceTimersByTimeAsync(3000);
    expect(manager.getSlot(FAIL_ID, 'low').phase).toBe('error');

    manager.retry(FAIL_ID, 'low', 'grid', 'h');
    await vi.advanceTimersByTimeAsync(3000);
    expect(manager.getSlot(FAIL_ID, 'low').phase).toBe('error');

    manager.retry(FAIL_ID, 'low', 'grid', 'h');
    await vi.advanceTimersByTimeAsync(3000);
    const slot = manager.getSlot(FAIL_ID, 'low');
    expect(slot.phase).toBe('loaded');
    const name = manager.resourceNameFor(FAIL_ID, 'low')!;
    expect(manager.getCache(FAIL_ID, 'b1', 'low', name)).toBeTruthy();
  });

  it('改名条目：清单滞后时旧资源名 404，刷新目录后新资源名成功，编号不变', async () => {
    const { network, manager } = makeHarness(2);
    const oldName = network.resourceNameFor(RENAMED_ID, 'low')!;
    expect(oldName).toContain('v1');
    expect(network.hasPendingRenames()).toBe(true);

    manager.registerHolder('h', [`${RENAMED_ID}:low`]);
    acquire(manager, RENAMED_ID, 'low', 'h');
    await vi.advanceTimersByTimeAsync(3000);
    const failed = manager.getSlot(RENAMED_ID, 'low');
    expect(failed.phase).toBe('error');
    expect(failed.error).toContain('404');

    // 刷新资源目录：卡片编号不变，清单切到新名
    const changed = manager.refreshManifest();
    expect(changed).toContain(RENAMED_ID);
    const newName = network.resourceNameFor(RENAMED_ID, 'low')!;
    expect(newName).toContain('v2');
    expect(network.hasPendingRenames()).toBe(false);

    // 重新发起（组件侧 manifestVersion 变化后会自动重跑）
    acquire(manager, RENAMED_ID, 'low', 'h');
    await vi.advanceTimersByTimeAsync(3000);
    expect(manager.getSlot(RENAMED_ID, 'low').phase).toBe('loaded');
    expect(manager.getCache(RENAMED_ID, 'b1', 'low', newName)).toBeTruthy();
  });

  it('刷新目录会取消改名条目的在途旧名请求，回包不会写进缓存', async () => {
    const { network, manager } = makeHarness(2);
    manager.registerHolder('h', [`${RENAMED_ID}:low`]);
    acquire(manager, RENAMED_ID, 'low', 'h');
    expect(manager.getSlot(RENAMED_ID, 'low').phase).toBe('loading');

    manager.refreshManifest();
    expect(manager.getSlot(RENAMED_ID, 'low').phase).toBe('cancelled');
    const events = manager.getEvents().filter((e) => e.type === 'cancel-inflight' && e.cardId === RENAMED_ID);
    expect(events.length).toBeGreaterThan(0);

    // 等过原始延迟，确认没有迟到的成功回包
    await vi.advanceTimersByTimeAsync(3000);
    const name = network.resourceNameFor(RENAMED_ID, 'low')!;
    expect(manager.getCache(RENAMED_ID, 'b1', 'low', name)).toBeFalsy();
    expect(manager.getSlot(RENAMED_ID, 'low').phase).toBe('cancelled');
  });

  it('缓存命中不再发请求；对照模式清缓存后重新加载', async () => {
    const { manager } = makeHarness(2);
    manager.registerHolder('h', [`${ALL_IDS[0]}:low`]);
    acquire(manager, ALL_IDS[0], 'low', 'h');
    await vi.advanceTimersByTimeAsync(3000);
    expect(manager.getStats().completed).toBe(1);

    const before = manager.getStats();
    const cached = acquire(manager, ALL_IDS[0], 'low', 'h');
    expect(cached).toBeTruthy();
    expect(manager.getSlot(ALL_IDS[0], 'low').fromCache).toBe(true);
    expect(manager.getStats().completed).toBe(before.completed);

    manager.clearCacheAndReset();
    const again = acquire(manager, ALL_IDS[0], 'low', 'h');
    expect(again).toBeNull();
    await vi.advanceTimersByTimeAsync(3000);
    expect(manager.getStats().completed).toBe(2);
  });

  it('省流模式拦截高清并取消在途高清，低清不受影响', async () => {
    const { manager } = makeHarness(2);
    manager.registerHolder('h', [`${ALL_IDS[0]}:low`, `${ALL_IDS[0]}:high`]);
    acquire(manager, ALL_IDS[0], 'low', 'h');
    acquire(manager, ALL_IDS[0], 'high', 'h');
    expect(manager.getSlot(ALL_IDS[0], 'high').phase).toBe('loading');

    manager.setDataSaver(true);
    expect(manager.getSlot(ALL_IDS[0], 'high').phase).toBe('cancelled');
    expect(manager.getSlot(ALL_IDS[0], 'low').phase).toBe('loading');
    await vi.advanceTimersByTimeAsync(3000);
    expect(manager.getSlot(ALL_IDS[0], 'low').phase).toBe('loaded');

    // 省流期间新高清请求直接被拦截
    acquire(manager, ALL_IDS[1], 'high', 'h');
    expect(manager.getSlot(ALL_IDS[1], 'high').phase).toBe('cancelled');
  });

  it('换批次：在途请求全部取消，缓存按批次隔离，卡片编号不变', async () => {
    const { network, manager } = makeHarness(2);
    manager.registerHolder('h', [`${ALL_IDS[0]}:low`]);
    acquire(manager, ALL_IDS[0], 'low', 'h');
    await vi.advanceTimersByTimeAsync(3000);
    const b1Name = manager.resourceNameFor(ALL_IDS[0], 'low')!;
    expect(manager.getCache(ALL_IDS[0], 'b1', 'low', b1Name)).toBeTruthy();

    manager.registerHolder('b2', [`${ALL_IDS[0]}:low`]);
    manager.releaseAllForBatch('换批次');
    network.setBatch('b2' as BatchId, buildCatalog('b2'));
    const b2Name = manager.resourceNameFor(ALL_IDS[0], 'low')!;
    expect(b2Name).not.toBe(b1Name);
    expect(manager.getCache(ALL_IDS[0], 'b2', 'low', b2Name)).toBeFalsy();

    acquire(manager, ALL_IDS[0], 'low', 'b2');
    await vi.advanceTimersByTimeAsync(3000);
    expect(manager.getSlot(ALL_IDS[0], 'low').phase).toBe('loaded');
    // b1 的缓存仍然保留，切回去还能复用
    expect(manager.getCache(ALL_IDS[0], 'b1', 'low', b1Name)).toBeTruthy();
  });

  it('单卡重试不影响其他在途请求', async () => {
    const { network, manager } = makeHarness(2);
    manager.registerHolder('h', [`${FAIL_ID}:low`, `${SLOW_ID}:low`]);
    acquire(manager, FAIL_ID, 'low', 'h');
    acquire(manager, SLOW_ID, 'low', 'h');
    await vi.advanceTimersByTimeAsync(network.delayFor(FAIL_ID, 'low') + 50);
    expect(manager.getSlot(FAIL_ID, 'low').phase).toBe('error');
    expect(manager.getSlot(SLOW_ID, 'low').phase).toBe('loading');

    manager.retry(FAIL_ID, 'low', 'grid', 'h');
    // 慢图仍在传输，没有被重试牵连
    expect(manager.getSlot(SLOW_ID, 'low').phase).toBe('loading');
    await vi.advanceTimersByTimeAsync(3000);
    // 慢图要 6000ms，此时仍在 loading；失败卡第二次失败
    expect(manager.getSlot(SLOW_ID, 'low').phase).toBe('loading');
    expect(manager.getSlot(FAIL_ID, 'low').phase).toBe('error');
  });

  it('两套剧本的延迟都可复现', () => {
    const n1 = new MockNetwork({ scenarioId: 'deterministic', batchId: 'b1', catalog: buildCatalog('b1') });
    const n2 = new MockNetwork({ scenarioId: 'deterministic', batchId: 'b1', catalog: buildCatalog('b1') });
    for (const id of ALL_IDS.slice(0, 10)) {
      expect(n1.delayFor(id, 'low')).toBe(n2.delayFor(id, 'low'));
      expect(n1.delayFor(id, 'high')).toBe(n2.delayFor(id, 'high'));
    }
    const j1 = new MockNetwork({ scenarioId: 'jitter', batchId: 'b1', catalog: buildCatalog('b1') });
    const j2 = new MockNetwork({ scenarioId: 'jitter', batchId: 'b1', catalog: buildCatalog('b1') });
    const delays1 = ALL_IDS.slice(0, 10).map((id) => j1.delayFor(id, 'low'));
    const delays2 = ALL_IDS.slice(0, 10).map((id) => j2.delayFor(id, 'low'));
    expect(delays1).toEqual(delays2);
    // 抖动剧本存在乱序（延迟不全相等）
    expect(new Set(delays1).size).toBeGreaterThan(1);
  });

  it('abort 与回包竞态：忽略取消的迟到回包不会写缓存、不会覆盖卡片状态', async () => {
    // 真实网络里 abort 可能晚于响应发出：stub 无视 AbortSignal，定时器到点照样 resolve
    class LateNetwork extends MockNetwork {
      override fetchImage(_cardId: string, _quality: Quality, resourceName: string): Promise<{
        dataUrl: string;
        width: number;
        height: number;
        delayMs: number;
        resourceName: string;
      }> {
        return new Promise((resolve) =>
          setTimeout(
            () => resolve({ dataUrl: 'late-data-url', width: 1, height: 1, delayMs: 1000, resourceName }),
            1000,
          ),
        );
      }
    }
    const network = new LateNetwork({ scenarioId: 'deterministic', batchId: 'b1', catalog: buildCatalog('b1') });
    const manager = new LoadManager(network);
    const release = manager.registerHolder('h', [`${ALL_IDS[0]}:low`]);
    acquire(manager, ALL_IDS[0], 'low', 'h');
    expect(manager.getSlot(ALL_IDS[0], 'low').phase).toBe('loading');

    release(); // 滚远：abort 发出，但 stub 的响应仍在途
    expect(manager.getSlot(ALL_IDS[0], 'low').phase).toBe('cancelled');

    await vi.advanceTimersByTimeAsync(1500); // 迟到回包此时才到达
    expect(manager.getSlot(ALL_IDS[0], 'low').phase).toBe('cancelled');
    expect(manager.getStats().completed).toBe(0);
    const name = manager.resourceNameFor(ALL_IDS[0], 'low')!;
    expect(manager.getCache(ALL_IDS[0], 'b1', 'low', name)).toBeFalsy();
  });

  it('回包归属校验：回包资源名已不属于当前卡片时按过期丢弃，不写缓存', async () => {
    class LateNetwork extends MockNetwork {
      override fetchImage(_cardId: string, _quality: Quality, resourceName: string): Promise<{
        dataUrl: string;
        width: number;
        height: number;
        delayMs: number;
        resourceName: string;
      }> {
        return new Promise((resolve) =>
          setTimeout(
            () => resolve({ dataUrl: 'old-name-data', width: 1, height: 1, delayMs: 800, resourceName }),
            800,
          ),
        );
      }
    }
    const network = new LateNetwork({ scenarioId: 'deterministic', batchId: 'b1', catalog: buildCatalog('b1') });
    const manager = new LoadManager(network);
    manager.registerHolder('h', [`${ALL_IDS[0]}:low`]);
    acquire(manager, ALL_IDS[0], 'low', 'h');
    const oldName = network.resourceNameFor(ALL_IDS[0], 'low')!;

    // 模拟带外发现服务端改名（不经 manager 的取消流程），清单直接切到新名
    const entry = buildCatalog('b1')[ALL_IDS[0]];
    network.resetCatalog({
      ...buildCatalog('b1'),
      [ALL_IDS[0]]: {
        ...entry,
        resourceNames: { low: oldName.replace('v1', 'v9'), high: entry.resourceNames.high },
        availableNames: { low: oldName.replace('v1', 'v9'), high: entry.availableNames.high },
      },
    });

    await vi.advanceTimersByTimeAsync(1200); // 旧名回包到达
    const stats = manager.getStats();
    expect(stats.staleDropped).toBe(1);
    expect(stats.completed).toBe(0);
    expect(manager.getSlot(ALL_IDS[0], 'low').phase).not.toBe('loaded');
    expect(manager.getCache(ALL_IDS[0], 'b1', 'low', oldName)).toBeFalsy();
    expect(manager.getEvents().some((e) => e.type === 'stale')).toBe(true);
  });
});
