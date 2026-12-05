/**
 * Wire protocol between the host article page and an embedded exercise page.
 *
 * The host and the exercise are same-origin in this project, but the protocol
 * still carries two identities on every message:
 *
 *  - `instanceId` — minted by the host for every mount/swap/retry. A late
 *    message from a page the host has already replaced carries an old id and
 *    is ignored. This is the *only* reliable guard: when an iframe navigates to
 *    a new URL its WindowProxy (and therefore `event.source ===
 *    iframe.contentWindow`) can stay the same, so a source check alone would
 *    accept a stale report.
 *  - `event.source` — each EmbeddedExercise component additionally checks that
 *    the message came from its *own* iframe window, so two frames on one page
 *    can never resize each other.
 *
 * `channel` keeps unrelated `window.postMessage` traffic (HMR, third-party
 * widgets) out of the protocol.
 */

export const CHANNEL = 'embedded-exercise' as const
export const PROTOCOL_VERSION = 1 as const
export const MAX_REPORTED_HEIGHT = 20_000

export type ExerciseState = 'loading' | 'ready' | 'error'

export type HostToExercise =
  | {
      channel: typeof CHANNEL
      v: typeof PROTOCOL_VERSION
      type: 'host:hello'
      instanceId: string
    }
  | {
      channel: typeof CHANNEL
      v: typeof PROTOCOL_VERSION
      type: 'host:debug-report'
      /** Only honoured when the exercise was mounted with `debug=1`. */
      instanceId: string
      /** The instance id to stamp on the forged report. */
      forgeInstanceId: string
      height: number
    }

export type ExerciseToHost =
  | {
      channel: typeof CHANNEL
      v: typeof PROTOCOL_VERSION
      type: 'exercise:height'
      instanceId: string
      /** Height the exercise wants to occupy, in CSS px; >= 0. */
      height: number
    }
  | {
      channel: typeof CHANNEL
      v: typeof PROTOCOL_VERSION
      type: 'exercise:status'
      instanceId: string
      state: ExerciseState
      detail?: string
    }
  | {
      channel: typeof CHANNEL
      v: typeof PROTOCOL_VERSION
      type: 'exercise:exit'
      instanceId: string
      direction: 'next' | 'prev'
    }

export type AnyMessage = HostToExercise | ExerciseToHost

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function hasEnvelope(value: Record<string, unknown>): boolean {
  return (
    value.channel === CHANNEL &&
    value.v === PROTOCOL_VERSION &&
    typeof value.instanceId === 'string' &&
    value.instanceId.length > 0 &&
    value.instanceId.length <= 120
  )
}

function isHeight(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= MAX_REPORTED_HEIGHT
  )
}

function isState(value: unknown): value is ExerciseState {
  return value === 'loading' || value === 'ready' || value === 'error'
}

export function isHostToExercise(value: unknown): value is HostToExercise {
  if (!isRecord(value) || !hasEnvelope(value)) return false
  if (value.type === 'host:hello') return true
  if (value.type === 'host:debug-report') {
    return (
      typeof value.forgeInstanceId === 'string' &&
      value.forgeInstanceId.length > 0 &&
      value.forgeInstanceId.length <= 120 &&
      isHeight(value.height)
    )
  }
  return false
}

export function isExerciseToHost(value: unknown): value is ExerciseToHost {
  if (!isRecord(value) || !hasEnvelope(value)) return false
  if (value.type === 'exercise:height') return isHeight(value.height)
  if (value.type === 'exercise:status') {
    return (
      isState(value.state) &&
      (value.detail === undefined ||
        (typeof value.detail === 'string' && value.detail.length <= 200))
    )
  }
  if (value.type === 'exercise:exit') {
    return value.direction === 'next' || value.direction === 'prev'
  }
  return false
}

export interface ExerciseBootstrap {
  instanceId: string
  /** Origin of the host page, so replies are addressed, not broadcast. */
  hostOrigin: string
  /** Path of the host page, for debugging. */
  hostPath: string
  /** Whether the demo-only forged-report command is allowed. */
  debug: boolean
}

/**
 * The exercise reads its bootstrap from `location.hash`:
 * `#ex=<instanceId>&ho=<origin>&host=<encoded path>&debug=1`.
 */
export function readBootstrap(hash: string, fallbackOrigin = ''): ExerciseBootstrap | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  if (!raw) return null
  const params = new URLSearchParams(raw)
  const instanceId = params.get('ex')
  if (!instanceId) return null
  return {
    instanceId,
    hostOrigin: params.get('ho') ?? fallbackOrigin,
    hostPath: params.get('host') ?? '',
    debug: params.get('debug') === '1',
  }
}

export function buildExerciseHash(
  instanceId: string,
  hostOrigin: string,
  hostPath: string,
  debug: boolean,
): string {
  const params = new URLSearchParams({ ex: instanceId, ho: hostOrigin, host: hostPath })
  if (debug) params.set('debug', '1')
  return `#${params.toString()}`
}

export function hostPathOf(location: Pick<{ pathname: string; search: string }, 'pathname' | 'search'>): string {
  return `${location.pathname}${location.search}`
}
