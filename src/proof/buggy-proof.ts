import { ResourceLoader } from './resources';
import { renderSealSvg, SEAL_SPECS } from './seals';
import type {
  FulfillInfo,
  ProofOptions,
  ProofState,
  SealId,
  SealProof,
  StampRequest,
} from './types';

/**
 * 缺陷版校样入口 —— 复刻线上事故：
 *
 * 引擎依赖通过 EventTarget 广播 'engine-ready'，而 bootstrap 只有在
 * 「素材包先下载完」的分支里才注册监听。慢网下若引擎先到（顺序反转），
 * 事件在监听注册前就已派发 → 事件被永久错过 → 两个资源都下载完成，
 * 插件却永远到不了 ready，期间的盖章请求全部被丢弃。
 *
 * 注意：这不是 setTimeout 假象，顺序由两个真实 HTTP 请求的返回先后决定。
 */
class BuggySealProof implements SealProof {
  readonly version = 'buggy' as const;

  private state: ProofState = 'loading';
  private seal: SealId = 'contract';
  private stamps: StampRequest[] = [];
  private loader!: ResourceLoader;
  private disposed = false;
  private stallTimer: ReturnType<typeof setInterval> | undefined;

  // 模块级单例守卫：面板收起再打开不应构造第二个实例
  private static instance: BuggySealProof | null = null;

  constructor(private readonly options: ProofOptions) {
    if (BuggySealProof.instance !== null) {
      options.timeline.emit('warn', '缺陷版：检测到重复构造请求，复用现有单例（未叠加启动）');
      return BuggySealProof.instance;
    }
    BuggySealProof.instance = this;
    this.loader = new ResourceLoader(options.timeline, options.engineDelayMs, options.assetsDelayMs);
    this.bootstrap();
  }

  private markReady(): void {
    if (this.state !== 'loading') return;
    this.state = 'ready';
    this.options.timeline.emit('ok', '插件已就绪：现在可以盖章（ready 事件触发）');
  }

  /** 两个资源都下载完却仍未就绪时，给出可观测的卡死提示 */
  private startStallWatch(): void {
    let elapsed = 0;
    this.stallTimer = setInterval(() => {
      if (this.disposed || this.state !== 'loading') {
        if (this.stallTimer) clearInterval(this.stallTimer);
        return;
      }
      elapsed += 700;
      const bothDownloaded =
        this.loader.timing['seal-engine'].downloadedAt !== undefined &&
        this.loader.timing['seal-assets'].downloadedAt !== undefined;
      if (bothDownloaded && elapsed >= 1400) {
        this.state = 'stalled';
        if (this.stallTimer) clearInterval(this.stallTimer);
        const order = this.loader.downloadedOrder.join(' → ');
        this.options.timeline.emit(
          'error',
          `插件卡死：两个资源均已下载完成（顺序 ${order}），但 engine-ready 事件在监听注册前派发，初始化未兑现`,
        );
      }
    }, 700);
  }

  private async bootstrap(): Promise<void> {
    const { timeline } = this.options;
    const engineBus = new EventTarget();
    this.startStallWatch();

    // 两个资源并发下载，先后顺序完全由网络延迟决定
    const enginePromise = this.loader.load('seal-engine').then((engine) => {
      timeline.emit('info', `引擎包解析完成，派发 engine-ready 事件（${engine.version}）`);
      engineBus.dispatchEvent(new CustomEvent('engine-ready'));
    });

    const assetsPromise = this.loader.load('seal-assets').then((assets) => {
      timeline.emit('info', `素材包解析完成（${assets.version}），缺陷版 bootstrap 现在才注册 engine-ready 监听`);
      // BUG：监听在素材包下载完之后才挂上。引擎先到时事件已经派发完毕，此处永远等不到
      engineBus.addEventListener('engine-ready', () => {
        this.markReady();
      });
    });

    try {
      await Promise.all([enginePromise, assetsPromise]);
      timeline.emit('info', '缺陷版：两个资源 Promise 均已 resolve（注意：下载完成 ≠ 插件可用）');
    } catch (err) {
      this.state = 'stalled';
      timeline.emit('error', `插件初始化失败：${(err as Error).message}`);
    }
  }

  getState(): ProofState {
    return this.state;
  }

  stamp(request: StampRequest): void {
    if (this.disposed) return;
    this.stamps.push(request);
    if (this.state !== 'ready') {
      // BUG 之二：未就绪期间的操作直接丢弃，没有队列
      request.status = 'dropped';
      this.options.timeline.emit(
        'error',
        `盖章操作未兑现：请求 ${request.reqId} 到达时插件状态为 ${this.state}，缺陷版无就绪队列，操作被丢弃`,
        request.reqId,
      );
      this.options.onDrop(request.reqId);
      return;
    }
    this.fulfill(request);
  }

  private fulfill(request: StampRequest): void {
    request.status = 'fulfilled';
    request.fulfilledAt = performance.now();
    this.options.timeline.emit(
      'ok',
      `盖章兑现：${request.reqId} 使用「${SEAL_SPECS[request.sealId].name}」落章`,
      request.reqId,
    );
    const info: FulfillInfo = { reqId: request.reqId, sealId: request.sealId };
    this.options.onFulfill(info);
  }

  setSeal(sealId: SealId): void {
    this.seal = sealId;
  }

  getSeal(): SealId {
    return this.seal;
  }

  getStamps(): readonly StampRequest[] {
    return [...this.stamps];
  }

  teardown(): void {
    this.disposed = true;
    if (this.stallTimer) clearInterval(this.stallTimer);
    this.state = 'disposed';
    BuggySealProof.instance = null;
  }
}

export function createSealProof(options: ProofOptions): SealProof {
  return new BuggySealProof(options);
}

// 让印章绘制能力随插件 chunk 一起被打包，主页入口不引用，保证入口轻量
export const sealRenderer = renderSealSvg;
