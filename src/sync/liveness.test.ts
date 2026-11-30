import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLivenessChannel, LIVENESS_CHANNEL } from './liveness';

/** 用一对互通的假通道模拟同一浏览器里的不同标签页。 */
class FakeBus {
  listeners = new Set<(event: MessageEvent) => void>();
  post(msg: unknown) {
    const event = { data: msg } as MessageEvent;
    for (const listener of [...this.listeners]) listener(event);
  }
  addEventListener(_type: string, listener: (event: MessageEvent) => void) {
    this.listeners.add(listener);
  }
  removeEventListener(_type: string, listener: (event: MessageEvent) => void) {
    this.listeners.delete(listener);
  }
}

class FakeChannel {
  bus: FakeBus;
  constructor(bus: FakeBus) {
    this.bus = bus;
  }
  postMessage(msg: unknown) {
    this.bus.post(msg);
  }
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.bus.addEventListener(type, listener);
  }
  removeEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.bus.removeEventListener(type, listener);
  }
  close() {
    this.bus.listeners.clear();
  }
}

function pair() {
  const bus = new FakeBus();
  const factory = () => new FakeChannel(bus) as unknown as BroadcastChannel;
  return { bus, factory };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('liveness channel', () => {
  it('reports a live owner that answers pings', async () => {
    const { factory } = pair();
    const owner = createLivenessChannel('101', factory);
    const observer = createLivenessChannel('101', factory);
    const stop = owner.respond(() => true);

    const alive = await observer.probe(200);
    expect(alive).toBe(true);

    stop();
    owner.close();
    observer.close();
  });

  it('reports dead when nobody answers', async () => {
    const { factory } = pair();
    const observer = createLivenessChannel('101', factory);
    const alive = await observer.probe(50);
    expect(alive).toBe(false);
    observer.close();
  });

  it('ignores windows that are not the current lease owner', async () => {
    const { factory } = pair();
    const bystander = createLivenessChannel('101', factory);
    const observer = createLivenessChannel('101', factory);
    bystander.respond(() => false);

    const alive = await observer.probe(50);
    expect(alive).toBe(false);

    bystander.close();
    observer.close();
  });

  it('falls back to dead when BroadcastChannel is unavailable', async () => {
    const channel = createLivenessChannel('101', () => null);
    const stop = channel.respond(() => true);
    expect(await channel.probe(20)).toBe(false);
    stop();
    channel.close();
  });

  it('uses a per-show channel name', () => {
    expect(LIVENESS_CHANNEL('101')).not.toBe(LIVENESS_CHANNEL('102'));
    expect(LIVENESS_CHANNEL('101')).toContain('101');
  });
});
