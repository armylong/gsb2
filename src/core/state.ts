import { reactive } from 'vue'
import type { Clip, SourceFrame } from './types'
import { FrameSource } from './source'
import { FrameRing } from './ring'
import { ClipStore } from './clipStore'
import { clipToFrameList, clipToManifest, clipTrack } from './tracks'

export interface MarkRecord {
  id: number
  clipId: string
  at: number
  frameNo: number
  colorIndex: number
}

/** Scalars the UI binds to directly. Data (frames, clips) lives in plain classes. */
export const state = reactive({
  running: false,
  paused: false,
  sourceStopped: false,
  fps: 24,
  jitter: 0,
  retention: 12,
  before: 3,
  after: 2,
  clock: 0,
  newestFrameNo: 0,
  newestT: 0,
  ringCount: 0,
  ringSpan: 0,
  ringMaxInterval: 0,
  ringGapCount: 0,
  evicted: 0,
  marks: [] as MarkRecord[],
  /** Bumped after every data mutation so components can recompute. */
  tick: 0,
})

export const ring = new FrameRing(state.retention)
export const clips = new ClipStore()

let source: FrameSource | null = null
let markSeq = 0

export function notify(): void {
  state.tick += 1
  refreshRing()
}

function refreshRing(): void {
  const s = ring.stats()
  state.ringCount = s.count
  state.ringSpan = s.span
  state.ringMaxInterval = s.maxInterval
  state.ringGapCount = s.gapCount
  state.evicted = s.evicted
}

function onFrame(f: SourceFrame): void {
  ring.push(f)
  state.newestFrameNo = f.frameNo
  state.newestT = f.t
  state.clock = f.t
  feedClips(f)
  notify()
}

/**
 * Feed one newly arrived frame to every clip still collecting, then close any
 * clip whose post-mark window recorded time has reached the end. Completion is
 * driven by arriving frames, not the rAF clock, so jitter or a long hole cannot
 * finish a clip a moment before its own final frame is appended.
 */
function feedClips(f: SourceFrame): void {
  const collecting = clips.collecting()
  if (!collecting.length) return
  for (const clip of collecting) {
    if (f.t > clip.markAt) clips.append(clip.id, [f])
    if (f.t >= clip.requestedEnd) clips.finish(clip.id, 'reached-mark-end')
  }
}

export function startSource(): void {
  // Recorded time is session-relative and never rewinds, so old marks and clips
  // keep their absolute timestamps across restarts.
  const sessionClock = Math.max(state.clock, state.newestT, 0)
  if (source) source.stop()
  state.sourceStopped = false
  ring.clear()
  state.newestFrameNo = 0
  state.clock = sessionClock
  ring.setRetention(state.retention)
  ring.setNominalFps(state.fps)
  for (const clip of clips.collecting()) clips.finish(clip.id, 'source-stopped')
  const src = new FrameSource({
    fps: state.fps,
    startAt: sessionClock,
    jitter: state.jitter,
    seed: 0x9e3779b9,
    onFrame,
    onClock: (t) => {
      state.clock = t
    },
  })
  source = src
  state.clock = src.now()
  src.start()
  state.running = true
  state.paused = false
  notify()
}

export function pauseSource(): void {
  if (!source) return
  if (state.paused) source.start()
  else source.pause()
  state.paused = !state.paused
  notify()
}

export function stopSource(): void {
  if (!source) return
  source.stop()
  source = null
  state.running = false
  state.paused = false
  state.sourceStopped = true
  for (const clip of clips.collecting()) clips.finish(clip.id, 'source-stopped')
  notify()
}

export function setFps(fps: number): void {
  state.fps = fps
  ring.setNominalFps(fps)
  source?.setFps(fps)
  notify()
}

export function setJitter(jitter: number): void {
  state.jitter = jitter
  source?.setJitter(jitter)
  notify()
}

export function setRetention(seconds: number): void {
  state.retention = seconds
  ring.setRetention(seconds)
  notify()
}

export function setBefore(seconds: number): void {
  state.before = seconds
  notify()
}

export function setAfter(seconds: number): void {
  state.after = seconds
  notify()
}

export function dropFrames(n: number): void {
  if (!source || !state.running || state.paused) return
  source.dropFrames(n)
  notify()
}

/** Record a mark at the current recorded instant. Pre-roll is frozen immediately. */
export function markNow(): Clip | null {
  if (state.sourceStopped || !source) return null
  const now = source.now()
  const frames = ring.copyFrom(now - state.before)
  const clip = clips.create({
    frames,
    markAt: now,
    before: state.before,
    after: state.after,
    nominalFps: state.fps,
  })
  state.marks.unshift({
    id: ++markSeq,
    clipId: clip.id,
    at: now,
    frameNo: state.newestFrameNo,
    colorIndex: clip.colorIndex,
  })
  // While paused no post-mark frames arrive; collection stays open until resumed.
  notify()
  return clip
}

export function removeClip(id: string): void {
  clips.remove(id)
  state.marks = state.marks.filter((m) => m.clipId !== id)
  notify()
}

export function stopClipCollection(id: string): void {
  clips.finish(id, 'ended-by-user')
  notify()
}

export function exportClipText(clip: Clip): string {
  return JSON.stringify(clipToManifest(clip, colorName(clip.colorIndex)), null, 2)
}

export function exportFrameListText(clip: Clip): string {
  return clipToFrameList(clip, colorName(clip.colorIndex))
}

export function downloadText(filename: string, text: string, mime = 'text/plain'): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

export function trackFor(clip: Clip) {
  return clipTrack(clip, colorName(clip.colorIndex))
}

export function colorName(i: number): string {
  return `C${i + 1}`
}

export function ringFrames(): readonly SourceFrame[] {
  return ring.snapshot()
}
