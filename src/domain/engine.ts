import { DEFAULT_CLOCK } from './types'
import { diffScripts } from './diff'
import type {
  AdvanceMode,
  AuditEntry,
  ClockConfig,
  EventType,
  RehearsalEvent,
  RehearsalReport,
  RehearsalStatus,
  RevisionDiff,
  RewindAuditEntry,
  Script,
  Segment,
  SegmentField,
  SegmentReportRow,
} from './types'

export interface RehearsalTimelineItem {
  segment: Segment
  speakerName: string
  index: number
  /** Planned duration of this paragraph in ms. */
  plannedMs: number
  /** Planned start offset of this paragraph in ms. */
  plannedStartMs: number
}

export interface RehearsalSnapshot {
  status: RehearsalStatus
  script: Script
  currentIndex: number
  currentSegmentId: string | null
  /** Total rehearsal time actually spent, summed across paragraphs. */
  totalElapsedMs: number
  ignoredClockMs: number
  countedJumpMs: number
  mode: AdvanceMode
  timeline: RehearsalTimelineItem[]
  events: RehearsalEvent[]
  segmentSpentMs: Record<string, number>
  visits: Record<string, number>
  skips: Record<string, number>
  rewinds: Record<string, number>
  autoAdvances: Record<string, number>
  manualConfirms: Record<string, number>
  skipAudit: AuditEntry[]
  rewindAudit: RewindAuditEntry[]
  endedAtMs: number | null
  endedSegmentId?: string | null
  savedAtWallMs: number
}

export interface RehearsalEngineOptions {
  script: Script
  clock?: ClockConfig
  status?: RehearsalStatus
  currentIndex?: number
  segmentSpentMs?: Record<string, number>
  visits?: Record<string, number>
  skips?: Record<string, number>
  rewinds?: Record<string, number>
  autoAdvances?: Record<string, number>
  manualConfirms?: Record<string, number>
  skipAudit?: AuditEntry[]
  rewindAudit?: RewindAuditEntry[]
  events?: RehearsalEvent[]
  ignoredClockMs?: number
  countedJumpMs?: number
  endedAtMs?: number | null
  endedSegmentId?: string | null
  lastTickAtWallMs?: number | null
}

export interface AdvanceResult {
  ok: boolean
  event: RehearsalEvent | null
  reason?: string
}

export interface RevisionApplyResult {
  ok: boolean
  event: RehearsalEvent | null
  canContinue: boolean
  diff: RevisionDiff
  /** Segment index after applying the revision. */
  index: number
  previousRevision: number
  reason?: string
}

const round = (n: number): number => Math.max(0, Math.round(n))

/** Sum planned ms of a slice of segments. */
export function plannedMsOf(segments: Segment[]): number {
  return segments.reduce((total, s) => total + Math.max(0, s.estimatedSeconds) * 1000, 0)
}

/**
 * The rehearsal engine owns every piece of timing arithmetic and records each
 * navigation decision so the end report can be audited.
 *
 * Time model
 * ----------
 * `segmentSpentMs[id]` is rehearsal time attributed to each paragraph.
 * `totalElapsedMs` is simply the sum of those values, so the accumulated clock
 * and the per-segment remaining time can never drift apart:
 *
 *   totalElapsedMs      = Σ segmentSpentMs[*]
 *   currentRemainingMs  = max(0, estimate(current) − segmentSpentMs[current])
 *
 * Only `tick()` moves time forward, and only while status === 'running'.
 *
 * Clock modes
 * -----------
 * `steady` (default) clamps each tick to `maxFrameMs`, so a browser tab that
 * was hidden for ten minutes does not credit ten minutes to the paragraph.
 * The excess is reported as `ignoredClockMs`. `wall` accepts the whole gap but
 * records it in `countedJumpMs`. Either way the jump is written to the event
 * log as `clock-jump`, so the report explains where the time went.
 */
export class RehearsalEngine {
  script: Script
  clock: ClockConfig
  status: RehearsalStatus
  currentIndex: number
  timeline: RehearsalTimelineItem[] = []
  events: RehearsalEvent[] = []
  segmentSpentMs: Record<string, number> = {}
  visits: Record<string, number> = {}
  skips: Record<string, number> = {}
  rewinds: Record<string, number> = {}
  autoAdvances: Record<string, number> = {}
  manualConfirms: Record<string, number> = {}
  skipAudit: AuditEntry[] = []
  rewindAudit: RewindAuditEntry[] = []
  ignoredClockMs = 0
  countedJumpMs = 0
  endedAtMs: number | null = null
  /** Segment that was on the prompter when the rehearsal ended. */
  endedSegmentId: string | null = null
  savedAtWallMs = 0
  lastTickIgnored = false
  lastTickJumpMs = 0

  private seq = 0
  private lastTickAtWallMs: number | null = null

  constructor(options: RehearsalEngineOptions) {
    this.script = cloneScript(options.script)
    this.clock = { ...DEFAULT_CLOCK, ...(options.clock ?? {}) }
    this.status = options.status ?? 'idle'
    this.currentIndex = clampIndex(options.currentIndex ?? 0, this.script.segments.length)
    this.segmentSpentMs = { ...(options.segmentSpentMs ?? {}) }
    this.visits = { ...(options.visits ?? {}) }
    this.skips = { ...(options.skips ?? {}) }
    this.rewinds = { ...(options.rewinds ?? {}) }
    this.autoAdvances = { ...(options.autoAdvances ?? {}) }
    this.manualConfirms = { ...(options.manualConfirms ?? {}) }
    this.skipAudit = [...(options.skipAudit ?? [])]
    this.rewindAudit = [...(options.rewindAudit ?? [])]
    this.events = [...(options.events ?? [])]
    this.ignoredClockMs = options.ignoredClockMs ?? 0
    this.countedJumpMs = options.countedJumpMs ?? 0
    this.endedAtMs = options.endedAtMs ?? null
    this.endedSegmentId = options.endedSegmentId ?? null
    this.lastTickAtWallMs = options.lastTickAtWallMs ?? null
    this.savedAtWallMs = Date.now()
    // Continue event sequence after the highest restored seq.
    this.seq = this.events.reduce((max, e) => Math.max(max, e.seq), 0)
    this.rebuildTimeline()
  }

  /* ------------------------------------------------------------------ */
  /* Reads                                                               */
  /* ------------------------------------------------------------------ */

  get currentSegment(): Segment | null {
    return this.script.segments[this.currentIndex] ?? null
  }

  currentSegmentId(): string | null {
    return this.currentSegment?.id ?? null
  }

  get mode(): AdvanceMode {
    return this.currentSegment?.advance ?? 'manual'
  }

  speakerName(speakerId: string): string {
    return this.script.speakers.find((s) => s.id === speakerId)?.name ?? speakerId
  }

  get plannedMs(): number {
    return plannedMsOf(this.script.segments)
  }

  /** Planned ms of paragraphs strictly before the current one. */
  get plannedBeforeCurrentMs(): number {
    return plannedMsOf(this.script.segments.slice(0, this.currentIndex))
  }

  get currentSpentMs(): number {
    const id = this.currentSegmentId()
    return id ? (this.segmentSpentMs[id] ?? 0) : 0
  }

  /** Remaining planned time in the current paragraph, floored at 0. */
  get currentRemainingMs(): number {
    const segment = this.currentSegment
    if (!segment) return 0
    return Math.max(0, segment.estimatedSeconds * 1000 - this.currentSpentMs)
  }

  /** Planned time from the current paragraph to the end, minus current spend. */
  get remainingPlannedMs(): number {
    const fromCurrent = plannedMsOf(this.script.segments.slice(this.currentIndex))
    return Math.max(0, fromCurrent - this.currentSpentMs)
  }

  /** Total accumulated rehearsal time — always Σ segmentSpentMs. */
  get totalElapsedMs(): number {
    return Object.values(this.segmentSpentMs).reduce((total, v) => total + Math.max(0, v), 0)
  }

  get overrunMs(): number {
    return Math.max(0, this.totalElapsedMs - this.plannedMs)
  }

  private isPlannedSkip(segment: Segment | null): boolean {
    return segment?.advance === 'skip'
  }

  /** Skip any leading 计划跳过 paragraphs from an index. */
  private nextPlayableIndex(from: number): number {
    let i = from
    while (i < this.script.segments.length && this.isPlannedSkip(this.script.segments[i])) i++
    return i
  }

  private rebuildTimeline(): void {
    let cursor = 0
    this.timeline = this.script.segments.map((segment, index) => {
      const plannedMs = Math.max(0, segment.estimatedSeconds) * 1000
      const item: RehearsalTimelineItem = {
        segment,
        speakerName: this.speakerName(segment.speakerId),
        index,
        plannedMs,
        plannedStartMs: cursor,
      }
      cursor += plannedMs
      return item
    })
  }

  /* ------------------------------------------------------------------ */
  /* Lifecycle                                                           */
  /* ------------------------------------------------------------------ */

  start(nowWallMs = Date.now()): AdvanceResult {
    if (this.status === 'running') return { ok: false, event: null, reason: '排练已在进行' }
    if (this.status === 'ended') return { ok: false, event: null, reason: '本轮排练已结束' }
    this.status = 'running'
    this.lastTickAtWallMs = nowWallMs
    this.savedAtWallMs = nowWallMs
    this.markVisit()
    const event = this.record('start', this.totalElapsedMs, { segmentId: this.currentSegmentId() ?? undefined })
    return { ok: true, event }
  }

  pause(nowWallMs = Date.now()): AdvanceResult {
    if (this.status !== 'running') return { ok: false, event: null, reason: '当前不在运行中' }
    this.tick(nowWallMs)
    this.status = 'paused'
    this.lastTickAtWallMs = null
    this.savedAtWallMs = nowWallMs
    const event = this.record('pause', this.totalElapsedMs)
    return { ok: true, event }
  }

  resume(nowWallMs = Date.now()): AdvanceResult {
    if (this.status !== 'paused') return { ok: false, event: null, reason: '当前不在暂停中' }
    this.status = 'running'
    this.lastTickAtWallMs = nowWallMs
    this.savedAtWallMs = nowWallMs
    const event = this.record('resume', this.totalElapsedMs)
    return { ok: true, event }
  }

  end(nowWallMs = Date.now()): AdvanceResult {
    if (this.status === 'running') this.tick(nowWallMs)
    this.status = 'ended'
    this.endedAtMs = this.totalElapsedMs
    this.endedSegmentId = this.currentSegmentId()
    this.lastTickAtWallMs = null
    this.savedAtWallMs = nowWallMs
    const event = this.record('end', this.totalElapsedMs)
    return { ok: true, event }
  }

  /* ------------------------------------------------------------------ */
  /* Clock                                                               */
  /* ------------------------------------------------------------------ */

  tick(nowWallMs: number): { acceptedMs: number; ignoredMs: number; jump: boolean } {
    if (this.status !== 'running') {
      this.lastTickAtWallMs = nowWallMs
      return { acceptedMs: 0, ignoredMs: 0, jump: false }
    }
    if (this.lastTickAtWallMs === null) {
      this.lastTickAtWallMs = nowWallMs
      return { acceptedMs: 0, ignoredMs: 0, jump: false }
    }
    const delta = nowWallMs - this.lastTickAtWallMs
    this.lastTickAtWallMs = nowWallMs
    if (delta <= 0) return { acceptedMs: 0, ignoredMs: 0, jump: false }

    let accepted = delta
    let ignored = 0
    let jump = false
    if (delta > this.clock.jumpThresholdMs) {
      jump = true
      if (this.clock.mode === 'steady') {
        accepted = Math.min(delta, this.clock.maxFrameMs)
        ignored = delta - accepted
      } else {
        this.countedJumpMs += delta
      }
    } else if (delta > this.clock.maxFrameMs && this.clock.mode === 'steady') {
      accepted = this.clock.maxFrameMs
      ignored = delta - accepted
    }

    const id = this.currentSegmentId()
    if (id) this.segmentSpentMs[id] = (this.segmentSpentMs[id] ?? 0) + accepted
    if (ignored > 0) this.ignoredClockMs += ignored
    this.lastTickIgnored = ignored > 0
    this.lastTickJumpMs = delta
    if (jump) {
      this.record('clock-jump', this.totalElapsedMs, {
        segmentId: id ?? undefined,
        note: `墙钟跳变 ${Math.round(delta / 1000)}s，按${
          this.clock.mode === 'steady' ? '排练时钟' : '墙钟'
        }记入 ${Math.round(accepted / 1000)}s${ignored ? `，忽略 ${Math.round(ignored / 1000)}s` : ''}`,
      })
    }
    return { acceptedMs: accepted, ignoredMs: ignored, jump }
  }

  /* ------------------------------------------------------------------ */
  /* Navigation                                                          */
  /* ------------------------------------------------------------------ */

  /** Manual confirmation for either auto or wait-for-confirm paragraphs. */
  confirm(nowWallMs = Date.now()): AdvanceResult {
    if (this.status === 'idle') return { ok: false, event: null, reason: '请先开始排练' }
    if (this.status === 'ended') return { ok: false, event: null, reason: '本轮排练已结束' }
    const segment = this.currentSegment
    if (!segment) return { ok: false, event: null, reason: '没有当前段落' }
    if (this.status === 'running') this.tick(nowWallMs)
    this.manualConfirms[segment.id] = (this.manualConfirms[segment.id] ?? 0) + 1
    return this.moveTo(this.currentIndex + 1, 'advance', { confirmSource: 'manual' }, nowWallMs)
  }

  /** Auto advance is only valid for 接着播 paragraphs. */
  autoAdvance(nowWallMs = Date.now()): AdvanceResult {
    if (this.status !== 'running') return { ok: false, event: null, reason: '当前不在运行中' }
    const segment = this.currentSegment
    if (!segment) return { ok: false, event: null, reason: '没有当前段落' }
    if (segment.advance !== 'auto') return { ok: false, event: null, reason: '当前段落不自动推进' }
    this.autoAdvances[segment.id] = (this.autoAdvances[segment.id] ?? 0) + 1
    return this.moveTo(this.currentIndex + 1, 'auto-advance', { confirmSource: 'auto' }, nowWallMs)
  }

  /** Skip leading planned-skip paragraphs and land on the next playable one. */
  advanceOverPlannedSkips(nowWallMs = Date.now()): AdvanceResult {
    const next = this.nextPlayableIndex(this.currentIndex)
    if (next === this.currentIndex) return { ok: false, event: null, reason: '当前段落不是计划跳过' }
    const from = this.currentSegment
    if (from) {
      // Mark every planned-skip paragraph we pass over, not just the current one.
      for (let i = this.currentIndex; i < next; i++) {
        const skipped = this.script.segments[i]
        this.skips[skipped.id] = (this.skips[skipped.id] ?? 0) + 1
      }
      this.skipAudit.push({
        atMs: this.totalElapsedMs,
        segmentId: from.id,
        title: from.title,
        reason: 'skip',
        detail: `按稿面标记跳过“${from.title}”`,
      })
    }
    return this.moveTo(next, 'skip', { planned: true }, nowWallMs)
  }

  skipSegment(nowWallMs = Date.now()): AdvanceResult {
    if (this.status === 'idle') return { ok: false, event: null, reason: '请先开始排练' }
    if (this.status === 'ended') return { ok: false, event: null, reason: '本轮排练已结束' }
    const segment = this.currentSegment
    if (!segment) return { ok: false, event: null, reason: '没有当前段落' }
    if (this.status === 'running') this.tick(nowWallMs)
    this.skips[segment.id] = (this.skips[segment.id] ?? 0) + 1
    this.skipAudit.push({
      atMs: this.totalElapsedMs,
      segmentId: segment.id,
      title: segment.title,
      reason: 'skip',
      detail: `跳过“${segment.title}”（第 ${this.currentIndex + 1} 段），实际 ${fmt(
        this.segmentSpentMs[segment.id] ?? 0,
      )} / 计划 ${segment.estimatedSeconds}s`,
    })
    return this.moveTo(this.currentIndex + 1, 'skip', {}, nowWallMs)
  }

  rewindSegment(nowWallMs = Date.now()): AdvanceResult {
    if (this.currentIndex <= 0) return { ok: false, event: null, reason: '已经是第一段' }
    if (this.status === 'ended') return { ok: false, event: null, reason: '本轮排练已结束' }
    const from = this.currentSegment
    if (!from) return { ok: false, event: null, reason: '没有当前段落' }
    if (this.status === 'running') this.tick(nowWallMs)
    const target = this.currentIndex - 1
    const to = this.script.segments[target]
    this.rewinds[from.id] = (this.rewinds[from.id] ?? 0) + 1
    this.rewindAudit.push({
      atMs: this.totalElapsedMs,
      fromSegmentId: from.id,
      fromTitle: from.title,
      toSegmentId: to.id,
      toTitle: to.title,
    })
    return this.moveTo(target, 'rewind', {}, nowWallMs)
  }

  jumpToSpeaker(speakerId: string, nowWallMs = Date.now()): AdvanceResult {
    const target = this.script.segments.findIndex((s) => s.speakerId === speakerId)
    if (target === -1) return { ok: false, event: null, reason: '该讲者没有段落' }
    return this.jumpToIndex(
      target,
      'jump-speaker',
      `跳到讲者 ${this.speakerName(speakerId)} 的段落“${this.script.segments[target].title}”`,
      nowWallMs,
    )
  }

  /** Jump to the next speaker in appearance order, skipping the rest of the current one. */
  jumpToNextSpeaker(nowWallMs = Date.now()): AdvanceResult {
    const currentSpeakerId = this.currentSegment?.speakerId ?? null
    const order: string[] = []
    for (const s of this.script.segments) if (!order.includes(s.speakerId)) order.push(s.speakerId)
    const currentPos = currentSpeakerId ? order.indexOf(currentSpeakerId) : -1
    const nextSpeakerId = order[(currentPos + 1) % Math.max(1, order.length)]
    if (!nextSpeakerId) return { ok: false, event: null, reason: '没有其他讲者' }
    // If we are wrapping to the same speaker, go to their next paragraph instead.
    if (nextSpeakerId === currentSpeakerId) {
      return this.moveTo(this.currentIndex + 1, 'jump-speaker', {}, nowWallMs)
    }
    const target = this.script.segments.findIndex((s) => s.speakerId === nextSpeakerId)
    return this.jumpToIndex(
      target,
      'jump-speaker',
      `跳到下一位讲者 ${this.speakerName(nextSpeakerId)} 的首段“${this.script.segments[target].title}”`,
      nowWallMs,
    )
  }

  jumpToSegment(segmentId: string, nowWallMs = Date.now()): AdvanceResult {
    const target = this.script.segments.findIndex((s) => s.id === segmentId)
    if (target === -1) return { ok: false, event: null, reason: '段落不存在' }
    return this.jumpToIndex(
      target,
      'jump-segment',
      `跳到段落“${this.script.segments[target].title}”`,
      nowWallMs,
    )
  }

  private jumpToIndex(index: number, type: EventType, note: string, nowWallMs: number): AdvanceResult {
    if (this.status === 'idle') return { ok: false, event: null, reason: '请先开始排练' }
    if (this.status === 'ended') return { ok: false, event: null, reason: '本轮排练已结束' }
    if (this.status === 'running') this.tick(nowWallMs)
    const from = this.currentSegment
    if (from) {
      this.skipAudit.push({
        atMs: this.totalElapsedMs,
        segmentId: from.id,
        title: from.title,
        reason: type === 'jump-speaker' ? 'jump-speaker' : 'jump-segment',
        detail: `从“${from.title}”${note}`,
      })
    }
    return this.moveTo(index, type, {}, nowWallMs)
  }

  /**
   * Switch to a new revision. Spent times are keyed by segment id so they
   * survive the swap; the playhead stays on the current paragraph when the
   * caller decides it may continue, otherwise it lands on the fallback the
   * diff proposes. Running/paused state is preserved but the wall-clock anchor
   * is re-based so the edit dialog does not eat rehearsal time.
   */
  applyRevision(next: Script, canContinue = true, nowWallMs = Date.now()): RevisionApplyResult {
    const previous = this.script
    const currentId = this.currentSegmentId()
    const diff = diffScripts(previous, next, currentId)
    // Do not tick across the edit gap: the editor may have been open for
    // minutes, and that wall time belongs to the editor, not the rehearsal.
    // The caller's animation loop has already fed every real frame in.

    this.script = cloneScript(next)
    this.rebuildTimeline()

    let targetId: string | null = null
    if (diff.current && diff.current.canContinue && canContinue) {
      targetId = diff.current.id
    } else if (diff.current?.fallbackSegmentId) {
      targetId = diff.current.fallbackSegmentId
    }
    const idx = targetId ? this.script.segments.findIndex((s) => s.id === targetId) : -1
    const nextIndex = idx >= 0 ? idx : Math.min(this.currentIndex, Math.max(0, this.script.segments.length - 1))
    const moved = nextIndex !== this.currentIndex
    this.currentIndex = nextIndex
    if (moved) this.markVisit()
    this.lastTickAtWallMs = this.status === 'running' ? nowWallMs : null
    this.savedAtWallMs = nowWallMs

    const event = this.record('revision', this.totalElapsedMs, {
      segmentId: targetId ?? undefined,
      note: `第 ${previous.revision} → ${next.revision} 版：${diff.summary}`,
    })
    return {
      ok: true,
      event,
      canContinue: diff.canContinue,
      diff,
      index: nextIndex,
      previousRevision: previous.revision,
    }
  }

  /* ------------------------------------------------------------------ */
  /* Accounting internals                                                */
  /* ------------------------------------------------------------------ */

  private markVisit(): void {
    const id = this.currentSegmentId()
    if (id) this.visits[id] = (this.visits[id] ?? 0) + 1
  }

  private moveTo(
    index: number,
    type: EventType,
    opts: { confirmSource?: 'auto' | 'manual'; planned?: boolean },
    nowWallMs: number,
  ): AdvanceResult {
    const fromIndex = this.currentIndex
    const fromSegment = this.currentSegment

    if (index >= this.script.segments.length) {
      this.status = 'ended'
      this.endedAtMs = this.totalElapsedMs
      this.endedSegmentId = fromSegment?.id ?? null
      this.lastTickAtWallMs = null
      this.savedAtWallMs = nowWallMs
      const event = this.record(type, this.totalElapsedMs, {
        fromIndex,
        toIndex: fromIndex,
        segmentId: fromSegment?.id,
        note: '已到讲稿末尾',
      })
      return { ok: true, event }
    }

    const targetIndex = Math.max(0, index)
    const target = this.script.segments[targetIndex]
    this.currentIndex = targetIndex
    this.markVisit()
    this.lastTickAtWallMs = this.status === 'running' ? nowWallMs : this.lastTickAtWallMs
    this.savedAtWallMs = nowWallMs
    const event = this.record(type, this.totalElapsedMs, {
      fromIndex,
      toIndex: targetIndex,
      segmentId: fromSegment?.id,
      segmentIds: target ? [target.id] : undefined,
      note: opts.confirmSource
        ? opts.confirmSource === 'auto'
          ? '到点自动推进'
          : '手动确认推进'
        : undefined,
    })
    return { ok: true, event }
  }

  private record(
    type: EventType,
    atMs: number,
    extra: Partial<RehearsalEvent> = {},
  ): RehearsalEvent {
    const event: RehearsalEvent = {
      seq: ++this.seq,
      type,
      atMs: round(atMs),
      ...extra,
    }
    this.events.push(event)
    return event
  }

  /* ------------------------------------------------------------------ */
  /* Report                                                              */
  /* ------------------------------------------------------------------ */

  buildReport(nowWallMs = Date.now()): RehearsalReport {
    const isEnded = this.status === 'ended'
    const rows: SegmentReportRow[] = this.script.segments.map((segment, index) => {
      const isCurrent = index === this.currentIndex && !isEnded
      const actualMs = this.segmentSpentMs[segment.id] ?? 0
      const visits = this.visits[segment.id] ?? 0
      const skips = this.skips[segment.id] ?? 0
      const rewinds = this.rewinds[segment.id] ?? 0
      const autoAdvances = this.autoAdvances[segment.id] ?? 0
      const manualConfirms = this.manualConfirms[segment.id] ?? 0
      const plannedMs = segment.estimatedSeconds * 1000
      let outcome: SegmentReportRow['outcome']
      if (isCurrent && this.status !== 'idle') outcome = 'in-progress'
      else if (segment.advance === 'skip' && (skips > 0 || visits === 0)) outcome = 'omitted'
      else if (visits === 0) outcome = 'not-visited'
      else if (skips > 0 && actualMs < plannedMs * 0.5) outcome = 'skipped'
      else if (manualConfirms > 0) outcome = 'confirmed'
      else if (autoAdvances > 0) outcome = 'auto'
      else if (rewinds > 0) outcome = 'rewound'
      else if (isEnded && this.endedSegmentId === segment.id) outcome = 'ended'
      else outcome = 'jumped'
      return {
        index,
        id: segment.id,
        title: segment.title,
        cue: segment.cue,
        speakerId: segment.speakerId,
        speakerName: this.speakerName(segment.speakerId),
        advance: segment.advance,
        plannedMs,
        actualMs,
        deltaMs: actualMs - plannedMs,
        visits,
        skips,
        rewinds,
        autoAdvances,
        manualConfirms,
        outcome,
        inProgress: isCurrent,
      }
    })

    return {
      generatedAtMs: nowWallMs,
      status: this.status,
      scriptTitle: this.script.title,
      revision: this.script.revision,
      plannedMs: this.plannedMs,
      actualMs: this.totalElapsedMs,
      remainingPlannedMs: this.remainingPlannedMs,
      segmentCount: this.script.segments.length,
      visitedCount: rows.filter((r) => r.outcome !== 'not-visited').length,
      completedCount: rows.filter(
        (r) => r.outcome === 'auto' || r.outcome === 'confirmed' || r.outcome === 'ended',
      ).length,
      skippedCount: this.skipAudit.filter((a) => a.reason === 'skip').length,
      rewindCount: this.rewindAudit.length,
      ignoredClockMs: round(this.ignoredClockMs),
      countedJumpMs: round(this.countedJumpMs),
      rows,
      skipAudit: [...this.skipAudit],
      rewindAudit: [...this.rewindAudit],
      events: [...this.events],
    }
  }

  /* ------------------------------------------------------------------ */
  /* Persistence                                                         */
  /* ------------------------------------------------------------------ */

  snapshot(): RehearsalSnapshot {
    return {
      status: this.status,
      script: cloneScript(this.script),
      currentIndex: this.currentIndex,
      currentSegmentId: this.currentSegmentId(),
      totalElapsedMs: this.totalElapsedMs,
      ignoredClockMs: this.ignoredClockMs,
      countedJumpMs: this.countedJumpMs,
      mode: this.mode,
      timeline: this.timeline.map((t) => ({ ...t, segment: { ...t.segment } })),
      events: [...this.events],
      segmentSpentMs: { ...this.segmentSpentMs },
      visits: { ...this.visits },
      skips: { ...this.skips },
      rewinds: { ...this.rewinds },
      autoAdvances: { ...this.autoAdvances },
      manualConfirms: { ...this.manualConfirms },
      skipAudit: [...this.skipAudit],
      rewindAudit: [...this.rewindAudit],
      endedAtMs: this.endedAtMs,
      endedSegmentId: this.endedSegmentId,
      savedAtWallMs: this.savedAtWallMs,
    }
  }

  /**
   * Restore from a snapshot. A rehearsal that was running when the page was
   * closed is restored as paused — the wall clock kept moving while the page
   * was gone, and counting that gap would corrupt the time accounting.
   */
  static fromSnapshot(snapshot: RehearsalSnapshot, clock?: ClockConfig): RehearsalEngine {
    return new RehearsalEngine({
      script: snapshot.script,
      clock,
      status: snapshot.status === 'running' ? 'paused' : snapshot.status,
      currentIndex: snapshot.currentIndex,
      segmentSpentMs: snapshot.segmentSpentMs,
      visits: snapshot.visits,
      skips: snapshot.skips,
      rewinds: snapshot.rewinds,
      autoAdvances: snapshot.autoAdvances,
      manualConfirms: snapshot.manualConfirms,
      skipAudit: snapshot.skipAudit,
      rewindAudit: snapshot.rewindAudit,
      events: snapshot.events,
      ignoredClockMs: snapshot.ignoredClockMs,
      countedJumpMs: snapshot.countedJumpMs,
      endedAtMs: snapshot.endedAtMs,
      endedSegmentId: snapshot.endedSegmentId ?? null,
      lastTickAtWallMs: null,
    })
  }
}

function clampIndex(index: number, length: number): number {
  if (length === 0) return 0
  return Math.min(Math.max(0, index), length - 1)
}

export function fmt(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(totalSeconds / 60)
  const s = totalSeconds % 60
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `0:${String(s).padStart(2, '0')}`
}

export function cloneScript(script: Script): Script {
  return {
    ...script,
    speakers: script.speakers.map((s) => ({ ...s })),
    segments: script.segments.map((s) => ({ ...s })),
  }
}
