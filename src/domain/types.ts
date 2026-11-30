export type AdvanceMode = 'auto' | 'manual' | 'skip'

export type ClockMode = 'steady' | 'wall'

export interface Speaker {
  id: string
  name: string
  role: string
  /** CSS colour used for the speaker's lane / chip. */
  color: string
}

export interface Segment {
  id: string
  speakerId: string
  title: string
  /** The short cue strip shown above the body copy. */
  cue: string
  text: string
  estimatedSeconds: number
  /** auto = 接着播; manual = 等手动确认; skip = 本轮跳过 */
  advance: AdvanceMode
}

export interface Script {
  id: string
  title: string
  /** Incremented by the editor on every content edit. */
  revision: number
  updatedAt: string
  speakers: Speaker[]
  segments: Segment[]
}

export interface ClockConfig {
  mode: ClockMode
  /** In steady mode a single tick may accrue at most this many ms. */
  maxFrameMs: number
  /** Deltas above this are flagged as background jumps either way. */
  jumpThresholdMs: number
}

export const DEFAULT_CLOCK: ClockConfig = {
  mode: 'steady',
  maxFrameMs: 1000,
  jumpThresholdMs: 2000,
}

export type SegmentField =
  | 'title'
  | 'text'
  | 'cue'
  | 'estimatedSeconds'
  | 'advance'
  | 'speakerId'
  | 'position'

export type ChangeKind = 'added' | 'removed' | 'modified' | 'moved'

export interface SegmentChange {
  id: string
  title: string
  kind: ChangeKind
  fields: SegmentField[]
  speakerName?: string
  /** Short human-readable before → after values for the changed fields. */
  details: string[]
  before?: Partial<Segment>
  after?: Partial<Segment>
}

export interface CurrentSegmentVerdict {
  id: string
  title: string | null
  exists: boolean
  fields: SegmentField[]
  changed: boolean
  canContinue: boolean
  reason: string
  /** Suggested segment when the current one can no longer be used. */
  fallbackSegmentId: string | null
  fallbackTitle: string | null
}

export interface RevisionDiff {
  fromRevision: number
  toRevision: number
  changes: SegmentChange[]
  added: SegmentChange[]
  removed: SegmentChange[]
  modified: SegmentChange[]
  moved: SegmentChange[]
  speakerNotes: string[]
  current: CurrentSegmentVerdict | null
  canContinue: boolean
  summary: string
}

export type RehearsalStatus = 'idle' | 'running' | 'paused' | 'ended'

export type EventType =
  | 'start'
  | 'pause'
  | 'resume'
  | 'advance'
  | 'auto-advance'
  | 'skip'
  | 'rewind'
  | 'jump-speaker'
  | 'jump-segment'
  | 'revision'
  | 'clock-jump'
  | 'end'
  | 'restore'

export interface RehearsalEvent {
  seq: number
  type: EventType
  /** Rehearsal-clock time of the event (ms since start). */
  atMs: number
  segmentId?: string
  segmentIds?: string[]
  fromIndex?: number
  toIndex?: number
  note?: string
}

export type SegmentOutcome =
  | 'auto'
  | 'confirmed'
  | 'skipped'
  | 'omitted'
  | 'jumped'
  | 'rewound'
  | 'ended'

export interface SegmentReportRow {
  index: number
  id: string
  title: string
  cue: string
  speakerId: string
  speakerName: string
  advance: AdvanceMode
  plannedMs: number
  actualMs: number
  deltaMs: number
  visits: number
  skips: number
  rewinds: number
  autoAdvances: number
  manualConfirms: number
  outcome: SegmentOutcome | 'not-visited' | 'in-progress'
  inProgress: boolean
}

export interface AuditEntry {
  atMs: number
  segmentId: string
  title: string
  reason: 'skip' | 'jump-speaker' | 'jump-segment'
  detail: string
}

export interface RewindAuditEntry {
  atMs: number
  fromSegmentId: string | null
  fromTitle: string
  toSegmentId: string
  toTitle: string
}

export interface RehearsalReport {
  generatedAtMs: number
  status: RehearsalStatus
  scriptTitle: string
  revision: number
  plannedMs: number
  actualMs: number
  remainingPlannedMs: number
  segmentCount: number
  visitedCount: number
  completedCount: number
  skippedCount: number
  rewindCount: number
  ignoredClockMs: number
  countedJumpMs: number
  rows: SegmentReportRow[]
  skipAudit: AuditEntry[]
  rewindAudit: RewindAuditEntry[]
  events: RehearsalEvent[]
}
