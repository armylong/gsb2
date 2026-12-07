import type { Clip, Gap, PlaybackTrack, TrackFrame } from './types'
import { clipCoverage } from './coverage'

export interface Manifest {
  format: 'framewatch-manifest'
  version: 1
  clipId: string
  markAt: number
  requestedStart: number
  requestedEnd: number
  frameDuration: number
  frames: TrackFrame[]
  gaps: Gap[]
  note?: string
}

/** Build the playable sequence for a clip, keeping absolute + in-clip time. */
export function clipTrack(clip: Clip, colorName: string): PlaybackTrack {
  const cov = clipCoverage(clip)
  const frameDuration = 1 / clip.nominalFps
  // The track always spans the *requested* window. What is missing inside it
  // is reported by gaps / headMissing / tailMissing, never by quietly shortening
  // the clip: a truncated clip and its exported manifest must reproduce the same
  // timeline, including where the frames stop.
  const end = clip.requestedEnd
  const frames: TrackFrame[] = clip.frames.map((f) => ({
    frameNo: f.frameNo,
    t: f.t,
    offset: f.t - clip.requestedStart,
    gapBefore: f.gapBefore,
  }))
  const statusText = clip.status === 'complete' ? '已完成' : clip.status === 'truncated' ? '未收满' : '收集中'
  return {
    title: `${colorName} · ${statusText}`,
    origin: clip.requestedStart,
    end,
    markAt: clip.markAt,
    frameDuration,
    frames,
    gaps: cov.gaps,
    headMissing: cov.headMissing,
    tailMissing: cov.tailMissing,
    sourceLabel: `片段 ${clip.id}`,
  }
}

export function clipToManifest(clip: Clip, colorName: string): Manifest {
  const track = clipTrack(clip, colorName)
  return {
    format: 'framewatch-manifest',
    version: 1,
    clipId: clip.id,
    markAt: clip.markAt,
    requestedStart: track.origin,
    requestedEnd: clip.requestedEnd,
    frameDuration: track.frameDuration,
    frames: track.frames,
    gaps: track.gaps,
    note: `FrameWatch 帧清单 · 请求 ${clip.before}s 前 / ${clip.after}s 后 · ${track.frames.length} 帧`,
  }
}

export function manifestToTrack(m: Manifest, label: string): PlaybackTrack {
  const frames = m.frames.map((f) => ({ ...f }))
  const origin = m.requestedStart
  for (const f of frames) f.offset = f.t - origin
  const first = frames[0]
  const last = frames[frames.length - 1]
  return {
    title: `清单 · ${frames.length} 帧 · ${(m.requestedEnd - m.requestedStart).toFixed(2)}s`,
    origin,
    end: m.requestedEnd,
    markAt: m.markAt >= origin && m.markAt <= m.requestedEnd ? m.markAt : null,
    frameDuration: m.frameDuration,
    frames,
    gaps: m.gaps.map((g) => ({ ...g })),
    headMissing: first ? edgeMissing(first.t - origin, m.frameDuration) : m.requestedEnd - origin,
    tailMissing: last ? edgeMissing(m.requestedEnd - (last.t + m.frameDuration), m.frameDuration) : 0,
    sourceLabel: label,
  }
}

/** Human-readable TSV frame list; also accepted by parseFrameList on import. */
export function clipToFrameList(clip: Clip, colorName: string): string {
  const track = clipTrack(clip, colorName)
  const head = [
    '# FrameWatch 帧清单 v1',
    `# clipId\t${clip.id}`,
    `# color\t${colorName}`,
    `# markAt\t${clip.markAt.toFixed(4)}`,
    `# requestedStart\t${clip.requestedStart.toFixed(4)}`,
    `# requestedEnd\t${clip.requestedEnd.toFixed(4)}`,
    `# frameDuration\t${track.frameDuration.toFixed(6)}`,
    `# frames\t${track.frames.length}`,
    '# 列: index\tframeNo\t原时间(s)\t片段内(s)\t间隔帧数\t离标记(s)',
  ]
  const rows = track.frames.map((f, i) => {
    const fromMark = f.t - clip.markAt
    return [i + 1, f.frameNo, f.t.toFixed(4), f.offset.toFixed(4), f.gapBefore, (fromMark >= 0 ? '+' : '') + fromMark.toFixed(4)].join('\t')
  })
  return [...head, ...rows].join('\n') + '\n'
}

function edgeMissing(raw: number, frameDuration: number): number {
  // Same rule as coverage: a shortfall under 1.5 frame intervals is sampling edge.
  return raw > 0 && raw >= frameDuration * 1.5 ? raw : 0
}

export interface ManifestParseResult {
  ok: true
  manifest: Manifest
  warnings: string[]
}
export interface ManifestParseError {
  ok: false
  error: string
}

/** Tolerant parser for both the exported TSV frame list and the JSON manifest. */
function parseFrameList(text: string): ManifestParseResult | ManifestParseError {
  const meta: Record<string, string> = {}
  const frames: TrackFrame[] = []
  const warnings: string[] = []
  const lines = text.split(/\r?\n/)
  for (const line of lines) {
    if (!line.trim()) continue
    if (line.startsWith('#')) {
      const body = line.slice(1)
      const [k, ...rest] = body.split('\t')
      if (k && rest.length) meta[k.trim()] = rest.join('\t').trim()
      continue
    }
    if (/^index\b/i.test(line)) continue
    const cols = (line.includes('\t') ? line.split('\t') : line.split(/\s{2,}|,|;/))
      .map((c) => c.trim())
      .filter((c) => c.length)
    if (!cols.length) continue

    // Column layouts, widest first: index,frameNo,t,offset,gap,fromMark // frameNo,t,gap // frameNo,t
    let frameNo = NaN
    let t = NaN
    let gapBefore = 0
    const n = cols.length
    const num = (i: number) => Number(cols[i]!.replace(/s$/, ''))
    if (n >= 6 && Number.isFinite(num(1)) && Number.isFinite(num(2))) {
      frameNo = num(1)
      t = num(2)
      gapBefore = Number.isFinite(num(4)) ? Math.max(0, num(4)) : 0
    } else if (n >= 3 && Number.isFinite(num(0)) && Number.isFinite(num(1))) {
      frameNo = num(0)
      t = num(1)
      gapBefore = Number.isFinite(num(2)) ? Math.max(0, num(2)) : 0
    } else if (n >= 2) {
      frameNo = num(0)
      t = num(1)
    }
    if (!Number.isFinite(frameNo) || !Number.isFinite(t)) {
      warnings.push(`忽略无法解析的行：${line.slice(0, 40)}`)
      continue
    }
    if (frames.length && t <= frames[frames.length - 1]!.t) {
      warnings.push(`第 ${frames.length + 1} 帧时间未递增，已保留但间隔可能不可靠`)
    }
    frames.push({ frameNo, t, offset: 0, gapBefore })
  }
  if (!frames.length) return { ok: false, error: '没有可解析的帧行（每行至少需要 frameNo 与时间）' }

  const requestedStart = numOr(meta.requestedStart, frames[0]!.t)
  const requestedEnd = numOr(meta.requestedEnd, frames[frames.length - 1]!.t)
  if (requestedEnd <= requestedStart) return { ok: false, error: 'requestedEnd 必须大于 requestedStart' }
  const frameDuration = numOr(meta.frameDuration, 1 / 25)
  for (const f of frames) f.offset = f.t - requestedStart
  const gaps: Gap[] = []
  for (let i = 1; i < frames.length; i += 1) {
    const a = frames[i - 1]!
    const b = frames[i]!
    if (b.gapBefore > 0 || b.t - a.t > frameDuration * 1.5) {
      gaps.push({
        start: a.t + frameDuration,
        end: b.t,
        duration: Math.max(0, b.t - a.t - frameDuration),
        nextFrameNo: b.frameNo,
        prevFrameNo: a.frameNo,
        skippedFrames: Math.max(1, b.gapBefore || Math.round((b.t - a.t) / frameDuration) - 1),
      })
    }
  }
  return {
    ok: true,
    warnings,
    manifest: {
      format: 'framewatch-manifest',
      version: 1,
      clipId: meta.clipId ?? 'imported',
      markAt: numOr(meta.markAt, requestedStart),
      requestedStart,
      requestedEnd,
      frameDuration,
      frames,
      gaps,
    },
  }
}

function numOr(raw: string | undefined, fallback: number): number {
  const n = Number(raw)
  return Number.isFinite(n) ? n : fallback
}

export function parseManifest(text: string): ManifestParseResult | ManifestParseError {
  const trimmed = text.trim()
  if (!trimmed) return { ok: false, error: '内容为空' }
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return parseFrameList(trimmed)
  }
  let raw: unknown
  try {
    raw = JSON.parse(trimmed)
  } catch (e) {
    return { ok: false, error: `JSON 无法解析：${(e as Error).message}` }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: '顶层不是 JSON 对象' }
  }
  const obj = raw as Record<string, unknown>
  const warnings: string[] = []
  if (obj.format !== 'framewatch-manifest') warnings.push('format 不是 framewatch-manifest，按可读清单尽量解析')
  const rawFrames = obj.frames
  if (!Array.isArray(rawFrames) || !rawFrames.length) return { ok: false, error: 'frames 为空或缺失' }

  const frames: TrackFrame[] = []
  for (let i = 0; i < rawFrames.length; i += 1) {
    const f = rawFrames[i] as Record<string, unknown> | null
    if (!f || typeof f !== 'object') return { ok: false, error: `第 ${i + 1} 项不是对象` }
    const frameNo = Number(f.frameNo)
    const t = Number(f.t)
    if (!Number.isFinite(frameNo) || !Number.isFinite(t)) {
      return { ok: false, error: `第 ${i + 1} 帧缺少有效 frameNo / t` }
    }
    if (frames.length && t <= frames[frames.length - 1]!.t) {
      warnings.push(`第 ${i + 1} 帧时间未递增，已保留但间隔可能不可靠`)
    }
    frames.push({ frameNo, t, offset: 0, gapBefore: Number(f.gapBefore) || 0 })
  }
  const requestedStart = Number.isFinite(Number(obj.requestedStart)) ? Number(obj.requestedStart) : frames[0]!.t
  const requestedEnd = Number.isFinite(Number(obj.requestedEnd)) ? Number(obj.requestedEnd) : frames[frames.length - 1]!.t
  if (requestedEnd <= requestedStart) return { ok: false, error: 'requestedEnd 必须大于 requestedStart' }
  const frameDuration = Number.isFinite(Number(obj.frameDuration)) && Number(obj.frameDuration) > 0
    ? Number(obj.frameDuration)
    : 1 / 25
  for (const f of frames) f.offset = f.t - requestedStart
  const gaps: Gap[] = Array.isArray(obj.gaps) ? (obj.gaps as Gap[]).map((g) => ({ ...g })) : []
  const markAt = Number.isFinite(Number(obj.markAt)) ? Number(obj.markAt) : requestedStart
  return {
    ok: true,
    warnings,
    manifest: {
      format: 'framewatch-manifest',
      version: 1,
      clipId: String(obj.clipId ?? 'imported'),
      markAt,
      requestedStart,
      requestedEnd,
      frameDuration,
      frames,
      gaps,
    },
  }
}
