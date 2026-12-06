import type {
  Announcement,
  EngineEvent,
  LogEntry,
  Region,
  Scope,
  StatusMessage,
} from './types';

/** 引擎内部使用的消息：入站时盖到达时间与关联编号 */
type Incoming = StatusMessage & { _arrivedAt: Date; _cid: number };

let seq = 0;
const nextId = () => ++seq;

/**
 * 纯逻辑播报引擎，不依赖 React/DOM，方便单测与逐步演示。
 *
 * 入站管线：
 *   ingest()  → 终结/过期判定 → 作用域判定（暂缓）→ 微任务批处理
 *   flush()   → 按 region 分组：assertive 立即逐条；polite 同批合并 → 去重 → 发出
 *
 * 所有决定都通过 listener 抛出，UI 只负责渲染状态区域与记录区。
 */
export class AnnouncerEngine {
  private activeScope: Scope = 'main';
  /** 已终结的操作：之后到达的 progress 一律视为过期 */
  private finishedOps = new Set<string>();
  /** 每个操作最近一次已播报的进度文本，用于重复进度去重 */
  private lastProgress = new Map<string, string>();
  /** 不属于当前界面的消息，先存这里 */
  private deferred: Incoming[] = [];
  /** 同一同步任务内 ingest 的消息攒成一批，微任务里统一处理 */
  private pendingBatch: Incoming[] = [];
  private batchScheduled = false;
  private listeners = new Set<(e: EngineEvent) => void>();

  subscribe(fn: (e: EngineEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(event: EngineEvent): void {
    this.listeners.forEach((fn) => fn(event));
  }

  get currentScope(): Scope {
    return this.activeScope;
  }

  /** 后台消息入口 */
  ingest(raw: StatusMessage): void {
    const message: Incoming = {
      ...raw,
      _arrivedAt: new Date(),
      _cid: nextId(),
    };

    // 1) 操作已结束，后来的旧进度直接丢弃（terminal 消息自己在结束那一步会先通过）
    if (message.kind === 'progress' && this.finishedOps.has(message.operationId)) {
      this.log(message, 'none', 'stale', `操作「${message.operationLabel}」已结束，旧进度不再播报`);
      return;
    }

    // 2) 消息所属界面当前不可操作 → 暂缓，不碰任何状态区域
    if (message.scope !== this.activeScope) {
      this.deferred.push(message);
      this.log(
        message,
        'none',
        'deferred',
        message.scope === 'panel'
          ? '子面板未打开，暂缓；打开后再处理'
          : '子面板打开期间主页面不可操作，暂缓；关闭面板后再处理',
      );
      return;
    }

    // 3) 正常进入当前批次，微任务统一 flush，保证“一口气来的多条”能合并
    this.pendingBatch.push(message);
    if (!this.batchScheduled) {
      this.batchScheduled = true;
      queueMicrotask(() => {
        this.batchScheduled = false;
        const batch = this.pendingBatch;
        this.pendingBatch = [];
        this.flushBatch(batch, false);
      });
    }
  }

  /** 切换可操作界面（打开/关闭子面板），暂缓消息重新走完整判定 */
  setScope(scope: Scope): void {
    if (scope === this.activeScope) return;
    this.activeScope = scope;
    this.emit({ type: 'scope', scope });

    if (this.deferred.length === 0) return;
    const waiting = this.deferred;
    this.deferred = [];

    const nowMatch: Incoming[] = [];
    const stillWaiting: Incoming[] = [];
    for (const msg of waiting) {
      if (msg.scope === scope) nowMatch.push(msg);
      else stillWaiting.push(msg);
    }
    this.deferred = stillWaiting;
    if (nowMatch.length > 0) {
      // 与新到达消息走同一条批处理管线：过期、去重、合并规则全部重新生效
      this.flushBatch(nowMatch, true);
    }
  }

  /** 演示重放/清空时复位全部内部状态 */
  reset(): void {
    this.activeScope = 'main';
    this.finishedOps.clear();
    this.lastProgress.clear();
    this.deferred = [];
    this.pendingBatch = [];
    this.batchScheduled = false;
    this.emit({ type: 'scope', scope: 'main' });
  }

  private flushBatch(batch: Incoming[], fromDefer: boolean): void {
    const polite: Incoming[] = [];
    const assertive: Incoming[] = [];

    // 本批内即将终结的操作：同批更早到达的进度已被终态覆盖，按过期处理
    const batchTerminalOps = new Set<string>();
    for (const msg of batch) {
      if (msg.terminal) batchTerminalOps.add(msg.operationId);
    }

    for (const msg of batch) {
      // 暂缓期间操作可能已经结束，重处理时再判一次过期
      if (msg.kind === 'progress' && this.finishedOps.has(msg.operationId)) {
        this.log(msg, 'none', 'stale', `暂缓期间操作「${msg.operationLabel}」已结束，旧进度丢弃`);
        continue;
      }
      // 同批里该操作已有终结消息，非终结进度不再播报
      if (msg.kind === 'progress' && !msg.terminal && batchTerminalOps.has(msg.operationId)) {
        this.log(msg, 'none', 'stale', `同批已包含「${msg.operationLabel}」的终态消息，该进度被终态覆盖`);
        continue;
      }
      if (msg.terminal) this.finishedOps.add(msg.operationId);

      if (msg.kind === 'error') assertive.push(msg);
      else polite.push(msg);
    }

    // 紧急错误不等普通队列，同批多条错误逐条立即播报（每条都会打断 polite 队列）
    for (const msg of assertive) {
      this.publish(msg, 'assertive', [msg], 1, fromDefer);
    }

    // 普通提示与进度：同批合并成一次播报，逐条记录“被合并”
    if (polite.length > 0) {
      // 进度去重在合并前做：重复进度整句不进合并文本
      const fresh: Incoming[] = [];
      for (const msg of polite) {
        if (msg.kind === 'progress') {
          const last = this.lastProgress.get(msg.operationId);
          // terminal 必须先标记，再考虑去重，保证结束状态不丢
          if (last === msg.text && !msg.terminal) {
            this.log(msg, 'none', 'deduped', `与「${msg.operationLabel}」上一条进度相同，不重新播报`);
            continue;
          }
          this.lastProgress.set(msg.operationId, msg.text);
        }
        fresh.push(msg);
      }
      if (fresh.length > 0) {
        const mergedText = fresh.map((m) => m.text).join('；');
        this.publish(fresh[0], 'polite', fresh, fresh.length, fromDefer, mergedText);
      }
    }
  }

  private publish(
    first: Incoming,
    region: Region,
    sources: Incoming[],
    mergedCount: number,
    fromDefer: boolean,
    overrideText?: string,
  ): void {
    const text = overrideText ?? first.text;
    const announcement: Announcement = {
      id: nextId(),
      region,
      text,
      scope: this.activeScope,
      mergedCount,
      sources: sources.map(({ _arrivedAt, _cid, ...rest }) => rest),
      at: new Date(),
    };
    this.emit({ type: 'announcement', announcement });

    for (const msg of sources) {
      const disposition: LogEntry['disposition'] = mergedCount > 1 ? 'merged' : 'announced';
      const regionLabel = region === 'polite' ? '普通状态区域（polite）' : '紧急状态区域（alert）';
      const note =
        mergedCount > 1
          ? `同批 ${mergedCount} 条合并为一次，写入${regionLabel}`
          : `写入${regionLabel}`;
      this.log(
        msg,
        region,
        disposition,
        fromDefer ? `${note}（暂缓消息随界面切换重新处理）` : note,
      );
    }
  }

  private log(
    msg: Incoming,
    region: Region,
    disposition: LogEntry['disposition'],
    note: string,
  ): void {
    const entry: LogEntry = {
      id: nextId(),
      arrivedAt: msg._arrivedAt,
      processedAt: new Date(),
      operationId: msg.operationId,
      operationLabel: msg.operationLabel,
      kind: msg.kind,
      scope: msg.scope,
      text: msg.text,
      region,
      disposition,
      note,
      correlationId: msg._cid,
    };
    this.emit({ type: 'log', entry });
  }
}
