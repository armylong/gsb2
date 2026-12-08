import type {
  FulfillInfo,
  ProofOptions,
  ProofState,
  ProofVersion,
  SealId,
  SealProof,
  StampRequest,
  Timeline,
} from './types';

/**
 * 宿主编排层：文稿页面只持有本文件，真正的校样实现通过动态 import()
 * 拆成独立 chunk，首次选定盖章位置时才下载。
 *
 * 单飞（single-flight）保证：激活流程进行中重复点击 / 面板收起再展开，
 * 都不会触发第二次插件下载与构造。
 */
export class ProofHost {
  private proof: SealProof | null = null;
  private activating: Promise<SealProof> | null = null;
  private activationCount = 0;
  /** 激活完成前到达的盖章请求：activate() 的 Promise 尚未 resolve 期间 proof 还是 null */
  private inflight: StampRequest[] = [];

  constructor(
    private readonly timeline: Timeline,
    private readonly getOptions: () => Omit<ProofOptions, 'timeline' | 'onFulfill' | 'onDrop'> & {
      onFulfill: (info: FulfillInfo) => void;
      onDrop: (reqId: string) => void;
    },
  ) {}

  get isActivating(): boolean {
    return this.activating !== null;
  }

  get instanceCount(): number {
    return this.activationCount;
  }

  current(): SealProof | null {
    return this.proof;
  }

  state(): ProofState {
    return this.proof?.getState() ?? 'idle';
  }

  /** 按需激活；已有实例时直接复用并在时间线留痕 */
  async activate(version: ProofVersion): Promise<SealProof> {
    if (this.proof) {
      this.timeline.emit('info', '校样面板已打开：复用现有插件实例，不重复启动');
      return this.proof;
    }
    if (this.activating) {
      this.timeline.emit('warn', '插件正在加载中：激活请求合并到进行中的加载流程（单飞）');
      return this.activating;
    }

    this.activationCount += 1;
    const chunkLabel = version === 'buggy' ? 'buggy-proof.js（缺陷版插件包）' : 'fixed-proof.js（修复版插件包）';
    this.timeline.emit('info', `首次选定盖章位置，开始按需下载插件 chunk：${chunkLabel}`);

    this.activating = (async () => {
      // 关键：静态形态的动态 import 让 Vite 把两个校样实现各自拆成独立 chunk，
      // 主页初始加载（index.js）不含任何校样实现与印章绘制代码
      const mod =
        version === 'buggy'
          ? await import('./buggy-proof')
          : await import('./fixed-proof');
      this.timeline.emit('ok', '插件 chunk 下载并解析完成（注意：代码就绪仍不等于可以盖章）');
      const options = this.getOptions();
      const proof = mod.createSealProof({
        timeline: this.timeline,
        engineDelayMs: options.engineDelayMs,
        assetsDelayMs: options.assetsDelayMs,
        onFulfill: options.onFulfill,
        onDrop: options.onDrop,
      });
      this.proof = proof;
      this.flushInflight();
      return proof;
    })();

    try {
      return await this.activating;
    } finally {
      this.activating = null;
    }
  }

  /**
   * 转交盖章请求。插件实例尚未构造完（动态 import 仍在飞行中）时先排队，
   * 实例落地后统一交给插件——插件内部再决定排队兑现（修复版）还是丢弃（缺陷版）。
   * 这一层保证请求不会在宿主侧被静默吞掉。
   */
  stamp(request: StampRequest): void {
    if (!this.proof) {
      this.inflight.push(request);
      this.timeline.emit(
        'warn',
        `请求 ${request.reqId} 到达时插件实例仍在构造，先进入宿主激活队列（长度 ${this.inflight.length}）`,
        request.reqId,
      );
      return;
    }
    this.proof.stamp(request);
  }

  /** 实例落地后冲刷宿主队列 */
  private flushInflight(): void {
    if (this.inflight.length === 0 || !this.proof) return;
    const queued = this.inflight.splice(0);
    this.timeline.emit('info', `插件实例已构造，转交宿主激活队列中的 ${queued.length} 个请求`);
    queued.forEach((req) => this.proof?.stamp(req));
  }

  setSeal(sealId: SealId): void {
    this.proof?.setSeal(sealId);
  }

  teardown(version: ProofVersion): void {
    if (this.activating) {
      this.timeline.emit('warn', '插件仍在加载，暂不卸载；本次切换将在加载结束后由下次激活重新生效');
      return;
    }
    if (!this.proof) return;
    this.proof.teardown();
    this.inflight = [];
    this.timeline.emit('info', `插件已卸载（${version === 'buggy' ? '缺陷版' : '修复版'}），单例守卫已释放`);
    this.proof = null;
  }
}
