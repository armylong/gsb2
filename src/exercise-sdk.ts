/**
 * What an embedded exercise page needs. Kept deliberately small and
 * dependency-free so real exercise pages (which might predate this project)
 * can copy it or import it from `@/exercise-sdk`.
 *
 * Usage in an exercise page:
 *
 *   import { connectExercise } from '/src/exercise-sdk.ts'
 *   const session = connectExercise({
 *     root: document.querySelector('#content')!,
 *   })
 *   // later, when the exercise becomes interactive:
 *   session.setStatus('ready')
 *   // on a button: session.exit('next')  // postMessage exit back to article
 */

import {
  CHANNEL,
  PROTOCOL_VERSION,
  readBootstrap,
  isHostToExercise,
  type ExerciseState,
} from './protocol'

export interface ExerciseSessionOptions {
  /** Element whose border-box is the exercise's natural content height. */
  root: HTMLElement
  /** Minimum time between re-measurements, ms. */
  debounceMs?: number
  /** Reports smaller than this many px are not sent. */
  tolerance?: number
}

export interface ExerciseSession {
  /** Current instance id, from the host bootstrap. */
  readonly instanceId: string
  /** Tell the host how the exercise is doing (drives the host's overlay). */
  setStatus(state: ExerciseState, detail?: string): void
  /** Ask the article to return keyboard focus after the exercise. */
  exit(direction: 'next' | 'prev'): void
  /** Stop observing and detach listeners. */
  destroy(): void
}

const DEFAULT_DEBOUNCE_MS = 80
const DEFAULT_TOLERANCE = 1

export function measureContentHeight(root: HTMLElement): number {
  const rect = root.getBoundingClientRect()
  const style = getComputedStyle(root)
  const marginTop = parseFloat(style.marginTop) || 0
  const marginBottom = parseFloat(style.marginBottom) || 0
  return Math.ceil(rect.height + marginTop + marginBottom)
}

export function connectExercise(options: ExerciseSessionOptions): ExerciseSession {
  const { root, debounceMs = DEFAULT_DEBOUNCE_MS, tolerance = DEFAULT_TOLERANCE } = options
  const bootstrap = readBootstrap(window.location.hash, window.location.origin)

  if (!bootstrap) {
    // Opened directly rather than embedded. Say so in the page itself instead
    // of silently reporting heights into the void.
    console.warn('[exercise] missing #ex= bootstrap; run this page from the article embed')
  }

  const instanceId = bootstrap?.instanceId ?? ''
  const hostOrigin = bootstrap?.hostOrigin ?? ''
  const debug = bootstrap?.debug ?? false
  const targetOrigin = hostOrigin || '*'

  let lastReported: number | null = null
  let lastSentAt = 0
  let timer: number | null = null
  let destroyed = false
  let status: ExerciseState = 'loading'

  // Only report to the host. A message posted from this frame carries this
  // frame's WindowProxy, which is the host's `event.source === own iframe`
  // check; `instanceId` additionally rejects reports from a retired mount.
  function post(message: Record<string, unknown>): void {
    if (!instanceId) return
    const payload = { channel: CHANNEL, v: PROTOCOL_VERSION, instanceId, ...message }
    window.parent.postMessage(payload, targetOrigin)
  }

  function reportHeight(force = false): boolean {
    if (destroyed || !instanceId) return false
    const height = measureContentHeight(root)
    if (!Number.isFinite(height) || height <= 0) return false
    const now = performance.now()
    if (!force && lastReported !== null) {
      if (Math.abs(height - lastReported) < tolerance) return false
      if (now - lastSentAt < debounceMs) return false
    }
    lastReported = height
    lastSentAt = now
    post({ type: 'exercise:height', height })
    return true
  }

  function scheduleReport(): void {
    if (destroyed) return
    if (timer !== null) window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      timer = null
      reportHeight()
    }, debounceMs)
  }

  function setStatus(next: ExerciseState, detail?: string): void {
    if (destroyed) return
    status = next
    post({ type: 'exercise:status', state: next, detail })
    // A ready exercise is worth measuring right away; a reloaded exercise
    // that is still loading keeps the host's last adopted height.
    if (next === 'ready') {
      requestAnimationFrame(() => {
        reportHeight(true)
      })
    }
  }

  function exit(direction: 'next' | 'prev'): void {
    if (destroyed || !instanceId) return
    post({ type: 'exercise:exit', direction })
  }

  // Observe the content box: text reflow on window resize, late images, and
  // "show answer" all change it. ResizeObserver beats a window resize listener
  // because the host frame can resize without the window changing at all
  // (e.g. the host adopts a new height while the window stays put).
  const observer =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => scheduleReport())
      : null
  observer?.observe(root)
  // Border-box and position changes also matter (a late float clearing, a
  // collapsed margin), so watch the document element too.
  observer?.observe(document.documentElement)

  // The window event still helps when content changes without changing the
  // root's box (rare, e.g. a font swap). Cheap to attach.
  const onWindowResize = (): void => scheduleReport()
  window.addEventListener('resize', onWindowResize)

  // Answer updates after fonts load, images decode, and so on.
  const onLoad = (): void => scheduleReport()
  window.addEventListener('load', onLoad)

  if (typeof document !== 'undefined' && 'fonts' in document) {
    void (document as Document & { fonts: FontFaceSet }).fonts.ready.then(() => {
      if (!destroyed) reportHeight(true)
    })
  }

  const onMessage = (event: MessageEvent): void => {
    if (event.source !== window.parent) return
    if (!isHostToExercise(event.data)) return
    if (event.data.instanceId !== instanceId) {
      // The host is talking to a newer mount of this page (e.g. it swapped,
      // then swapped back while this one was still alive). Ignore it.
      return
    }
    if (event.data.type === 'host:hello') {
      // (Re)announce ourselves so a host that mounted us late has state.
      post({ type: 'exercise:status', state: status })
      reportHeight(true)
      return
    }
    if (event.data.type === 'host:debug-report' && debug) {
      // Demo hook for requirement 3: an exercise can be told to send a height
      // stamped with *another* instance id. It should never be adopted.
      window.parent.postMessage(
        {
          channel: CHANNEL,
          v: PROTOCOL_VERSION,
          type: 'exercise:height',
          instanceId: event.data.forgeInstanceId,
          height: event.data.height,
        },
        targetOrigin,
      )
    }
  }
  window.addEventListener('message', onMessage)

  // Announce quickly: the host can drop its loading indicator on this.
  if (bootstrap) {
    post({ type: 'exercise:status', state: 'loading' })
    reportHeight(true)
  }

  return {
    instanceId,
    setStatus,
    exit,
    destroy() {
      destroyed = true
      if (timer !== null) window.clearTimeout(timer)
      observer?.disconnect()
      window.removeEventListener('resize', onWindowResize)
      window.removeEventListener('load', onLoad)
      window.removeEventListener('message', onMessage)
    },
  }
}
