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
 * 修复版校样入口 —— 两处针对性修复：
 *
 * 1. 不再依赖「先挂监听再等事件」的时序：把 engine-ready 收敛成一个
 *    Promise（先注册、后 resolve，且 resolve 结果被记忆），引擎先到或
 *    素材先到，whenReady 都能正确完成，两种资源到达顺序均可启动。
 * 2. 未就绪期间收到的盖章请求进入等待队列，ready 后按到达顺序统一兑现，
 *    操作不再静默丢失。
 *
 * 另保留模块级单例守卫，面板收起再打开复用同一实例，插件不重复启动。
 */
class FixedSealProof implements SealProof {
  readonly version = 'fixed' as const;

  private state: ProofState = 'loading';
  private seal: SealId = 'contract';
  private stamps: StampRequest[] = [];
  private pending: StampRequest[] = [];
  private loader!: ResourceLoader;
  private disposed = false;
  private static instance: FixedSealProof | null = null;

  constructor(private readonly options: ProofOptions) {
    if (FixedSealProof.instance !== null) {
      options.timeline.emit('warn', '修复版：检测到重复构造请求，复用现有单例（未叠加启动）');
      return FixedSealProof.instance;
    }
    FixedSealProof.instance = this;

    // 修复点 1 的关键不在缓存一个 Promise 字段，而在「先建立就绪契约，再让资源回调驱动它」：
    // 两个资源回调都只负责标记自身完成，ready 由 Promise.all 汇合后统一触发，
    // 因此引擎先 resolve 还是素材先 resolve 对最终结果没有影响。
    this.loader = new ResourceLoader(options.timeline, options.engineDelayMs, options.assetsDelayMs);
    this.bootstrap();
  }

  private markReady(): void {
    if (this.state !== 'loading') return;
    this.state = 'ready';
    this.options.timeline.emit('ok', '插件已就绪：现在可以盖章（Promise 就绪，与资源到达顺序无关）');
    this.flushPending();
  }

  private flushPending(): void {
    if (this.pending.length === 0) return;
    this.options.timeline.emit('info', `就绪队列开始兑现，共 ${this.pending.length} 个等待中的盖章请求`);
    const queued = this.pending.splice(0);
    queued.forEach((req) => this.fulfill(req));
  }

  private async bootstrap(): Promise<void> {
    const { timeline } = this.options;

    // 引擎就绪被建模为 Promise：无论 resolve 发生在 await 之前还是之后，结果一致
    const engineReady = this.loader.load('seal-engine').then((engine) => {
      timeline.emit('info', `引擎包解析完成（${engine.version}），engine-ready 以 Promise 形式记录`);
    });

    const assetsReady = this.loader.load('seal-assets').then((assets) => {
      timeline.emit('info', `素材包解析完成（${assets.version}）`);
    });

    try {
      // 两个依赖全部满足才声明可用；先到的等后到的，顺序反转也安全
      await Promise.all([engineReady, assetsReady]);
      timeline.emit('info', '修复版：两个资源均已下载完成，开始执行就绪回调');
      this.markReady();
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
      // 修复点 2：排队而不是丢弃；连选两处的场景下两个请求都会被保留
      this.pending.push(request);
      this.options.timeline.emit(
        'warn',
        `盖章请求 ${request.reqId} 已进入就绪队列（当前队列长度 ${this.pending.length}），插件就绪后自动兑现`,
        request.reqId,
      );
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
    this.state = 'disposed';
    this.pending = [];
    FixedSealProof.instance = null;
  }
}

export function createSealProof(options: ProofOptions): SealProof {
  return new FixedSealProof(options);
}

// 让印章绘制能力随插件 chunk 一起被打包，主页入口不引用，保证入口轻量
export const sealRenderer = renderSealSvg;
