import {
  DAY_MS,
  type ActiveRefresh,
  type AvailabilityWindow,
  type DisplayRecord,
  type DispatchInput,
  type DispatchState,
  type JobState,
  type LayoutOverlap,
  type PageContent,
  type PhaseInfo,
  type RecordedOp,
  type Scenario,
  type ScriptStep,
  type SignConfig,
  type SignPhase,
  type SignSnapshot,
  type SimEvent,
  type SimSnapshot,
} from "./types";

/** 所有时间都锚定在 UTC 00:00，避免本地时区影响可重放性。 */
const DAY_ANCHOR = Date.UTC(2026, 11, 3, 0, 0, 0);

interface SimSignState {
  power: boolean;
  active: ActiveRefresh | null;
  displayed: PageContent;
  displayRecords: DisplayRecord[];
  jobs: JobState[];
  queue: string[];
  lastCompletedAt: number | null;
}

interface SimState {
  now: number;
  signs: Record<string, SimSignState>;
  dispatches: DispatchState[];
  dispatchSeq: number;
  opSeq: number;
  events: SimEvent[];
  ops: RecordedOp[];
  stepIndex: number;
  steps: ScriptStep[];
}

export interface EngineOptions {
  scenario: Scenario;
  configs: SignConfig[];
  /** 是否自动播放剧本；关闭后剧本步骤改为按操作日志驱动（用于重播/回查）。 */
  scripted?: boolean;
}

function clonePage(page: PageContent): PageContent {
  return { ...page };
}

function cloneJob(job: JobState): JobState {
  return { ...job, content: clonePage(job.content) };
}

function windowForDay(
  windows: AvailabilityWindow[],
  dayIndex: number,
): { start: number; end: number }[] {
  return windows.map((w) => ({
    start: DAY_ANCHOR + dayIndex * DAY_MS + w.start,
    end: DAY_ANCHOR + dayIndex * DAY_MS + w.end,
  }));
}

/** 当前时刻所在可用时段的剩余毫秒；不在时段内返回 null。 */
export function windowRemaining(
  windows: AvailabilityWindow[],
  at: number,
): number | null {
  const dayIndex = Math.floor((at - DAY_ANCHOR) / DAY_MS);
  for (const w of windowForDay(windows, dayIndex)) {
    if (at >= w.start && at < w.end) return w.end - at;
  }
  return null;
}

/** 严格晚于 at 的下一段可用时段起点。 */
export function nextWindowStart(
  windows: AvailabilityWindow[],
  at: number,
): number {
  const dayIndex = Math.floor((at - DAY_ANCHOR) / DAY_MS);
  for (let d = dayIndex; d <= dayIndex + 2; d++) {
    for (const w of windowForDay(windows, d)) {
      if (w.start > at) return w.start;
    }
  }
  return at + DAY_MS;
}

/** 完成一次刷新需要的时间；版面不同时还要加切换时间。 */
export function busyDuration(
  config: SignConfig,
  layoutChanged: boolean,
): number {
  return config.refreshMs + (layoutChanged ? config.layoutSwitchMs : 0);
}

export function computePhases(
  config: SignConfig,
  startedAt: number,
  previous: PageContent,
  next: PageContent,
): PhaseInfo {
  const layoutChanged = previous.layout !== next.layout;
  const writeStart = startedAt;
  const writeEnd = startedAt + config.refreshMs;
  return {
    writeStart,
    writeEnd,
    layoutStart: layoutChanged ? writeEnd : null,
    layoutEnd: layoutChanged ? writeEnd + config.layoutSwitchMs : null,
    layoutChanged,
    completesAt: layoutChanged ? writeEnd + config.layoutSwitchMs : writeEnd,
  };
}

function initialSignState(config: SignConfig, startAt: number): SimSignState {
  return {
    power: true,
    active: null,
    displayed: clonePage(config.initialPage),
    displayRecords: [
      {
        at: startAt,
        page: clonePage(config.initialPage),
        dispatchId: null,
        dispatchSeq: null,
        jobId: null,
        kind: "initial",
      },
    ],
    jobs: [],
    queue: [],
    lastCompletedAt: null,
  };
}

function event(
  at: number,
  kind: SimEvent["kind"],
  message: string,
  extra: Partial<SimEvent> = {},
): SimEvent {
  return { at, kind, message, ...extra };
}

export class SimEngine {
  private readonly configs: SignConfig[];
  readonly scenario: Scenario;
  private state: SimState;

  constructor(options: EngineOptions) {
    this.configs = options.configs;
    this.scenario = options.scenario;
    this.state = {
      now: options.scenario.startAt,
      signs: Object.fromEntries(
        options.configs.map((c) => [
          c.id,
          initialSignState(c, options.scenario.startAt),
        ]),
      ),
      dispatches: [],
      dispatchSeq: 0,
      opSeq: 0,
      events: [],
      ops: [],
      stepIndex: 0,
      steps: options.scripted === false
        ? []
        : options.scenario.steps.map(
        (s) =>
          (s.kind === "dispatch"
            ? { ...s, content: { ...s.content }, targets: [...s.targets] }
            : { ...s }) as ScriptStep,
      ),
    };
  }

  config(signId: string): SignConfig {
    const config = this.configs.find((c) => c.id === signId);
    if (!config) throw new Error(`未知门牌: ${signId}`);
    return config;
  }

  get now(): number {
    return this.state.now;
  }

  get startAt(): number {
    return this.scenario.startAt;
  }

  get endAt(): number {
    return this.scenario.startAt + this.scenario.durationMs;
  }

  get ops(): RecordedOp[] {
    return structuredClone(this.state.ops);
  }

  get pendingScriptSteps(): number {
    return this.state.steps.length - this.state.stepIndex;
  }

  snapshot(): SimSnapshot {
    return {
      now: this.state.now,
      startAt: this.scenario.startAt,
      signs: this.configs.map((c) => this.signSnapshot(c.id)),
      dispatches: this.state.dispatches.map((d) => structuredClone(d)),
      events: this.state.events.map((e) => ({ ...e })),
    };
  }

  private signSnapshot(signId: string): SignSnapshot {
    const config = this.config(signId);
    const sign = this.state.signs[signId];
    const active = sign.active;
    return {
      config: structuredClone(config),
      power: sign.power,
      active: active
        ? {
            jobId: active.job.id,
            dispatchId: active.job.dispatchId,
            dispatchSeq: active.job.dispatchSeq,
            content: clonePage(active.job.content),
            startedAt: active.startedAt,
            phases: { ...active.phases },
            previousPage: clonePage(active.previousPage),
          }
        : null,
      queue: this.liveQueue(sign).map(cloneJob),
      jobs: sign.jobs.map(cloneJob),
      displayed: clonePage(sign.displayed),
      displayRecords: sign.displayRecords.map((r) => ({
        ...r,
        page: clonePage(r.page),
      })),
      lastCompletedAt: sign.lastCompletedAt,
    };
  }

  private liveQueue(sign: SimSignState): JobState[] {
    return sign.queue
      .map((id) => sign.jobs.find((j) => j.id === id))
      .filter((j): j is JobState => !!j && j.status === "queued");
  }

  private job(sign: SimSignState, jobId: string): JobState | undefined {
    return sign.jobs.find((j) => j.id === jobId);
  }

  /** 发稿：同一份稿子投递给被选中的门牌。 */
  dispatch(
    input: DispatchInput,
    record: boolean | "script" = true,
  ): DispatchState {
    const targets = [...input.targets];
    if (targets.length === 0) throw new Error("发稿至少要选一块门牌");
    const ttlMs = Math.max(1000, input.ttlMs);
    const seq = ++this.state.dispatchSeq;
    const dispatch: DispatchState = {
      id: `D${seq}`,
      seq,
      content: clonePage(input.content),
      targets,
      sentAt: this.state.now,
      expiresAt: this.state.now + ttlMs,
      note: input.note ?? "",
    };
    this.state.dispatches.push(dispatch);

    for (const signId of targets) {
      this.state.signs[signId] = this.enqueueForSign(
        this.state.signs[signId],
        this.config(signId),
        dispatch,
      );
    }
    this.state.events.push(
      event(
        this.state.now,
        "dispatch",
        `发稿 #${seq}『${dispatch.content.title}』 → ${targets
          .map((id) => this.config(id).name)
          .join("、")}`,
      ),
    );

    if (record) {
      this.state.ops.push({
        seq: ++this.state.opSeq,
        at: this.state.now,
        kind: "dispatch",
        input: {
          content: clonePage(dispatch.content),
          targets,
          ttlMs,
          note: dispatch.note,
        },
        source: record === "script" ? "script" : "manual",
      });
    }
    this.settle();
    return dispatch;
  }

  private enqueueForSign(
    sign: SimSignState,
    config: SignConfig,
    dispatch: DispatchState,
  ): SimSignState {
    const job: JobState = {
      id: `${dispatch.id}:${config.id}`,
      dispatchId: dispatch.id,
      dispatchSeq: dispatch.seq,
      signId: config.id,
      content: clonePage(dispatch.content),
      enqueuedAt: this.state.now,
      expiresAt: dispatch.expiresAt,
      status: "queued",
      attempts: 0,
      startedAt: null,
      completedAt: null,
      expiredAt: null,
      abortedAt: null,
    };
    this.state.events.push(
      event(
        this.state.now,
        "dispatch",
        `「${config.name}」收到第 ${dispatch.seq} 版，有效期至 ${formatClock(
          job.expiresAt,
        )}`,
        { signId: config.id, dispatchId: dispatch.id, jobId: job.id },
      ),
    );
    return {
      ...sign,
      jobs: [...sign.jobs, job],
      queue: [...sign.queue, job.id],
    };
  }

  /** 断电 / 恢复供电。断电会丢弃正在刷的进度，旧页继续显示。 */
  setPower(
    signId: string,
    on: boolean,
    record: boolean | "script" = true,
  ): void {
    const sign = this.state.signs[signId];
    const config = this.config(signId);
    if (sign.power === on) return;
    const next: SimSignState = { ...sign, power: on };

    if (!on) {
      this.state.events.push(
        event(this.state.now, "power-off", `${config.name} 断电`, { signId }),
      );
      if (sign.active) {
        const job = sign.active.job;
        job.attempts += 1;
        job.abortedAt = this.state.now;
        job.startedAt = null;
        next.active = null;
        if (this.state.now < job.expiresAt) {
          job.status = "queued";
          next.queue = [job.id, ...sign.queue];
          this.state.events.push(
            event(
              this.state.now,
              "abort",
              `${config.name} 刷到一半断电，第 ${job.dispatchSeq} 版进度作废，等恢复后重刷（有效期至 ${formatClock(
                job.expiresAt,
              )}）`,
              { signId, jobId: job.id, dispatchId: job.dispatchId },
            ),
          );
        } else {
          job.status = "expired";
          job.expiredAt = this.state.now;
          this.state.events.push(
            event(
              this.state.now,
              "abort",
              `${config.name} 刷到一半断电，第 ${job.dispatchSeq} 版已过有效期，不再重刷`,
              { signId, jobId: job.id, dispatchId: job.dispatchId },
            ),
          );
        }
      }
    } else {
      this.state.events.push(
        event(this.state.now, "power-on", `${config.name} 恢复供电`, { signId }),
      );
    }

    this.state.signs[signId] = next;
    if (record) {
      this.state.ops.push({
        seq: ++this.state.opSeq,
        at: this.state.now,
        kind: "power",
        signId,
        on,
        source: record === "script" ? "script" : "manual",
      });
    }
    this.settle();
  }

  /** 推进虚拟时间到 target（绝对毫秒）。 */
  advanceTo(target: number): void {
    if (target < this.state.now) return;
    let safety = 0;
    while (true) {
      this.settle();
      const moment = this.nextMoment();
      if (!moment || moment.at > target) break;
      if (++safety > 500_000) throw new Error("模拟步进过多，配置疑似成环");
      this.state.now = moment.at;
      moment.apply();
    }
    this.state.now = target;
    this.settle();
  }

  private nextMoment(): { at: number; apply: () => void } | null {
    const candidates: {
      at: number;
      priority: number;
      order: number;
      apply: () => void;
    }[] = [];
    let order = 0;

    for (const config of this.configs) {
      const sign = this.state.signs[config.id];
      if (sign.active) {
        const jobId = sign.active.job.id;
        candidates.push({
          at: sign.active.phases.completesAt,
          priority: 0,
          order: order++,
          apply: () => this.completeRefresh(config.id, jobId),
        });
      } else if (sign.power) {
        const head = this.liveQueue(sign)[0];
        if (head) {
          // 可用时段开启时也要唤醒 settle，否则会错过窗口打开的瞬间
          const openAt = this.earliestStartTime(config, sign);
          if (openAt < Infinity && openAt > this.state.now) {
            candidates.push({
              at: openAt,
              priority: 2,
              order: order++,
              apply: () => this.settle(),
            });
          }
        }
      }
      for (const jobId of sign.queue) {
        const job = this.job(sign, jobId);
        if (!job || job.status !== "queued") continue;
        candidates.push({
          at: job.expiresAt,
          priority: 1,
          order: order++,
          apply: () => this.expireJob(config.id, jobId),
        });
      }
    }

    if (this.state.stepIndex < this.state.steps.length) {
      candidates.push({
        at: this.state.steps[this.state.stepIndex].at,
        priority: 3,
        order: order++,
        apply: () => this.applyNextStep(),
      });
    }

    let best: (typeof candidates)[number] | null = null;
    for (const c of candidates) {
      if (c.at < this.state.now) continue;
      if (
        !best ||
        c.at < best.at ||
        (c.at === best.at &&
          (c.priority < best.priority ||
            (c.priority === best.priority && c.order < best.order)))
      ) {
        best = c;
      }
    }
    return best ? { at: best.at, apply: best.apply } : null;
  }

  private applyNextStep(): void {
    const step = this.state.steps[this.state.stepIndex];
    this.state.stepIndex += 1;
    if (step.kind === "dispatch") {
      this.dispatch(
        {
          content: step.content,
          targets: step.targets,
          ttlMs: step.ttlMs,
          note: step.note,
        },
        "script",
      );
    } else {
      this.setPower(step.signId, step.on, "script");
    }
  }

  /**
   * 队首稿件最早能开始刷新的时刻：现在（若时段足够）或下一时段起点。
   */
  private earliestStartTime(config: SignConfig, sign: SimSignState): number {
    const head = this.liveQueue(sign)[0];
    if (!head) return Infinity;
    const duration = busyDuration(
      config,
      sign.displayed.layout !== head.content.layout,
    );
    const now = this.state.now;
    const remaining = windowRemaining(config.windows, now);
    if (remaining !== null && remaining >= duration) return now;
    return nextWindowStart(config.windows, now);
  }

  /**
   * 当前状态下立即可以发生的事：开始刷新、队列过期。
   * 可用时段决定能否开始，因此只在 settle 里判断。
   */
  private settle(): void {
    for (const config of this.configs) {
      const sign = this.state.signs[config.id];
      if (sign.active) continue;
      this.cleanQueueHead(config.id);
      if (!sign.power) continue;
      const head = this.liveQueue(sign)[0];
      if (!head) continue;
      if (this.state.now >= head.expiresAt) {
        this.expireJob(config.id, head.id);
        continue;
      }
      const duration = busyDuration(
        config,
        sign.displayed.layout !== head.content.layout,
      );
      const remaining = windowRemaining(config.windows, this.state.now);
      if (remaining === null || remaining < duration) continue;
      this.startRefresh(config.id, head);
    }
  }

  private cleanQueueHead(signId: string): void {
    const sign = this.state.signs[signId];
    let queue = sign.queue;
    while (queue.length > 0) {
      const job = this.job(sign, queue[0]);
      if (!job || job.status !== "queued") {
        queue = queue.slice(1);
        continue;
      }
      if (this.state.now >= job.expiresAt) {
        this.expireJob(signId, job.id);
        queue = this.state.signs[signId].queue;
        continue;
      }
      break;
    }
    if (queue !== sign.queue) {
      this.state.signs[signId] = { ...sign, queue };
    }
  }

  private expireJob(signId: string, jobId: string): void {
    const sign = this.state.signs[signId];
    const job = this.job(sign, jobId);
    if (!job || (job.status !== "queued" && job.status !== "refreshing")) return;
    const config = this.config(signId);
    job.status = "expired";
    job.expiredAt = this.state.now;
    this.state.signs[signId] = {
      ...sign,
      queue: sign.queue.filter((id) => id !== jobId),
    };
    this.state.events.push(
      event(
        this.state.now,
        "expire",
        `${config.name} 的第 ${job.dispatchSeq} 版在有效期内未轮到，已过期`,
        { signId, jobId, dispatchId: job.dispatchId },
      ),
    );
  }

  private startRefresh(signId: string, job: JobState): void {
    const config = this.config(signId);
    const sign = this.state.signs[signId];
    const phases = computePhases(
      config,
      this.state.now,
      sign.displayed,
      job.content,
    );
    job.status = "refreshing";
    job.startedAt = this.state.now;
    this.state.signs[signId] = {
      ...sign,
      queue: sign.queue.filter((id) => id !== job.id),
      active: {
        job,
        startedAt: this.state.now,
        phases,
        previousPage: clonePage(sign.displayed),
      },
    };
    this.state.events.push(
      event(
        this.state.now,
        "start",
        `${config.name} 开始刷第 ${job.dispatchSeq} 版${
          job.attempts > 0 ? `（断电后第 ${job.attempts + 1} 次尝试）` : ""
        }`,
        { signId, jobId: job.id, dispatchId: job.dispatchId },
      ),
    );
    this.announceLayoutOverlap(signId, phases);
  }

  private announceLayoutOverlap(signId: string, phases: PhaseInfo): void {
    if (phases.layoutStart === null || phases.layoutEnd === null) return;
    for (const config of this.configs) {
      if (config.id === signId) continue;
      const active = this.state.signs[config.id].active;
      if (!active) continue;
      const p = active.phases;
      if (p.layoutStart === null || p.layoutEnd === null) continue;
      const start = Math.max(phases.layoutStart, p.layoutStart);
      const end = Math.min(phases.layoutEnd, p.layoutEnd);
      if (start >= end) continue;
      this.state.events.push(
        event(
          start,
          "overlap",
          `${this.config(signId).name} 与 ${config.name} 的版面切换 ${formatClock(
            start,
          )}–${formatClock(end)} 重叠`,
          {
            signId,
            aSignId: signId,
            bSignId: config.id,
            endAt: end,
            jobId: active.job.id,
          },
        ),
      );
    }
  }

  private completeRefresh(signId: string, jobId: string): void {
    const sign = this.state.signs[signId];
    const active = sign.active;
    if (!active || active.job.id !== jobId) return;
    if (!sign.power) {
      this.state.events.push(
        event(
          this.state.now,
          "abort",
          `${this.config(signId).name} 刷新完成时已断电，结果作废`,
          { signId, jobId },
        ),
      );
      sign.active = null;
      return;
    }
    const job = active.job;
    const config = this.config(signId);
    job.status = "done";
    job.completedAt = this.state.now;
    this.state.signs[signId] = {
      ...sign,
      active: null,
      displayed: clonePage(job.content),
      lastCompletedAt: this.state.now,
      displayRecords: [
        ...sign.displayRecords,
        {
          at: this.state.now,
          page: clonePage(job.content),
          dispatchId: job.dispatchId,
          dispatchSeq: job.dispatchSeq,
          jobId: job.id,
          kind: "refresh",
        },
      ],
    };
    this.state.events.push(
      event(
        this.state.now,
        "complete",
        `${config.name} 已换完第 ${job.dispatchSeq} 版『${job.content.title}』`,
        { signId, jobId, dispatchId: job.dispatchId },
      ),
    );
    this.settle();
  }

  /** 从起点重放给定操作直到 target，返回快照。用于"重新播放"和时刻回查。 */
  static replay(
    scenario: Scenario,
    configs: SignConfig[],
    ops: RecordedOp[],
    target: number,
  ): SimSnapshot {
    // 操作日志里已经包含剧本步骤与手动操作，因此不再启用剧本自动播放
    const engine = new SimEngine({ scenario, configs, scripted: false });
    for (const op of ops) {
      if (op.at > target) break;
      if (op.at < engine.state.now) continue;
      engine.advanceTo(op.at);
      engine.applyRecordedOp(op);
    }
    engine.advanceTo(target);
    return engine.snapshot();
  }

  private applyRecordedOp(op: RecordedOp): void {
    if (op.kind === "dispatch") {
      this.dispatch(op.input, op.source === "script" ? "script" : true);
    } else {
      this.setPower(op.signId, op.on, op.source === "script" ? "script" : true);
    }
  }
}

export function formatClock(at: number): string {
  const d = new Date(at);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m === 0) return `${s} 秒`;
  return s === 0 ? `${m} 分钟` : `${m} 分 ${s} 秒`;
}

export function deriveSignPhase(sign: SignSnapshot): SignPhase {
  if (!sign.power) return sign.queue.length > 0 ? "waiting-power" : "offline";
  if (sign.active) return "refreshing";
  if (sign.queue.length > 0) return "queued";
  if (sign.lastCompletedAt !== null) return "done";
  return "standby";
}

/** 汇总所有发生过的版面切换区间（来自事件，已去重）。 */
export function findLayoutOverlaps(snapshot: SimSnapshot): LayoutOverlap[] {
  return snapshot.events
    .filter((e) => e.kind === "overlap" && e.aSignId && e.bSignId)
    .map((e) => ({
      aSignId: e.aSignId!,
      bSignId: e.bSignId!,
      start: e.at,
      end: e.endAt ?? e.at,
    }));
}

export interface NotShownReason {
  signId: string;
  dispatchId: string;
  dispatchSeq: number;
  status: JobState["status"];
  reason: string;
  detail: string;
}

/** 解释某块牌子此刻为何还没显示某次发稿。 */
export function explainJobsAt(
  snapshot: SimSnapshot,
  signId: string,
): NotShownReason[] {
  const sign = snapshot.signs.find((s) => s.config.id === signId);
  if (!sign) return [];
  const out: NotShownReason[] = [];
  for (const job of sign.jobs) {
    if (job.enqueuedAt > snapshot.now) continue;
    const base = {
      signId,
      dispatchId: job.dispatchId,
      dispatchSeq: job.dispatchSeq,
      status: job.status,
    };
    if (job.status === "done") {
      const later = sign.jobs.find(
        (j) =>
          j.status === "done" &&
          (j.completedAt ?? 0) > (job.completedAt ?? 0),
      );
      out.push({
        ...base,
        reason: later ? "已显示（被后续覆盖）" : "已显示",
        detail: later
          ? `在 ${formatClock(job.completedAt!)} 换完，后来被第 ${
              later.dispatchSeq
            } 版替换`
          : `在 ${formatClock(job.completedAt!)} 换完，当前画面就是第 ${
              job.dispatchSeq
            } 版`,
      });
      continue;
    }
    if (job.status === "refreshing") {
      const active = sign.active;
      const end = active ? active.phases.completesAt : snapshot.now;
      out.push({
        ...base,
        reason: "刷新中，尚未显示",
        detail: `预计 ${formatClock(end)} 换完，剩余 ${formatDuration(
          Math.max(0, end - snapshot.now),
        )}`,
      });
      continue;
    }
    if (job.status === "expired") {
      out.push({
        ...base,
        reason: "未显示（已过期）",
        detail: `有效期至 ${formatClock(job.expiresAt)}，截至 ${formatClock(
          job.expiredAt ?? snapshot.now,
        )} 仍未轮到刷新`,
      });
      continue;
    }
    const reasons: string[] = [];
    if (!sign.power) reasons.push("门牌断电，等恢复供电");
    if (sign.active) {
      reasons.push(`正在刷第 ${sign.active.dispatchSeq} 版，刷新通道被占用`);
    }
    const index = sign.queue.findIndex((j) => j.id === job.id);
    if (index > 0) reasons.push(`前面还有 ${index} 份要刷`);
    if (sign.power && !sign.active) {
      const config = sign.config;
      const remaining = windowRemaining(config.windows, snapshot.now);
      if (remaining === null) {
        reasons.push(
          `不在可用时段，下一时段 ${formatClock(
            nextWindowStart(config.windows, snapshot.now),
          )} 才开始`,
        );
      } else {
        const duration = busyDuration(
          config,
          sign.displayed.layout !== job.content.layout,
        );
        if (remaining < duration) {
          reasons.push(
            `本时段只剩 ${formatDuration(
              remaining,
            )}，不足完成 ${formatDuration(duration)}的刷新，要等下一时段`,
          );
        }
      }
    }
    if (job.attempts > 0) reasons.push(`曾因断电中断 ${job.attempts} 次`);
    out.push({
      ...base,
      reason: "尚未显示",
      detail: reasons.length > 0 ? reasons.join("；") : "等待刷新调度",
    });
  }
  return out;
}
