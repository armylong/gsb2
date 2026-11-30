import type { TextHit } from '../types'

interface HighlightProps {
  text: string
  ranges: Array<{ start: number; end: number }>
  className?: string
}

function mergeRanges(ranges: Array<{ start: number; end: number }>): Array<{ start: number; end: number }> {
  const sorted = ranges.slice().sort((a, b) => a.start - b.start)
  const out: Array<{ start: number; end: number }> = []
  for (const r of sorted) {
    const last = out[out.length - 1]
    if (last && r.start <= last.end) {
      last.end = Math.max(last.end, r.end)
    } else {
      out.push({ ...r })
    }
  }
  return out
}

/** 按字符区间高亮，□ 等字符按普通字符处理 */
export function Highlight({ text, ranges, className }: HighlightProps) {
  if (ranges.length === 0) return <span className={className}>{text}</span>
  const merged = mergeRanges(ranges)
  const parts: JSX.Element[] = []
  let cursor = 0
  merged.forEach((r, i) => {
    if (r.start > cursor) parts.push(<span key={`t${i}`}>{text.slice(cursor, r.start)}</span>)
    parts.push(
      <mark key={`m${i}`} className="hl">
        {text.slice(r.start, r.end)}
      </mark>,
    )
    cursor = r.end
  })
  if (cursor < text.length) parts.push(<span key="tail">{text.slice(cursor)}</span>)
  return <span className={className}>{parts}</span>
}

const FIELD_LABEL: Record<TextHit['field'], string> = {
  inscription: '主读法命中',
  altInscription: '异读命中',
  title: '标题命中',
}

/** 单条命中解释小徽标 */
export function HitBadge({ hit }: { hit: TextHit }) {
  const cls =
    hit.field === 'altInscription' ? 'hit-badge hit-badge-alt' : hit.field === 'title' ? 'hit-badge hit-badge-title' : 'hit-badge'
  return (
    <span className={cls} title={hit.altNote}>
      {FIELD_LABEL[hit.field]}
      {hit.field === 'altInscription' ? '（第二种读法）' : ''}
      {hit.field === 'title' ? '（半句登记）' : ''}
    </span>
  )
}
