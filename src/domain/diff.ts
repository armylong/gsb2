import type {
  CurrentSegmentVerdict,
  RevisionDiff,
  Script,
  Segment,
  SegmentChange,
  SegmentField,
} from './types'

const FIELD_ORDER: SegmentField[] = [
  'position',
  'speakerId',
  'title',
  'cue',
  'text',
  'estimatedSeconds',
  'advance',
]

/** A change to any of these makes the in-flight paragraph a different piece of copy. */
const CONTINUATION_BLOCKING: SegmentField[] = ['text', 'cue', 'title']

function fmtSeconds(value: number | undefined): string {
  if (value === undefined) return '—'
  const m = Math.floor(value / 60)
  const s = Math.round(value % 60)
  return m > 0 ? `${m}分${String(s).padStart(2, '0')}秒` : `${s}秒`
}

function excerpt(value: string | undefined, max = 34): string {
  if (!value) return '（空）'
  const clean = value.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max)}…` : clean
}

function snapshot(segment: Segment): Partial<Segment> {
  return {
    id: segment.id,
    speakerId: segment.speakerId,
    title: segment.title,
    cue: segment.cue,
    text: segment.text,
    estimatedSeconds: segment.estimatedSeconds,
    advance: segment.advance,
  }
}

function speakerName(script: Script, id: string): string {
  return script.speakers.find((s) => s.id === id)?.name ?? id
}

function describeField(
  field: SegmentField,
  before: Segment,
  after: Segment,
  beforeScript: Script,
  afterScript: Script,
): string {
  switch (field) {
    case 'text':
      return `正文 ${before.text.trim().length} → ${after.text.trim().length} 字：“${excerpt(after.text, 26)}”`
    case 'cue':
      return `提示条 “${excerpt(before.cue, 18)}” → “${excerpt(after.cue, 18)}”`
    case 'title':
      return `标题 “${excerpt(before.title, 18)}” → “${excerpt(after.title, 18)}”`
    case 'estimatedSeconds':
      return `预估 ${fmtSeconds(before.estimatedSeconds)} → ${fmtSeconds(after.estimatedSeconds)}`
    case 'advance':
      return `推进方式 ${before.advance === 'auto' ? '接着播' : '等确认'} → ${
        after.advance === 'auto' ? '接着播' : '等确认'
      }`
    case 'speakerId':
      return `讲者 ${speakerName(beforeScript, before.speakerId)} → ${speakerName(
        afterScript,
        after.speakerId,
      )}`
    case 'position':
      return `顺序 ${beforeScript.segments.findIndex((s) => s.id === before.id) + 1} → ${
        afterScript.segments.findIndex((s) => s.id === after.id) + 1
      }`
    default:
      return field
  }
}

function diffSegment(
  before: Segment,
  after: Segment,
  beforeScript: Script,
  afterScript: Script,
): SegmentChange | null {
  const fields: SegmentField[] = []
  if (beforeScript.segments.findIndex((s) => s.id === before.id) !== afterScript.segments.findIndex((s) => s.id === after.id)) {
    fields.push('position')
  }
  if (before.speakerId !== after.speakerId) fields.push('speakerId')
  if (before.title !== after.title) fields.push('title')
  if (before.cue !== after.cue) fields.push('cue')
  if (normalise(before.text) !== normalise(after.text)) fields.push('text')
  if (before.estimatedSeconds !== after.estimatedSeconds) fields.push('estimatedSeconds')
  if (before.advance !== after.advance) fields.push('advance')
  if (fields.length === 0) return null

  const ordered = FIELD_ORDER.filter((f) => fields.includes(f))
  const contentChanged = ordered.some((f) => CONTINUATION_BLOCKING.includes(f))
  const kind: SegmentChange['kind'] = contentChanged
    ? 'modified'
    : ordered.includes('position')
      ? 'moved'
      : 'modified'

  return {
    id: after.id,
    title: after.title,
    kind,
    fields: ordered,
    speakerName: speakerName(afterScript, after.speakerId),
    details: ordered
      .filter((f) => f !== 'position')
      .map((f) => describeField(f, before, after, beforeScript, afterScript)),
    before: snapshot(before),
    after: snapshot(after),
  }
}

function normalise(text: string): string {
  // Reflow-only edits (trailing spaces, CRLF) are not content changes.
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, '').replace(/^[ \t]+/g, ''))
    .join('\n')
    .trim()
}

/**
 * Compare the revision currently loaded in the rehearsal with the latest saved
 * draft. The result is deliberately message-free of UI concerns so it can be
 * rendered in a banner, a dialog, or a report.
 */
export function diffScripts(
  before: Script,
  after: Script,
  currentSegmentId: string | null,
): RevisionDiff {
  const beforeById = new Map(before.segments.map((s) => [s.id, s]))
  const afterById = new Map(after.segments.map((s) => [s.id, s]))
  const changes: SegmentChange[] = []

  for (const segment of after.segments) {
    const prev = beforeById.get(segment.id)
    if (!prev) {
      changes.push({
        id: segment.id,
        title: segment.title,
        kind: 'added',
        fields: ['title', 'text', 'cue', 'estimatedSeconds', 'advance', 'speakerId', 'position'],
        speakerName: speakerName(after, segment.speakerId),
        details: [`新增段落 “${excerpt(segment.title, 20)}”`],
        after: snapshot(segment),
      })
      continue
    }
    const change = diffSegment(prev, segment, before, after)
    if (change) changes.push(change)
  }

  for (const segment of before.segments) {
    if (!afterById.has(segment.id)) {
      changes.push({
        id: segment.id,
        title: segment.title,
        kind: 'removed',
        fields: ['position'],
        speakerName: speakerName(before, segment.speakerId),
        details: [`删除了段落 “${excerpt(segment.title, 20)}”`],
        before: snapshot(segment),
      })
    }
  }

  changes.sort((a, b) => {
    const ai = after.segments.findIndex((s) => s.id === a.id)
    const bi = after.segments.findIndex((s) => s.id === b.id)
    if (ai === -1 && bi === -1) return 0
    if (ai === -1) return 1
    if (bi === -1) return -1
    return ai - bi
  })

  const current = currentSegmentId
    ? judgeCurrentSegment(currentSegmentId, changes, before, after)
    : null

  const added = changes.filter((c) => c.kind === 'added')
  const removed = changes.filter((c) => c.kind === 'removed')
  const modified = changes.filter((c) => c.kind === 'modified')
  const moved = changes.filter((c) => c.kind === 'moved')

  const parts: string[] = []
  if (added.length) parts.push(`新增 ${added.length} 段`)
  if (removed.length) parts.push(`删除 ${removed.length} 段`)
  if (modified.length) parts.push(`改写 ${modified.length} 段`)
  if (moved.length) parts.push(`调序 ${moved.length} 段`)

  const speakerNotes: string[] = []
  const beforeSpeakers = new Set(before.speakers.map((s) => s.id))
  const afterSpeakers = new Set(after.speakers.map((s) => s.id))
  for (const s of after.speakers) {
    if (!beforeSpeakers.has(s.id)) speakerNotes.push(`新增讲者 ${s.name}`)
    else {
      const prev = before.speakers.find((p) => p.id === s.id)!
      if (prev.name !== s.name) speakerNotes.push(`讲者改名 ${prev.name} → ${s.name}`)
    }
  }
  for (const s of before.speakers) {
    if (!afterSpeakers.has(s.id)) speakerNotes.push(`移除讲者 ${s.name}`)
  }

  return {
    fromRevision: before.revision,
    toRevision: after.revision,
    changes,
    added,
    removed,
    modified,
    moved,
    speakerNotes,
    current,
    canContinue: current ? current.canContinue : true,
    summary: parts.length ? parts.join('，') : '无可识别的段落变化',
  }
}

function judgeCurrentSegment(
  currentSegmentId: string,
  changes: SegmentChange[],
  before: Script,
  after: Script,
): CurrentSegmentVerdict {
  const change = changes.find((c) => c.id === currentSegmentId)
  const beforeSegment = before.segments.find((s) => s.id === currentSegmentId)
  const afterSegment = after.segments.find((s) => s.id === currentSegmentId)

  if (!change) {
    return {
      id: currentSegmentId,
      title: afterSegment?.title ?? beforeSegment?.title ?? null,
      exists: !!afterSegment,
      fields: [],
      changed: false,
      canContinue: !!afterSegment,
      reason: '当前段落未受改稿影响，可原地继续。',
      fallbackSegmentId: currentSegmentId,
      fallbackTitle: afterSegment?.title ?? null,
    }
  }

  if (!afterSegment) {
    const fallback = suggestFallback(currentSegmentId, before, after)
    return {
      id: currentSegmentId,
      title: beforeSegment?.title ?? change.title,
      exists: false,
      fields: change.fields,
      changed: true,
      canContinue: false,
      reason: `当前段落“${change.title}”已被删除，无法接着播。`,
      fallbackSegmentId: fallback?.id ?? null,
      fallbackTitle: fallback?.title ?? null,
    }
  }

  const blocking = change.fields.filter((f) => CONTINUATION_BLOCKING.includes(f))
  if (blocking.length > 0) {
    return {
      id: currentSegmentId,
      title: afterSegment.title,
      exists: true,
      fields: change.fields,
      changed: true,
      canContinue: false,
      reason: `当前段落的${blocking
        .map((f) => (f === 'text' ? '正文' : f === 'cue' ? '提示条' : '标题'))
        .join('、')}已改动，无法从段中接着播；接收后停在改后版本的本段，建议重新起读，已累计的时间保留。`,
      fallbackSegmentId: currentSegmentId,
      fallbackTitle: afterSegment.title,
    }
  }

  return {
    id: currentSegmentId,
    title: afterSegment.title,
    exists: true,
    fields: change.fields,
    changed: true,
    canContinue: true,
    reason: '当前段落只调整了时长/推进方式/顺序，剩余时间会按新时长重算，可接着当前段。',
    fallbackSegmentId: currentSegmentId,
    fallbackTitle: afterSegment.title,
  }
}

function suggestFallback(
  currentSegmentId: string,
  before: Script,
  after: Script,
): Segment | undefined {
  const oldIndex = before.segments.findIndex((s) => s.id === currentSegmentId)
  if (oldIndex === -1) return after.segments[0]
  for (let i = oldIndex + 1; i < before.segments.length; i++) {
    const candidate = after.segments.find((s) => s.id === before.segments[i].id)
    if (candidate) return candidate
  }
  for (let i = oldIndex - 1; i >= 0; i--) {
    const candidate = after.segments.find((s) => s.id === before.segments[i].id)
    if (candidate) return candidate
  }
  return after.segments[0]
}

export { fmtSeconds, excerpt }
