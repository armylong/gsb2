import { computed, reactive, ref, shallowRef } from 'vue'
import { RehearsalEngine, cloneScript } from './engine'
import type { RehearsalSnapshot } from './engine'
import { SAMPLE_SCRIPT } from './samples'
import type { ClockConfig, ClockMode, Script } from './types'

const DRAFT_KEY = 'prompter:draft:v1'
const SESSION_KEY = 'prompter:session:v1'
const CLOCK_KEY = 'prompter:clock:v1'
const PENDING_KEY = 'prompter:pending:v1'

interface PersistedClock extends ClockConfig {
  mode: ClockMode
}

function readJSON<T>(key: string, fallback: T): T {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function writeJSON(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* storage full/blocked — rehearsal still works in memory */
  }
}

/* -------------------------------------------------------------------------- */
/* State                                                                       */
/* -------------------------------------------------------------------------- */

export const draft = ref<Script>(cloneScript(readJSON<Script>(DRAFT_KEY, SAMPLE_SCRIPT)))
export const released = shallowRef<Script | null>(null)
export const engine = shallowRef<RehearsalEngine | null>(null)
export const pendingRevision = shallowRef<Script | null>(null)

export const clock = reactive<PersistedClock>(
  readJSON<PersistedClock>(CLOCK_KEY, { mode: 'steady', maxFrameMs: 1000, jumpThresholdMs: 2000 }),
)

export const ui = reactive({
  view: 'rehearse' as 'rehearse' | 'edit' | 'report',
  /** Segment chosen as the starting point in the preview/rehearsal. */
  startSegmentId: null as string | null,
  notice: '',
  noticeTone: 'info' as 'info' | 'good' | 'warn' | 'danger',
  /** Bumped whenever engine internals change so computeds re-evaluate. */
  frame: 0,
  draftDirty: false,
  /** Set when a report exists that matches the current session. */
  hasReport: false,
})

export function touch(): void {
  ui.frame++
}

export function notify(message: string, tone: typeof ui.noticeTone = 'info'): void {
  ui.notice = message
  ui.noticeTone = tone
  if (noticeTimer !== null) clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => {
    ui.notice = ''
    noticeTimer = null
  }, 6000) as unknown as number
}

let noticeTimer: number | null = null

/* -------------------------------------------------------------------------- */
/* Persistence                                                                 */
/* -------------------------------------------------------------------------- */

let lastPersistAt = 0

export function persist(): void {
  lastPersistAt = wallNow()
  writeJSON(DRAFT_KEY, draft.value)
  writeJSON(CLOCK_KEY, { ...clock })
  if (pendingRevision.value) writeJSON(PENDING_KEY, pendingRevision.value)
  else if (typeof localStorage !== 'undefined') localStorage.removeItem(PENDING_KEY)
  if (engine.value) writeJSON(SESSION_KEY, engine.value.snapshot())
}

/** Persist at most twice a second from the animation loop. */
function persistThrottled(): void {
  if (wallNow() - lastPersistAt >= 500) persist()
}

export function initSession(): void {
  const snapshot = readJSON<RehearsalSnapshot | null>(SESSION_KEY, null)
  if (snapshot?.script && snapshot.script.id === draft.value.id) {
    released.value = cloneScript(snapshot.script)
    engine.value = RehearsalEngine.fromSnapshot(snapshot, { ...clock })
    ui.startSegmentId = engine.value.currentSegmentId()
    ui.hasReport = snapshot.status === 'ended'
    const pending = readJSON<Script | null>(PENDING_KEY, null)
    if (pending && pending.revision > (released.value?.revision ?? -1)) {
      pendingRevision.value = pending
      notify('恢复了未接收的待审改稿，可在顶部核对后接收。', 'info')
    }
    if (snapshot.status === 'running') {
      notify('页面刷新后已按暂停恢复：位置、累计时间和剩余时间都保留了。', 'good')
    } else if (snapshot.status === 'paused') {
      notify('已恢复上次排练位置与累计时间。', 'info')
    }
    return
  }
  released.value = cloneScript(draft.value)
  engine.value = new RehearsalEngine({ script: draft.value, clock: { ...clock } })
  ui.startSegmentId = engine.value.currentSegmentId()
}

/** Copy the draft into the active rehearsal revision. */
export function releaseDraft(): void {
  released.value = cloneScript(draft.value)
  if (engine.value) {
    engine.value.applyRevision(released.value, true, wallNow())
  } else {
    engine.value = new RehearsalEngine({ script: released.value, clock: { ...clock } })
  }
  ui.draftDirty = false
  persist()
}

export function markDraftDirty(): void {
  ui.draftDirty = true
}

/** Called by the editor when it saves a revision for review. */
export function queueRevision(): Script {
  const next = cloneScript(draft.value)
  next.revision = Math.max(next.revision, (released.value?.revision ?? 0) + 1)
  pendingRevision.value = next
  return next
}

export function dismissPending(): void {
  pendingRevision.value = null
}

/**
 * Switch views. Leaving the rehearsal view while running auto-pauses: the
 * rehearsal clock must not charge time spent editing or reading the report.
 * Resuming is always explicit.
 */
export function setView(view: typeof ui.view): void {
  if (view !== 'rehearse' && ui.view === 'rehearse' && engine.value?.status === 'running') {
    pauseRehearsal()
    notify('已暂停排练：离开排练视图时不计时。回到排练后按继续。', 'info')
  }
  ui.view = view
}

/* -------------------------------------------------------------------------- */
/* Clock / lifecycle                                                           */
/* -------------------------------------------------------------------------- */

function wallNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

let rafHandle: number | null = null

export function setClockMode(mode: ClockMode): void {
  clock.mode = mode
  if (engine.value) engine.value.clock = { ...clock }
  persist()
  notify(
    mode === 'steady'
      ? '排练时钟：后台/锁屏造成的跳变会被裁到单帧上限，超出部分记入“已忽略”。'
      : '墙钟模式：后台跳变会整段计入排练用时，报告会单独标出。',
    'info',
  )
}

function startLoop(): void {
  if (typeof window === 'undefined' || rafHandle !== null) return
  const loop = (): void => {
    const e = engine.value
    if (!e || e.status !== 'running') {
      rafHandle = null
      return
    }
    e.tick(wallNow())
    // 接着播 paragraphs advance themselves the moment their plan is used up.
    if (e.status === 'running' && e.mode === 'auto' && e.currentRemainingMs <= 0) {
      e.autoAdvance(wallNow())
    }
    if (e.status === 'running' && e.mode === 'skip') {
      e.advanceOverPlannedSkips(wallNow())
    }
    // Status may have changed inside autoAdvance / planned-skip handling.
    if ((e as RehearsalEngine).status === 'ended') {
      rafHandle = null
      ui.hasReport = true
      ui.view = 'report'
      persist()
      touch()
      notify('已到讲稿末尾。报告里可以核对跳过与回退记录。', 'good')
      return
    }
    ui.frame++
    persistThrottled()
    rafHandle = window.requestAnimationFrame(loop)
  }
  rafHandle = window.requestAnimationFrame(loop)
}

function stopLoop(): void {
  if (rafHandle !== null && typeof window !== 'undefined') {
    window.cancelAnimationFrame(rafHandle)
    rafHandle = null
  }
}

export function startRehearsal(): void {
  const e = engine.value
  if (!e) return
  if (e.status === 'ended') {
    restartRehearsal()
    return
  }
  const target = ui.startSegmentId
  if (e.status === 'idle' && target) {
    const idx = e.script.segments.findIndex((s) => s.id === target)
    if (idx >= 0) e.currentIndex = idx
  }
  const result = e.start(wallNow())
  if (!result.ok) {
    notify(result.reason ?? '无法开始', 'warn')
    return
  }
  startLoop()
  persist()
  touch()
  notify('排练开始。空格 暂停/继续，→ 确认推进，← 回退一段，S 跳过。', 'good')
}

export function startFromSegment(segmentId: string): void {
  ui.startSegmentId = segmentId
  const e = engine.value
  if (!e) return
  if (e.status === 'idle') {
    const idx = e.script.segments.findIndex((s) => s.id === segmentId)
    if (idx >= 0) e.currentIndex = idx
    startRehearsal()
    return
  }
  jumpToSegment(segmentId)
}

export function pauseRehearsal(): void {
  const e = engine.value
  if (!e) return
  if (e.pause(wallNow()).ok) {
    stopLoop()
    persist()
    touch()
  }
}

export function resumeRehearsal(): void {
  const e = engine.value
  if (!e) return
  if (e.resume(wallNow()).ok) {
    startLoop()
    persist()
    touch()
  }
}

export function togglePause(): void {
  const e = engine.value
  if (!e) return
  if (e.status === 'running') pauseRehearsal()
  else if (e.status === 'paused') resumeRehearsal()
  else if (e.status === 'idle') startRehearsal()
}

export function confirmCurrent(): void {
  const e = engine.value
  if (!e) return
  e.confirm(wallNow())
  afterNavigation()
}

export function skipCurrent(): void {
  const e = engine.value
  if (!e) return
  e.skipSegment(wallNow())
  afterNavigation()
}

export function rewindCurrent(): void {
  const e = engine.value
  if (!e) return
  e.rewindSegment(wallNow())
  afterNavigation()
}

export function jumpNextSpeaker(): void {
  const e = engine.value
  if (!e) return
  const result = e.jumpToNextSpeaker(wallNow())
  if (!result.ok) notify(result.reason ?? '无法跳转', 'warn')
  afterNavigation()
}

export function jumpSpeaker(speakerId: string): void {
  const e = engine.value
  if (!e) return
  const result = e.jumpToSpeaker(speakerId, wallNow())
  if (!result.ok) notify(result.reason ?? '无法跳转', 'warn')
  afterNavigation()
}

export function jumpToSegment(segmentId: string): void {
  const e = engine.value
  if (!e) return
  const result = e.jumpToSegment(segmentId, wallNow())
  if (!result.ok) notify(result.reason ?? '无法跳转', 'warn')
  afterNavigation()
}

export function endRehearsal(): void {
  const e = engine.value
  if (!e) return
  e.end(wallNow())
  stopLoop()
  ui.hasReport = true
  ui.view = 'report'
  persist()
  touch()
}

/** Start a fresh run of the released revision, discarding this round's timing. */
export function restartRehearsal(): void {
  const script = released.value ?? cloneScript(draft.value)
  engine.value = new RehearsalEngine({ script: cloneScript(script), clock: { ...clock } })
  ui.hasReport = false
  ui.view = 'rehearse'
  if (ui.startSegmentId) {
    const idx = engine.value.script.segments.findIndex((s) => s.id === ui.startSegmentId)
    if (idx >= 0) engine.value.currentIndex = idx
  }
  persist()
  startRehearsal()
}

function afterNavigation(): void {
  const e = engine.value
  if (!e) return
  if (e.status === 'ended') {
    stopLoop()
    ui.hasReport = true
    ui.view = 'report'
    notify('已到讲稿末尾。报告里可以核对跳过与回退记录。', 'good')
  }
  persist()
  touch()
}

/**
 * Accept the pending revision into the rehearsal. Returns whether the current
 * paragraph could be kept so the caller can report it.
 */
export function acceptRevision(): {
  ok: boolean
  canContinue: boolean
  summary: string
  changes: string[]
} {
  const next = pendingRevision.value
  const e = engine.value
  if (!next || !e) return { ok: false, canContinue: false, summary: '', changes: [] }
  const result = e.applyRevision(next, false, wallNow())
  released.value = cloneScript(next)
  pendingRevision.value = null
  ui.draftDirty = draft.value.revision !== next.revision
  persist()
  touch()
  if (result.index !== undefined) ui.startSegmentId = e.currentSegmentId()
  return {
    ok: true,
    canContinue: result.canContinue,
    summary: result.diff.summary,
    changes: result.diff.changes.map((c) => `${labelKind(c.kind)} · ${c.title}`),
  }
}

function labelKind(kind: string): string {
  switch (kind) {
    case 'added':
      return '新增'
    case 'removed':
      return '删除'
    case 'moved':
      return '调序'
    default:
      return '改写'
  }
}

/* -------------------------------------------------------------------------- */
/* Derived                                                                     */
/* -------------------------------------------------------------------------- */

function derivedFromEngine<T>(fn: (e: RehearsalEngine) => T, fallback: T) {
  return computed<T>(() => {
    void ui.frame
    const e = engine.value
    return e ? fn(e) : fallback
  })
}

export const status = derivedFromEngine((e) => e.status, 'idle' as const)
export const currentSegment = derivedFromEngine((e) => e.currentSegment, null)
export const currentIndex = derivedFromEngine((e) => e.currentIndex, 0)
export const totalElapsedMs = derivedFromEngine((e) => e.totalElapsedMs, 0)
export const currentSpentMs = derivedFromEngine((e) => e.currentSpentMs, 0)
export const currentRemainingMs = derivedFromEngine((e) => e.currentRemainingMs, 0)
export const plannedMs = derivedFromEngine((e) => e.plannedMs, 0)
export const remainingPlannedMs = derivedFromEngine((e) => e.remainingPlannedMs, 0)
export const mode = derivedFromEngine((e) => e.mode, 'manual' as const)
export const segments = derivedFromEngine((e) => e.script.segments, [] as Script['segments'])
export const speakers = derivedFromEngine((e) => e.script.speakers, [] as Script['speakers'])
export const timeline = derivedFromEngine((e) => e.timeline, [])
export const eventLog = derivedFromEngine((e) => e.events, [])
export const ignoredClockMs = derivedFromEngine((e) => e.ignoredClockMs, 0)
export const countedJumpMs = derivedFromEngine((e) => e.countedJumpMs, 0)
export const draftPending = computed(() => pendingRevision.value)
export const releasedRevision = computed(() => released.value?.revision ?? null)
export const isDraftDirty = computed(() => {
  const rel = released.value
  if (!rel) return false
  if (rel.revision !== draft.value.revision) return true
  return rel.segments.some((s, i) => JSON.stringify(s) !== JSON.stringify(draft.value.segments[i]))
    || rel.segments.length !== draft.value.segments.length
})

export function buildReport() {
  const e = engine.value
  if (!e) return null
  return e.buildReport(wallNow())
}
