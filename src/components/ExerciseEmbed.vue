/**
 * Reusable article-embedded container for interactive exercise pages.
 *
 * Contract with the exercise page:
 *  - the host mints an `instanceId` per mount and passes it in the URL hash;
 *  - the exercise reports height/status messages through `src/exercise-sdk.ts`;
 *  - the host accepts a report only if it came from this component's own
 *    iframe *and* carries the instanceId of the current mount. Everything else
 *    is recorded as an ignored report (and shown in the UI during the demo).
 *
 * The outer page reserves only the adopted content height, clamped into
 * `[minHeight, maxHeight]`. When the content exceeds `maxHeight`, the frame
 * stays at `maxHeight` and the exercise's own scrollbar reaches the end.
 */
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { HeightSettler, clampHeight, normalizeRange, type HeightRange } from '@/frame-metrics'
import { nextInstanceId, RetiredInstances } from '@/identity'
import {
  CHANNEL,
  PROTOCOL_VERSION,
  buildExerciseHash,
  hostPathOf,
  isExerciseToHost,
  type ExerciseState,
} from '@/protocol'
import type { AdoptionSource, AdoptPayload, EmbedPhase, IgnorePayload, StatusPayload } from '@/embed-types'

const props = withDefaults(
  defineProps<{
    src: string
    title: string
    /** Smallest height the box may adopt, CSS px. */
    minHeight?: number
    /** Largest height the box may adopt; beyond it the frame scrolls. */
    maxHeight?: number
    /** Height reserved before the first measurement. Defaults to 240px. */
    placeholderHeight?: number
    /** How long a changed height must stay stable before being adopted. */
    settleMs?: number
    /** Reports smaller than this are ignored as jitter. */
    tolerance?: number
    /** How long to wait for the exercise's `ready` status. */
    readyTimeoutMs?: number
    /** Allow the demo-only forged-report hook. */
    debug?: boolean
  }>(),
  {
    minHeight: 160,
    maxHeight: 640,
    placeholderHeight: 240,
    settleMs: 140,
    tolerance: 2,
    readyTimeoutMs: 5000,
    debug: false,
  },
)

const emit = defineEmits<{
  (e: 'adopt', payload: AdoptPayload): void
  (e: 'ignore', payload: IgnorePayload): void
  (e: 'status', payload: StatusPayload): void
  (e: 'retry', payload: { attempt: number }): void
  (e: 'exit', payload: { direction: 'next' | 'prev' }): void
}>()

const wrapperEl = ref<HTMLElement | null>(null)
const frameEl = ref<HTMLIFrameElement | null>(null)

const range = computed<HeightRange>(() => normalizeRange(props.minHeight, props.maxHeight))

// Reactivity around the current mount.
const instanceId = ref(nextInstanceId())
const mountSeq = ref(0)
const phase = ref<EmbedPhase>('loading')
const statusDetail = ref<string | undefined>(undefined)
const adopted = ref<number | null>(null)
const rawHeight = ref<number | null>(null)
const capped = ref(false)
const source = shallowRef<AdoptionSource | null>(null)
const adoptCount = ref(0)
const attempt = ref(0)
const ignoredReport = shallowRef<{ height: number; instanceId: string; reason: string } | null>(null)
// A normal exercise goes ready in a few ms; showing a loading card for that
// long would flash. Only surface the card if loading actually lingers.
const loadingLongEnough = ref(false)
let loadingCardTimer: number | null = null

// Non-reactive bookkeeping.
const retired = new RetiredInstances()
let settler = new HeightSettler(settleOptions(), null)
let settleTimer: number | null = null
let readyTimer: number | null = null
let lastRaw: number | null = null

function settleOptions() {
  return {
    minHeight: props.minHeight,
    maxHeight: props.maxHeight,
    settleMs: props.settleMs,
    tolerance: props.tolerance,
  }
}

const hostPath = computed(() => hostPathOf(window.location))
const frameSrc = computed(() => {
  const url = new URL(props.src, window.location.href)
  url.searchParams.set('mount', String(mountSeq.value))
  url.hash = buildExerciseHash(instanceId.value, window.location.origin, hostPath.value, props.debug)
  return url.toString()
})

const effectivePlaceholder = computed(() =>
  clampHeight(props.placeholderHeight, range.value),
)

const capHeight = computed(() => range.value.maxHeight)
const viewportHeight = computed(() => adopted.value ?? effectivePlaceholder.value)

const sourceLabel = computed(() => {
  if (source.value === null) return '尚未测量'
  const current = source.value.instanceId === instanceId.value
  const who = `${source.value.label}（实例 ${shortId(source.value.instanceId)}）`
  return current ? who : `${who} · 上一份内容沿用`
})

const stateLabel = computed(() => {
  switch (phase.value) {
    case 'loading':
      return '加载中'
    case 'ready':
      return '已就绪'
    case 'stalled':
      return '未就绪'
    case 'error':
      return '加载失败'
  }
})

const overlayTitle = computed(() => {
  switch (phase.value) {
    case 'loading':
      return '练习加载中…'
    case 'stalled':
      return '练习迟迟没有就绪'
    case 'error':
      return '练习加载失败'
    default:
      return ''
  }
})

const showOverlayCard = computed(
  () => phase.value !== 'ready' && (phase.value !== 'loading' || loadingLongEnough.value),
)

function shortId(id: string): string {
  return id.length <= 18 ? id : `${id.slice(0, 12)}…`
}

function postToFrame(message: Record<string, unknown>): void {
  const frame = frameEl.value
  if (!frame?.contentWindow) return
  frame.contentWindow.postMessage(
    { channel: CHANNEL, v: PROTOCOL_VERSION, instanceId: instanceId.value, ...message },
    window.location.origin,
  )
}

function clearSettleTimer(): void {
  if (settleTimer !== null) {
    window.clearTimeout(settleTimer)
    settleTimer = null
  }
}

function clearReadyTimer(): void {
  if (readyTimer !== null) {
    window.clearTimeout(readyTimer)
    readyTimer = null
  }
}

function armReadyTimer(): void {
  clearReadyTimer()
  if (phase.value === 'ready' || phase.value === 'error') return
  readyTimer = window.setTimeout(() => {
    readyTimer = null
    if (phase.value === 'loading' || phase.value === 'stalled') {
      setPhase('stalled')
    }
  }, Math.max(0, props.readyTimeoutMs))
}

function scheduleSettleFlush(): void {
  clearSettleTimer()
  const deadline = settler.pendingDeadline
  if (deadline === null) return
  const wait = Math.max(16, deadline - performance.now()) + 16
  settleTimer = window.setTimeout(() => {
    settleTimer = null
    if (lastRaw === null) return
    feedHeight(lastRaw)
  }, wait)
}

function adopt(height: number): void {
  const previous = adopted.value
  adopted.value = height
  source.value = {
    label: props.title,
    instanceId: instanceId.value,
    src: props.src,
  }
  if (previous !== height) {
    adoptCount.value += 1
    emit('adopt', { height, source: { ...source.value } })
  }
}

function feedHeight(raw: number): void {
  lastRaw = raw
  rawHeight.value = raw
  const result = settler.report(raw, performance.now())
  capped.value = result.exceededMax
  if (result.commit !== null) {
    clearSettleTimer()
    adopt(result.commit)
  } else if (result.pending) {
    scheduleSettleFlush()
  } else {
    clearSettleTimer()
  }
}

const OVERLAY_DELAY_MS = 150

function setPhase(nextPhase: EmbedPhase, detail?: string): void {
  const changed = phase.value !== nextPhase
  phase.value = nextPhase
  statusDetail.value = detail
  if (nextPhase === 'ready' || nextPhase === 'error') clearReadyTimer()
  if (nextPhase === 'loading') {
    if (loadingCardTimer !== null) window.clearTimeout(loadingCardTimer)
    loadingCardTimer = window.setTimeout(() => {
      loadingCardTimer = null
      if (phase.value === 'loading' || phase.value === 'stalled') loadingLongEnough.value = true
    }, OVERLAY_DELAY_MS)
  } else {
    if (loadingCardTimer !== null) {
      window.clearTimeout(loadingCardTimer)
      loadingCardTimer = null
    }
    loadingLongEnough.value = nextPhase !== 'stalled'
  }
  if (changed) emit('status', { phase: nextPhase, detail })
}

function onMessage(event: MessageEvent): void {
  const frame = frameEl.value
  // Two frames on one article each listen on window. The source check is what
  // stops frame B's message from resizing frame A.
  if (!frame || event.source !== frame.contentWindow) return
  if (!isExerciseToHost(event.data)) return
  const data = event.data

  if (data.instanceId !== instanceId.value) {
    // Late report from an exercise this box already replaced, or a forged
    // report naming another box's instance. Never adopt it.
    const reason = retired.has(data.instanceId) ? 'retired' : 'foreign'
    ignoredReport.value = {
      height: data.type === 'exercise:height' ? data.height : 0,
      instanceId: data.instanceId,
      reason,
    }
    emit('ignore', {
      height: data.type === 'exercise:height' ? data.height : 0,
      instanceId: data.instanceId,
      reason,
    })
    return
  }

  if (data.type === 'exercise:height') {
    feedHeight(data.height)
    return
  }
  if (data.type === 'exercise:status') {
    const state: ExerciseState = data.state
    if (state === 'ready') {
      setPhase('ready', data.detail)
    } else if (state === 'error') {
      setPhase('error', data.detail)
    } else if (phase.value !== 'ready') {
      setPhase('loading', data.detail)
      armReadyTimer()
    }
    return
  }
  if (data.type === 'exercise:exit') {
    emit('exit', { direction: data.direction })
    focusAfter(data.direction)
  }
}

function retireCurrent(keepHeight: boolean): void {
  retired.add(instanceId.value)
  clearSettleTimer()
  clearReadyTimer()
  lastRaw = null
  rawHeight.value = null
  capped.value = false
  ignoredReport.value = null
  if (!keepHeight) {
    adopted.value = null
    source.value = null
  }
  settler = new HeightSettler(settleOptions(), adopted.value)
  instanceId.value = nextInstanceId()
  mountSeq.value += 1
  setPhase('loading')
  armReadyTimer()
}

watch(
  () => props.src,
  () => {
    // A swap keeps the previous height as a provisional value, so the article
    // below does not jump while the new exercise measures itself.
    retireCurrent(true)
  },
)

watch(
  () => [props.minHeight, props.maxHeight, props.settleMs, props.tolerance],
  () => {
    settler.reconfigure(settleOptions(), true)
    if (adopted.value !== null) {
      adopted.value = clampHeight(adopted.value, range.value)
    }
  },
)

watch(
  () => props.readyTimeoutMs,
  () => {
    if (phase.value === 'loading' || phase.value === 'stalled') armReadyTimer()
  },
)

function onFrameLoad(): void {
  // A retry swaps the iframe's URL; the load event then belongs to the new
  // mount, which is already the current one. The hello makes it re-announce.
  postToFrame({ type: 'host:hello' })
  if (phase.value === 'loading' || phase.value === 'stalled') armReadyTimer()
}

function retry(): void {
  attempt.value += 1
  retireCurrent(true)
  emit('retry', { attempt: attempt.value })
}

function focusAfter(direction: 'next' | 'prev' = 'next'): void {
  const anchor = wrapperEl.value
  if (!anchor) return
  const stops = collectFocusStops()
  const node =
    direction === 'next'
      ? stops.find((el) => anchor.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
      : [...stops]
          .reverse()
          .find((el) => el.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)
  // Nothing after the article's last exercise: land on the next box or on the
  // box itself rather than dumping focus back at the top of the page.
  focusStop(node ?? anchor)
}

function focusBefore(): void {
  focusAfter('prev')
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
  '.embed',
  '[data-focus-stop]',
].join(',')

function collectFocusStops(): HTMLElement[] {
  const anchor = wrapperEl.value
  if (!anchor) return []
  return Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    // Never land *inside* an embed: the point is to get back to the article,
    // or out of one exercise and into the next box (which has its own tabindex).
    const embed = el.closest('.embed')
    if (embed && embed !== el) return false
    if (el.getAttribute('aria-hidden') === 'true') return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 || rect.height > 0
  })
}

function focusStop(el: HTMLElement): void {
  el.focus({ preventScroll: true })
  if (typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
}

function sendDebugReport(forgeInstanceId: string, height: number): void {
  // Demo hook for requirement 3. The current exercise is asked to post a
  // height stamped with an id it does not own; the receiving box must drop it.
  postToFrame({ type: 'host:debug-report', forgeInstanceId, height })
}

function getInstanceId(): string {
  return instanceId.value
}

function getRetiredIds(): string[] {
  return retired.ids().slice()
}

function getAdoptedHeight(): number | null {
  return adopted.value
}

defineExpose({
  retry,
  focusAfter,
  focusBefore,
  sendDebugReport,
  getInstanceId,
  getRetiredIds,
  getAdoptedHeight,
})

onMounted(() => {
  window.addEventListener('message', onMessage)
  armReadyTimer()
  // The exercise may finish before the host's own module executes; its first
  // report would then be lost. Ask every loaded frame to re-announce itself
  // after mount, and again once its load event fires.
  void nextTick(() => {
    const frame = frameEl.value
    if (!frame?.contentWindow) return
    try {
      if (frame.contentWindow.document.readyState === 'complete') onFrameLoad()
    } catch {
      // Cross-origin frame; the load event will still fire.
    }
  })
})

onBeforeUnmount(() => {
  retired.add(instanceId.value)
  window.removeEventListener('message', onMessage)
  clearSettleTimer()
  clearReadyTimer()
  if (loadingCardTimer !== null) window.clearTimeout(loadingCardTimer)
})
</script>

<template>
  <section
    ref="wrapperEl"
    class="embed"
    tabindex="-1"
    :aria-label="title"
    :aria-busy="phase === 'loading' || phase === 'stalled'"
    :data-phase="phase"
    :data-src="props.src"
    :data-instance="instanceId"
    :data-adopted-height="adopted === null ? '' : adopted"
    :data-adopt-count="adoptCount"
  >
    <header class="embed__bar">
      <span class="embed__title">{{ title }}</span>
      <span class="embed__state" :data-phase="phase" data-testid="state">
        <span class="embed__dot" aria-hidden="true" />
        {{ stateLabel }}
      </span>
      <button type="button" class="embed__skip" data-testid="skip" @click="focusAfter('next')">
        跳过，继续阅读
      </button>
    </header>

    <div
      class="embed__viewport"
      :style="{ height: `${viewportHeight}px` }"
      :data-capped="capped ? 'true' : 'false'"
    >
      <iframe
        ref="frameEl"
        class="embed__frame"
        :src="frameSrc"
        :title="title"
        allow="clipboard-write"
        @load="onFrameLoad"
      />

      <div v-if="showOverlayCard" class="embed__overlay" data-testid="overlay">
        <div class="embed__card" role="status">
          <span class="embed__spinner" aria-hidden="true" :data-static="phase !== 'loading'" />
          <p class="embed__card-title">{{ overlayTitle }}</p>
          <p v-if="statusDetail" class="embed__card-detail">{{ statusDetail }}</p>
          <p v-if="phase === 'stalled'" class="embed__card-hint">
            可以原位重试，正文和滚动位置不会变动。
          </p>
          <button type="button" class="embed__retry" data-testid="retry" @click="retry">
            在原位重试
          </button>
        </div>
      </div>
    </div>

    <footer class="embed__meta">
      <span class="embed__height" data-testid="height-readout">
        高度 {{ adopted === null ? '—' : `${adopted}px` }} · {{ sourceLabel }}
      </span>
      <span v-if="capped" class="embed__capped" data-testid="capped">
        内容高 {{ rawHeight }}px，已封顶 {{ capHeight }}px，可在框内滚动到底
      </span>
      <span v-if="ignoredReport" class="embed__ignored" data-testid="ignored-report">
        已忽略 {{ shortId(ignoredReport.instanceId) }} 的
        {{ ignoredReport.height }}px 送高（{{ ignoredReport.reason === 'retired' ? '已退役的旧练习' : '不属于本框' }}）
      </span>
    </footer>
  </section>
</template>

<style scoped>
.embed {
  --embed-border: #b9c2d0;
  --embed-bg: #fbfcfe;
  display: block;
  margin: 1.5rem 0;
  border: 1px solid var(--embed-border);
  border-radius: 10px;
  background: var(--embed-bg);
  overflow: hidden;
}

.embed:focus-visible {
  outline: 3px solid #2563eb;
  outline-offset: 3px;
}

.embed__bar {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.45rem 0.75rem;
  border-bottom: 1px solid #dde3ec;
  background: #f1f4f9;
  font-size: 0.82rem;
}

.embed__title {
  font-weight: 600;
  color: #24304a;
}

.embed__state {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  margin-left: auto;
  color: #475569;
}

.embed__dot {
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 50%;
  background: #cbd5e1;
}

.embed__state[data-phase='ready'] .embed__dot {
  background: #16a34a;
}

.embed__state[data-phase='loading'] .embed__dot,
.embed__state[data-phase='stalled'] .embed__dot {
  background: #d97706;
}

.embed__state[data-phase='error'] .embed__dot {
  background: #dc2626;
}

.embed__skip {
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: #fff;
  color: #1e293b;
  font: inherit;
  font-size: 0.76rem;
  padding: 0.2rem 0.5rem;
  cursor: pointer;
}

.embed__skip:focus-visible,
.embed__retry:focus-visible {
  outline: 3px solid #2563eb;
  outline-offset: 2px;
}

.embed__viewport {
  position: relative;
  width: 100%;
  overflow: hidden;
  background: #fff;
  transition: height 160ms ease-out;
}

@media (prefers-reduced-motion: reduce) {
  .embed__viewport {
    transition: none;
  }
}

.embed__frame {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
  background: #fff;
}

.embed__overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0.75rem;
  background: linear-gradient(rgba(248, 250, 252, 0.55), rgba(248, 250, 252, 0.85));
}

.embed__card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.35rem;
  padding: 0.9rem 1.15rem;
  border: 1px solid #d9e0ea;
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.08);
  text-align: center;
  max-width: 30rem;
}

.embed__spinner {
  width: 1.1rem;
  height: 1.1rem;
  border: 2px solid #c7d2e2;
  border-top-color: #2563eb;
  border-radius: 50%;
  animation: embed-spin 0.9s linear infinite;
}

.embed__spinner[data-static='true'] {
  animation: none;
  border-top-color: #c7d2e2;
}

@keyframes embed-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .embed__spinner {
    animation: none;
  }
}

.embed__card-title {
  margin: 0;
  font-weight: 600;
  font-size: 0.9rem;
  color: #1f2937;
}

.embed__card-detail,
.embed__card-hint {
  margin: 0;
  font-size: 0.8rem;
  color: #475569;
}

.embed__retry {
  margin-top: 0.35rem;
  border: 1px solid #2563eb;
  background: #2563eb;
  color: #fff;
  border-radius: 6px;
  font: inherit;
  font-size: 0.8rem;
  padding: 0.3rem 0.75rem;
  cursor: pointer;
}

.embed__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  padding: 0.35rem 0.75rem;
  border-top: 1px solid #e2e8f0;
  background: #f8fafc;
  font-size: 0.72rem;
  color: #475569;
}

.embed__height {
  font-variant-numeric: tabular-nums;
}

.embed__capped {
  color: #9a3412;
}

.embed__ignored {
  color: #7c3aed;
}
</style>
