/** One frame produced by the local simulated source. */
export interface SourceFrame {
  /** Monotonic frame number; skips when the source is told to drop frames. */
  frameNo: number
  /** Recorded source time, in seconds since the source started. */
  t: number
  /** Number of frames deliberately skipped immediately before this frame. */
  gapBefore: number
  /** Wall-clock capture time (ms) — only for diagnostics, never used as duration. */
  capturedAt: number
}

export type ClipStatus = 'collecting' | 'complete' | 'truncated'

export type ClipEndReason = 'reached-mark-end' | 'source-stopped' | 'ended-by-user'

export interface Clip {
  id: string
  /** Stable categorical color slot (0-7). */
  colorIndex: number
  /** The recorded instant the teacher pressed the mark key. */
  markAt: number
  /** Requested pre-roll (seconds before the mark). */
  before: number
  /** Requested post-roll (seconds after the mark). */
  after: number
  /** Requested bounds in recorded source time. May extend past real data. */
  requestedStart: number
  requestedEnd: number
  /** Frames copied at mark time (pre-roll). Never touched by ring eviction. */
  frames: SourceFrame[]
  status: ClipStatus
  createdAt: number
  endedAt?: number
  endReason?: ClipEndReason
  /** Frame rate (fps) nominal at creation, used for coverage slots. */
  nominalFps: number
}

export interface Gap {
  /** Recorded-time seconds, absolute. */
  start: number
  end: number
  duration: number
  /** Frame number of the frame immediately after the hole, if known. */
  nextFrameNo: number | null
  /** Frame number of the frame immediately before the hole, if known. */
  prevFrameNo: number | null
  /** Number of source frames skipped (from source metadata). */
  skippedFrames: number
}

export interface Coverage {
  requestedSpan: number
  /** Portion of the requested span with a frame covering it. */
  covered: number
  headMissing: number
  tailMissing: number
  internalGapTotal: number
  frameCount: number
  firstT: number | null
  lastT: number | null
  firstFrameNo: number | null
  lastFrameNo: number | null
  gaps: Gap[]
  largestGap: Gap | null
}

/** A normalized, playable sequence used by both clip review and manifest review. */
export interface TrackFrame {
  frameNo: number
  /** Absolute recorded time (seconds). */
  t: number
  /** Seconds from the sequence origin. */
  offset: number
  gapBefore: number
}

export interface PlaybackTrack {
  title: string
  /** Sequence origin / requested start, absolute recorded seconds. */
  origin: number
  /** Requested end, absolute recorded seconds. */
  end: number
  markAt: number | null
  frameDuration: number
  frames: TrackFrame[]
  gaps: Gap[]
  headMissing: number
  tailMissing: number
  /** Human-readable provenance ("片段 …" / "清单 …"). */
  sourceLabel: string
}
