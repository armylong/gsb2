import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { PlaybackTrack, TrackFrame } from '../core/types'

/**
 * Replay of a fixed sequence. Position is recorded time relative to the
 * sequence origin, so holes in the timeline are preserved and scrubbing into
 * one is detectable instead of silently snapping to a neighbour.
 */
export function useReview(getTrack: () => PlaybackTrack | null) {
  const position = ref(0)
  const playing = ref(false)
  const speed = ref(1)
  /** true when the scrub position sits inside a recorded hole. */
  const level = ref<'idle' | 'playing'>('idle')
  let raf = 0
  let lastMs = 0

  const track = computed(getTrack)
  const duration = computed(() => {
    const t = track.value
    return t ? Math.max(0, t.end - t.origin) : 0
  })

  watch(track, (t) => {
    if (!t) {
      stop()
      position.value = 0
      return
    }
    if (position.value > t.end - t.origin) position.value = 0
    else if (position.value < 0) position.value = 0
  })

  function clamp(v: number): number {
    const t = track.value
    if (!t) return 0
    return Math.min(Math.max(0, v), Math.max(0, t.end - t.origin))
  }

  function frameAtPosition(pos: number | null = position.value): { frame: TrackFrame | null; prev: TrackFrame | null; next: TrackFrame | null; inGap: boolean; abs: number } {
    const t = track.value
    const empty = { frame: null, prev: null, next: null, inGap: false, abs: 0 }
    if (!t) return empty
    const abs = t.origin + (pos ?? position.value)
    let prev: TrackFrame | null = null
    let next: TrackFrame | null = null
    for (const f of t.frames) {
      if (f.t <= abs + 1e-9) prev = f
      else {
        next = f
        break
      }
    }
    if (!prev && next) {
      // Before the first frame: clamp to it and let headMissing explain the gap.
      return { frame: next, prev: null, next, inGap: false, abs }
    }
    if (!prev) return { ...empty, abs }
    const holeThreshold = t.frameDuration * 1.5
    const inGap = next !== null
      ? next.t - prev.t > holeThreshold
      : abs - prev.t > holeThreshold
    // Snap forward only within half a frame; otherwise report the hole.
    if (!inGap && next && next.t - abs <= t.frameDuration * 0.5) {
      return { frame: next, prev, next, inGap: false, abs }
    }
    return { frame: prev, prev, next, inGap, abs }
  }

  const readout = computed(() => frameAtPosition())
  const currentFrame = computed(() => readout.value.frame)
  const inGap = computed(() => readout.value.inGap)
  const absoluteTime = computed(() => {
    const t = track.value
    return t ? t.origin + position.value : 0
  })
  const relativeTime = computed(() => position.value)

  function stop(): void {
    playing.value = false
    level.value = 'idle'
    if (raf) cancelAnimationFrame(raf)
    raf = 0
  }

  function step(dt: number): void {
    if (!playing.value) return
    const total = duration.value
    let nextPos = position.value + dt * speed.value
    if (nextPos >= total) {
      nextPos = total
      position.value = nextPos
      stop()
      return
    }
    position.value = nextPos
    raf = requestAnimationFrame(tick)
  }

  function tick(ms: number): void {
    if (!playing.value) return
    const dt = lastMs ? (ms - lastMs) / 1000 : 0
    lastMs = ms
    step(Math.min(dt, 0.25))
  }

  function play(): void {
    if (!track.value || duration.value <= 0) return
    if (position.value >= duration.value) position.value = 0
    playing.value = true
    level.value = 'playing'
    lastMs = 0
    raf = requestAnimationFrame(tick)
  }

  function pause(): void {
    stop()
  }

  function toggle(): void {
    if (playing.value) pause()
    else play()
  }

  function seek(pos: number): void {
    position.value = clamp(pos)
    if (playing.value) {
      stop()
    }
  }

  function seekAbsolute(t: number): void {
    const tr = track.value
    if (!tr) return
    seek(t - tr.origin)
  }

  function stepFrame(dir: -1 | 1): void {
    const tr = track.value
    if (!tr) return
    const current = readout.value.frame
    const idx = current ? tr.frames.indexOf(current) : -1
    const target = tr.frames[Math.min(tr.frames.length - 1, Math.max(0, idx + dir))]
    if (target) seek(target.t - tr.origin)
  }

  onBeforeUnmount(stop)

  return {
    track,
    position,
    playing,
    speed,
    duration,
    currentFrame,
    inGap,
    absoluteTime,
    relativeTime,
    readout,
    play,
    pause,
    toggle,
    seek,
    seekAbsolute,
    stepFrame,
  }
}
