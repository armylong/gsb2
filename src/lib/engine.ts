/**
 * 试听引擎：把「工单时刻」驱动的播放请求映射为分片抓取与 WebAudio 采样级调度。
 *
 * 时间纪律：
 *  - 唯一的时间真相是工单时刻 jobTime；文件位移只在抓取/切样本时经 timeline 映射得到，
 *    缺录区不产生任何 AudioBuffer，因此缺录之后的声音不会前移。
 *  - 每个 AudioBufferSourceNode 在创建时就用绝对 ctx 时间锚定（ctx.currentTime + 提前量），
 *    浏览器按音频线程时钟逐样本调度，与 JS 定时器抖动无关。
 *  - WAV 为 16kHz，AudioContext 通常为 44.1/48kHz，start 的 offset/duration 按
 *    buffer 自身采样率的「帧」换算，避免重采样引入时序误差。
 *
 * 竞态纪律：
 *  - play/seek/switchVersion/stop 都会开新会话 sessionId（单调递增）并 abort 旧在途请求；
 *    ChunkStore 对过期会话的响应返回 stale，引擎直接丢弃——只有最后一次确认的
 *    位置与版本能发声。
 *
 * 状态纪律：
 *  - gap（明确缺录，离线也能判定）与 blocked（网络暂时取不到）是两个独立状态；
 *  - 已 ready 的分片离线可继续播放；blocked 时保留 jobTime，联网后按原时刻续播。
 */
import { ChunkStore } from './chunk-store';
import {
  chunkIndexAtFile,
  classifyPosition,
  jobToFile,
  nextAudibleJobTime,
  recordedDuration,
  slicesForChunk,
  type JobSlice,
} from './timeline';
import type { EngineStatus, PlaybackState, PositionKind, VersionKey, VersionMeta, WorkOrder } from './types';

const SCHED_AHEAD_SEC = 0.6;
const TICK_MS = 80;
const PREFETCH_CHUNKS = 1;
const WAV_HEADER_BYTES = 44;

export interface EngineOptions {
  ctx: AudioContext;
  baseUrl: string;
  isOnline: () => boolean;
  sampleRate: number;
  bytesPerSample: number;
}

interface ScheduledNode {
  source: AudioBufferSourceNode;
  jobStart: number;
  jobEnd: number;
}

type FetchResult = 'ready' | 'cached' | 'failed' | 'stale' | 'offline';

export class ReviewEngine {
  readonly workOrder: WorkOrder;
  private ctx: AudioContext;
  private store: ChunkStore;
  private isOnline: () => boolean;
  private pcmSampleRate: number;
  private bytesPerSample: number;

  private sessionId = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private nodes: ScheduledNode[] = [];

  version: VersionKey = 'pre';
  jobTime = 0;
  private anchorCtxTime = 0;
  private anchorJobTime = 0;
  private running = false;
  private waitingFirst = false;
  private lastScheduledJob = -1;
  private blocked = false;
  private tickInFlight = false;
  private status: PlaybackState = 'idle';
  private listeners = new Set<(s: EngineStatus) => void>();

  constructor(workOrder: WorkOrder, opts: EngineOptions) {
    this.workOrder = workOrder;
    this.ctx = opts.ctx;
    this.isOnline = opts.isOnline;
    this.pcmSampleRate = opts.sampleRate;
    this.bytesPerSample = opts.bytesPerSample;
    this.store = new ChunkStore(opts.ctx, opts.baseUrl, opts.isOnline, opts.sampleRate);
    // 网络恢复：若正处于 blocked，按原工单时刻自动续播
    this.onOnline = () => {
      if (this.status === 'blocked') this.retryAfterReconnect();
    };
    window.addEventListener('online', this.onOnline);
  }

  private onOnline: () => void;

  dispose(): void {
    window.removeEventListener('online', this.onOnline);
    this.stop();
  }

  get chunkStore(): ChunkStore {
    return this.store;
  }

  get currentSession(): number {
    return this.sessionId;
  }

  subscribe(fn: (s: EngineStatus) => void): () => void {
    this.listeners.add(fn);
    fn(this.snapshot());
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(): void {
    const s = this.snapshot();
    for (const fn of this.listeners) fn(s);
  }

  private get vMeta(): VersionMeta {
    return this.workOrder.versions[this.version];
  }

  snapshot(): EngineStatus {
    const kind = classifyPosition(this.vMeta, this.jobTime);
    return {
      state: this.status,
      jobTimeSec: this.jobTime,
      version: this.version,
      positionKind: kind,
      message: this.statusMessage(kind),
      pendingChunks: 0,
      cachedChunks: this.store.cachedCount(this.version),
    };
  }

  private statusMessage(kind: PositionKind): string {
    const t = this.jobTime.toFixed(1);
    switch (this.status) {
      case 'loading-first':
        return `等候分片（${this.vMeta.label} · ${t}s）…`;
      case 'blocked':
        return `网络暂时取不到分片，已保留工单时刻 ${t}s（不是缺录，联网后续播）`;
      case 'gap':
        return `该版本 ${t}s 处于明确缺录区，跳过该段`;
      case 'ended':
        return '已到时间轴末尾';
      case 'paused':
        return `已暂停 · ${this.vMeta.label} · ${t}s`;
      default:
        if (kind === 'gap') return `该版本在 ${t}s 缺录`;
        if (kind === 'uncovered') return `该版本未覆盖工单时刻 ${t}s`;
        return `${this.vMeta.label} · ${t}s`;
    }
  }

  // ---------- 会话管理 ----------

  private newSession(): number {
    this.sessionId += 1;
    this.store.bumpSession(this.sessionId);
    return this.sessionId;
  }

  private teardownNodes(): void {
    for (const n of this.nodes) {
      try {
        n.source.onended = null;
        n.source.stop();
      } catch {
        /* 已停止 */
      }
    }
    this.nodes = [];
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  // ---------- 公共控制 ----------

  /** 从指定工单时刻播放指定版本；省略参数则沿用当前选择（总是开新会话） */
  async play(jobTime?: number, version?: VersionKey): Promise<void> {
    if (version) this.version = version;
    if (jobTime !== undefined) this.jobTime = this.clampJob(jobTime);
    const session = this.newSession();
    this.teardownNodes();
    this.running = true;
    this.blocked = false;
    this.tickInFlight = false;
    this.lastScheduledJob = -1;

    let kind = classifyPosition(this.vMeta, this.jobTime);
    if (kind === 'gap') {
      const next = nextAudibleJobTime(this.vMeta, this.jobTime);
      if (next === null || next >= this.vMeta.durationSec) return this.finishEnded(session);
      this.jobTime = next;
      kind = classifyPosition(this.vMeta, this.jobTime);
    }
    if (kind === 'uncovered') {
      // 仅在早于录音起点时回到 preRoll；到达/越过轴尾应结束，不能跳回起点重播
      if (this.jobTime >= this.vMeta.durationSec) return this.finishEnded(session);
      this.jobTime = this.vMeta.preRollSec;
    }

    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        /* 自动播放策略限制时仍允许后续调度尝试 */
      }
    }

    // 首片就绪后再锚定时钟，避免把旧声音当新版播放
    this.waitingFirst = true;
    this.status = 'loading-first';
    this.emit();
    const first = await this.ensureCurrentChunk(session);
    if (session !== this.sessionId) return; // 已被更新的选择取代
    if (first === 'stale') return;
    if (first === 'gap') {
      const next = nextAudibleJobTime(this.vMeta, this.jobTime);
      if (next === null) return this.finishEnded(session);
      this.jobTime = next;
      return this.play(this.jobTime, this.version);
    }
    if (first === 'failed' || first === 'offline') return this.enterBlocked(session);

    this.waitingFirst = false;
    this.anchorCtxTime = this.ctx.currentTime + 0.08;
    this.anchorJobTime = this.jobTime;
    this.status = 'playing';
    this.emit();
    this.startTimer(session);
  }

  pause(): void {
    this.newSession();
    this.jobTime = this.currentJobTime();
    this.teardownNodes();
    this.running = false;
    this.waitingFirst = false;
    this.blocked = false;
    this.stopTimer();
    this.status = 'paused';
    this.emit();
  }

  stop(): void {
    this.newSession();
    this.teardownNodes();
    this.running = false;
    this.waitingFirst = false;
    this.blocked = false;
    this.stopTimer();
    this.status = 'idle';
    this.emit();
  }

  /** 就地换版本：保留正在复核的工单时刻（要求 2） */
  switchVersion(version: VersionKey, autoplay = true): void {
    if (version === this.version) return;
    const keepTime = this.currentJobTime();
    this.version = version;
    this.jobTime = keepTime;
    if (autoplay && (this.running || this.waitingFirst)) {
      void this.play(keepTime, version);
      return;
    }
    this.newSession();
    this.teardownNodes();
    this.stopTimer();
    this.running = false;
    this.waitingFirst = false;
    const kind = classifyPosition(this.vMeta, keepTime);
    this.status = kind === 'gap' ? 'gap' : 'paused';
    this.emit();
  }

  seek(jobTime: number): void {
    const t = this.clampJob(jobTime);
    const wasPlaying = this.running || this.waitingFirst;
    this.jobTime = t;
    if (wasPlaying) {
      void this.play(t);
      return;
    }
    this.newSession();
    this.teardownNodes();
    this.status = classifyPosition(this.vMeta, t) === 'gap' ? 'gap' : 'paused';
    this.emit();
  }

  /** 跳到指定敲键并播放（该版缺录键自动落到下一个可听位置） */
  playStrike(strikeId: number): void {
    const s = this.workOrder.strikes.find((x) => x.id === strikeId);
    if (!s) return;
    this.jobTime = s.jobTimeSec;
    void this.play(s.jobTimeSec);
  }

  get isPlaying(): boolean {
    return this.running;
  }

  // ---------- 调度循环 ----------

  private startTimer(session: number): void {
    this.stopTimer();
    this.timer = setInterval(() => {
      if (session !== this.sessionId) {
        this.stopTimer();
        return;
      }
      void this.tick(session);
    }, TICK_MS);
  }

  private currentJobTime(): number {
    // 首片尚未就绪、时钟未锚定时，不能用 currentTime-anchorCtxTime(=0) 外推，
    // 否则等候期间暂停会把时刻错误地推到轴尾。直接返回用户选定的 jobTime。
    if (!this.running || this.waitingFirst) return this.jobTime;
    const elapsed = this.ctx.currentTime - this.anchorCtxTime;
    return Math.min(this.vMeta.durationSec, this.anchorJobTime + Math.max(0, elapsed));
  }

  private clampJob(t: number): number {
    return Math.max(0, Math.min(this.vMeta.durationSec, t));
  }

  private async tick(session: number): Promise<void> {
    if (!this.running || session !== this.sessionId || this.tickInFlight) return;
    this.tickInFlight = true;
    try {
      await this.tickBody(session);
    } finally {
      this.tickInFlight = false;
    }
  }

  private async tickBody(session: number): Promise<void> {
    const now = this.currentJobTime();
    this.jobTime = now;

    // 播放头进入缺录区：不发任何声音，跳到下一可听位置并重新锚定
    const kind = classifyPosition(this.vMeta, now);
    if (kind === 'gap') {
      const next = nextAudibleJobTime(this.vMeta, now);
      this.teardownNodes();
      this.stopTimer(); // 异步取片期间停止旧 tick，避免并发重入
      if (next === null) return this.finishEnded(session);
      this.jobTime = next;
      this.status = 'gap';
      this.emit();
      const r = await this.ensureCurrentChunk(session);
      if (session !== this.sessionId || r === 'stale') return;
      if (r === 'failed' || r === 'offline') return this.enterBlocked(session);
      this.anchorCtxTime = this.ctx.currentTime + 0.05;
      this.anchorJobTime = this.jobTime;
      this.lastScheduledJob = -1;
      this.status = 'playing';
      this.emit();
      this.startTimer(session);
      return;
    }

    const horizonJob = now + SCHED_AHEAD_SEC;
    await this.scheduleWindow(session, now, horizonJob);
    if (session !== this.sessionId) return;
    // scheduleWindow 可能已 enterBlocked（停定时器、running=false）；必须立刻返回，
    // 否则下面会把 blocked 覆盖回 playing，导致自动/手动恢复全部失效。
    if (this.status === 'blocked') return;

    if (this.blocked) {
      this.blocked = false;
      this.status = 'playing';
      this.emit();
    } else if (this.status !== 'playing') {
      this.status = 'playing';
      this.emit();
    }

    if (now >= this.vMeta.durationSec - 0.02) this.finishEnded(session);
  }

  /**
   * 把 [jobFrom, jobTo) 内尚未调度的样本切片排进音频图。
   * 离线确定性测试 collectOfflineSchedule 复用同一套分片/切片数学。
   */
  private async scheduleWindow(session: number, jobFrom: number, jobTo: number): Promise<void> {
    const meta = this.vMeta;
    const fStart = jobToFile(meta.segments, jobFrom);
    if (fStart === null) return; // 当前在缺录区，由 tick 的 gap 分支处理
    const firstChunk = chunkIndexAtFile(this.workOrder.chunkSeconds, fStart);
    const fEnd = jobToFile(meta.segments, Math.min(jobTo, meta.durationSec));
    const lastChunk =
      fEnd === null
        ? firstChunk + 1
        : chunkIndexAtFile(this.workOrder.chunkSeconds, Math.max(fEnd - 1e-6, fStart));

    for (let idx = firstChunk; idx <= lastChunk + PREFETCH_CHUNKS; idx++) {
      const total = recordedDuration(meta);
      if (idx * this.workOrder.chunkSeconds >= total) break;
      const r = await this.fetchChunk(meta, idx, session);
      if (session !== this.sessionId || r === 'stale') return;
      if (r === 'failed' || r === 'offline') {
        // 仅当失败分片确实落在播放窗口内才 blocked；预取失败静默等下轮
        const slices = slicesForChunk(meta, idx, this.workOrder.chunkSeconds);
        const needed = slices.some((s) => s.jobEnd > jobFrom && s.jobStart < jobTo);
        if (needed) return this.enterBlocked(session);
        continue;
      }
      this.scheduleChunkSlices(meta, idx, jobFrom, jobTo);
    }
  }

  private scheduleChunkSlices(meta: VersionMeta, idx: number, jobFrom: number, jobTo: number): void {
    const buffer = this.store.getBuffer(this.version, idx);
    if (!buffer) return;
    const slices = slicesForChunk(meta, idx, this.workOrder.chunkSeconds);
    for (const slice of slices) {
      if (slice.jobEnd <= jobFrom - 1e-6 || slice.jobStart >= jobTo + 1e-6) continue;
      // 与 simulateRollingSchedule 共用 clipScheduledSlice，保证测试与生产同一裁剪规则
      const clip = clipScheduledSlice(slice, idx, this.workOrder.chunkSeconds, jobFrom, jobTo, this.lastScheduledJob);
      if (!clip) continue;
      const { playJobStart, playJobEnd, srcOffsetSec, durSec } = clip;
      const node = this.ctx.createBufferSource();
      node.buffer = buffer;
      const ctxAt = this.anchorCtxTime + (playJobStart - this.anchorJobTime);
      if (ctxAt < this.ctx.currentTime - 0.05) continue; // 已错过（欠载），丢弃防止时间错乱
      node.connect(this.ctx.destination);
      node.start(Math.max(ctxAt, this.ctx.currentTime), Math.max(0, srcOffsetSec), durSec);
      this.nodes.push({ source: node, jobStart: playJobStart, jobEnd: playJobEnd });
      this.lastScheduledJob = Math.max(this.lastScheduledJob, playJobEnd);
      node.onended = () => {
        this.nodes = this.nodes.filter((n) => n.source !== node);
      };
    }
  }

  // ---------- 抓取辅助 ----------

  private byteRangeForChunk(meta: VersionMeta, idx: number): { startByte: number; endByteExclusive: number } {
    const total = recordedDuration(meta);
    const fileStart = idx * this.workOrder.chunkSeconds;
    const fileEnd = Math.min(total, fileStart + this.workOrder.chunkSeconds);
    const startByte = WAV_HEADER_BYTES + Math.round(fileStart * this.pcmSampleRate) * this.bytesPerSample;
    const endByteExclusive = WAV_HEADER_BYTES + Math.round(fileEnd * this.pcmSampleRate) * this.bytesPerSample;
    return { startByte, endByteExclusive };
  }

  private async fetchChunk(meta: VersionMeta, idx: number, session: number): Promise<FetchResult> {
    const { startByte, endByteExclusive } = this.byteRangeForChunk(meta, idx);
    return this.store.ensure(this.version, idx, {
      urlPath: `/${meta.file}`,
      startByte,
      endByteExclusive,
      sessionId: session,
    });
  }

  private async ensureCurrentChunk(session: number): Promise<FetchResult | 'gap'> {
    const meta = this.vMeta;
    const f = jobToFile(meta.segments, this.jobTime);
    if (f === null) return 'gap';
    const idx = chunkIndexAtFile(this.workOrder.chunkSeconds, f);
    return this.fetchChunk(meta, idx, session);
  }

  private enterBlocked(session: number): void {
    if (session !== this.sessionId) return;
    this.blocked = true;
    this.running = false;
    this.waitingFirst = false;
    this.stopTimer();
    this.jobTime = this.currentJobTime();
    this.anchorJobTime = this.jobTime;
    this.status = 'blocked';
    this.emit();
  }

  /** 网络恢复后续播原来选的时刻（要求 3） */
  retryAfterReconnect(): void {
    if (this.status !== 'blocked') return;
    void this.play(this.jobTime, this.version);
  }

  private finishEnded(session: number): void {
    if (session !== this.sessionId) return;
    this.running = false;
    this.waitingFirst = false;
    this.stopTimer();
    this.jobTime = this.vMeta.durationSec;
    this.status = 'ended';
    this.emit();
  }

  // ---------- 测试用确定性调度（OfflineAudioContext） ----------

  /**
   * 离线复算：在离线 ctx 上把 jobStart 起 lengthSec 内的切片排入，
   * 返回每个 source 的 ctx 起始秒与对应工单时刻，供 80ms 时序核对。
   * 不发起网络：分片需已在 store 中 ready（测试经同一 ensure 路径预热）。
   */
  collectOfflineSchedule(
    ctx: BaseAudioContext,
    version: VersionKey,
    jobStart: number,
    lengthSec: number,
  ): Array<{ ctxStart: number; jobStart: number; jobEnd: number }> {
    const meta = this.workOrder.versions[version];
    const out: Array<{ ctxStart: number; jobEnd: number; jobStart: number }> = [];
    const fStart = jobToFile(meta.segments, jobStart);
    if (fStart === null) return out;
    const firstChunk = chunkIndexAtFile(this.workOrder.chunkSeconds, fStart);
    const fEnd = jobToFile(meta.segments, Math.min(jobStart + lengthSec, meta.durationSec)) ?? fStart;
    const lastChunk = chunkIndexAtFile(this.workOrder.chunkSeconds, Math.max(fEnd - 1e-6, fStart));
    for (let idx = firstChunk; idx <= lastChunk; idx++) {
      const buffer = this.store.getBuffer(version, idx);
      if (!buffer) continue;
      const slices = slicesForChunk(meta, idx, this.workOrder.chunkSeconds);
      for (const slice of slices) {
        if (slice.jobEnd <= jobStart - 1e-6 || slice.jobStart >= jobStart + lengthSec + 1e-6) continue;
        const playJobStart = Math.max(slice.jobStart, jobStart);
        const playJobEnd = Math.min(slice.jobEnd, jobStart + lengthSec);
        const srcOffsetSec =
          playJobStart - slice.jobStart + (slice.fileStart - idx * this.workOrder.chunkSeconds);
        const node = ctx.createBufferSource();
        node.buffer = buffer;
        const ctxAt = playJobStart - jobStart;
        node.connect(ctx.destination);
        node.start(ctxAt, Math.max(0, srcOffsetSec), playJobEnd - playJobStart);
        out.push({ ctxStart: ctxAt, jobStart: playJobStart, jobEnd: playJobEnd });
      }
    }
    return out.sort((a, b) => a.ctxStart - b.ctxStart);
  }

  /**
   * 确定性复现线上滚动调度：按 tickMs 步进播放头，每个 tick 用与 scheduleWindow 相同的
   * 0.6s 提前窗和 lastScheduledJob 去重规则收集会被实际排进音频图的 (jobStart,jobEnd)。
   * 用于验证连续播放窗口内没有静音空洞（回归缺陷：切片被整体跳过导致大部分时间无声）。
   * 不发起网络：相关分片需已 ready。
   */
  simulateRollingSchedule(
    version: VersionKey,
    jobStart: number,
    lengthSec: number,
    tickMs = 80,
  ): Array<{ jobStart: number; jobEnd: number }> {
    const meta = this.workOrder.versions[version];
    const chunkSec = this.workOrder.chunkSeconds;
    const scheduled: Array<{ jobStart: number; jobEnd: number }> = [];
    let lastScheduled = -1;
    const tickSec = tickMs / 1000;
    for (let head = jobStart; head < jobStart + lengthSec; head += tickSec) {
      const winFrom = head;
      const winTo = Math.min(head + SCHED_AHEAD_SEC, jobStart + lengthSec, meta.durationSec);
      const fStart = jobToFile(meta.segments, winFrom);
      if (fStart === null) continue; // 缺录区，由 gap 分支处理
      const firstChunk = chunkIndexAtFile(chunkSec, fStart);
      const fEnd = jobToFile(meta.segments, winTo) ?? fStart;
      const lastChunk = chunkIndexAtFile(chunkSec, Math.max(fEnd - 1e-6, fStart));
      for (let idx = firstChunk; idx <= lastChunk; idx++) {
        if (!this.store.getBuffer(version, idx)) continue;
        for (const slice of slicesForChunk(meta, idx, chunkSec)) {
          if (slice.jobEnd <= winFrom - 1e-6 || slice.jobStart >= winTo + 1e-6) continue;
          // 与生产 scheduleChunkSlices 共用同一裁剪函数（缺陷回归的关键）
          const clip = clipScheduledSlice(slice, idx, chunkSec, winFrom, winTo, lastScheduled);
          if (!clip) continue;
          scheduled.push({ jobStart: clip.playJobStart, jobEnd: clip.playJobEnd });
          lastScheduled = Math.max(lastScheduled, clip.playJobEnd);
        }
      }
    }
    return scheduled.sort((a, b) => a.jobStart - b.jobStart);
  }

  /** 计算已调度片段对 [from,to) 的覆盖率与最大静音空洞（秒），供测试断言 */
  static coverageGaps(
    intervals: Array<{ jobStart: number; jobEnd: number }>,
    from: number,
    to: number,
  ): { covered: number; maxHoleSec: number } {
    const merged = [...intervals].sort((a, b) => a.jobStart - b.jobStart);
    let covered = 0;
    let cursor = from;
    let maxHole = 0;
    for (const iv of merged) {
      const s = Math.max(iv.jobStart, from);
      const e = Math.min(iv.jobEnd, to);
      if (e <= s) continue;
      if (s > cursor) maxHole = Math.max(maxHole, s - cursor);
      const ns = Math.max(s, cursor);
      if (e > ns) {
        covered += e - ns;
        cursor = e;
      }
    }
    if (cursor < to) maxHole = Math.max(maxHole, to - cursor);
    return { covered, maxHoleSec: maxHole };
  }
}

/**
 * 把一个已录切片裁剪到调度窗口 [jobFrom,jobTo)，并扣除上一轮已排到 lastScheduledJob 的部分。
 * 生产调度与离线滚动复算共用，确保测试覆盖真实去重行为。
 * 返回 null 表示该切片在本窗口没有新样本可排。
 */
function clipScheduledSlice(
  slice: JobSlice,
  chunkIndex: number,
  chunkSeconds: number,
  jobFrom: number,
  jobTo: number,
  lastScheduledJob: number,
): { playJobStart: number; playJobEnd: number; srcOffsetSec: number; durSec: number } | null {
  // 裁剪而非整体丢弃：切片起点若已被上一轮排过，就从已排到的位置续排剩余部分，
  // 否则同一 2s 切片在 0.6s 的滚动窗口下只会播出第一小口，之后整段静音。
  const playJobStart = Math.max(slice.jobStart, jobFrom, lastScheduledJob + 1e-6);
  const playJobEnd = Math.min(slice.jobEnd, jobTo);
  if (playJobEnd - playJobStart <= 1e-4) return null;
  // buffer 帧以文件秒计；start(offset,duration) 的单位是 buffer 自身秒（重采样安全）
  const srcOffsetSec =
    playJobStart - slice.jobStart + (slice.fileStart - chunkIndex * chunkSeconds);
  return { playJobStart, playJobEnd, srcOffsetSec, durSec: playJobEnd - playJobStart };
}
