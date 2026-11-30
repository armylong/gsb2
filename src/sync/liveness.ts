/**
 * 控制窗口的存活探测。
 *
 * 只用租约超时判断“原窗口是否退出”并不可靠：后台标签页的定时器会被浏览器
 * 节流到约每分钟一次，窗口明明还开着，心跳却会先过期。这里用 BroadcastChannel
 * 做一次一问一答：原控制窗口即使被节流，也能同步回应；只有窗口真的关闭或
 * 脚本卡死时，探测才会超时，此时才允许接管。
 */

export const LIVENESS_CHANNEL = (showId: string) => `science-show-stage/liveness/${showId}`;

interface PingMessage {
  type: 'ping';
  nonce: string;
}

interface PongMessage {
  type: 'pong';
  nonce: string;
}

type LivenessMessage = PingMessage | PongMessage;

export interface LivenessChannel {
  /** 开始回应探测；respond 只在 isOwner() 为真时答复。返回停止函数。 */
  respond: (isOwner: () => boolean) => () => void;
  /** 探测是否有控制窗口仍在运行。超时返回 false。 */
  probe: (timeoutMs?: number) => Promise<boolean>;
  close: () => void;
}

function makeNonce(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * factory 允许注入 BroadcastChannel 实现（测试用）。环境不支持时返回一个
 * 永远探测不到应答的降级实现，行为退回“仅凭租约超时判断”。
 */
export function createLivenessChannel(
  showId: string,
  factory: (name: string) => BroadcastChannel | null = (name) =>
    typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(name) : null,
): LivenessChannel {
  const channel = factory(LIVENESS_CHANNEL(showId));
  const stopResponders = new Set<() => void>();

  if (!channel) {
    return {
      respond: () => () => undefined,
      probe: () => Promise.resolve(false),
      close: () => undefined,
    };
  }

  const respond = (isOwner: () => boolean): (() => void) => {
    const handler = (event: MessageEvent<LivenessMessage>) => {
      const data = event.data;
      if (!data || data.type !== 'ping') return;
      if (!isOwner()) return;
      const reply: PongMessage = { type: 'pong', nonce: data.nonce };
      try {
        channel.postMessage(reply);
      } catch {
        // 通道关闭时忽略。
      }
    };
    channel.addEventListener('message', handler);
    const stop = () => {
      channel.removeEventListener('message', handler);
      stopResponders.delete(stop);
    };
    stopResponders.add(stop);
    return stop;
  };

  const probe = (timeoutMs = 350): Promise<boolean> =>
    new Promise((resolve) => {
      const nonce = makeNonce();
      let done = false;
      const finish = (alive: boolean) => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        channel.removeEventListener('message', onMessage);
        resolve(alive);
      };
      const onMessage = (event: MessageEvent<LivenessMessage>) => {
        const data = event.data;
        if (data && data.type === 'pong' && data.nonce === nonce) finish(true);
      };
      channel.addEventListener('message', onMessage);
      const timer = window.setTimeout(() => finish(false), timeoutMs);
      try {
        channel.postMessage({ type: 'ping', nonce } satisfies PingMessage);
      } catch {
        finish(false);
      }
    });

  return {
    respond,
    probe,
    close: () => {
      for (const stop of [...stopResponders]) stop();
      try {
        channel.close();
      } catch {
        // ignore
      }
    },
  };
}
