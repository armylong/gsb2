import { SOURCES } from '../data'
import { siteName, siteRegion } from '../search'
import type { RubbingRow, SourceId, SourceVersion, TextHit } from '../types'
import { Highlight, HitBadge } from './Highlight'

const RELATION_BADGE: Record<RubbingRow['rubbing']['relation'], { text: string; cls: string } | null> = {
  merged: { text: '两源同件·已合并', cls: 'rel-badge rel-merged' },
  uncertain: { text: '疑似同件·未确认，分别保留', cls: 'rel-badge rel-uncertain' },
  single: null,
}

function rangesFor(hits: TextHit[], source: SourceId, field: TextHit['field'], text: string) {
  return hits
    .filter((h) => h.source === source && h.field === field && h.sourceText === text)
    .map((h) => ({ start: h.start, end: h.end }))
}

function uniqueHits(hits: TextHit[], source: SourceId): TextHit[] {
  const seen = new Set<string>()
  return hits.filter((h) => {
    if (h.source !== source) return false
    const key = `${h.field}-${h.sourceText}-${h.start}-${h.end}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

interface VersionBlockProps {
  version: SourceVersion
  hits: TextHit[]
  active: boolean
}

function VersionBlock({ version, hits, active }: VersionBlockProps) {
  const src = SOURCES[version.source]
  const vHits = uniqueHits(hits, version.source)
  return (
    <div className={active ? 'version-block' : 'version-block version-dimmed'}>
      <div className="version-head">
        <span className="source-name">{src.name}</span>
        <span className="catalog-no">编号 {version.catalogNo}</span>
        {!active && <span className="version-dim-tag">另一来源版</span>}
      </div>
      <div className="version-title">
        <span className="field-label">登记标题：</span>
        <Highlight text={version.title} ranges={rangesFor(hits, version.source, 'title', version.title)} />
      </div>
      {version.inscriptions.map((ins, i) => (
        <div className="inscription" key={i}>
          <div className="inscription-line">
            <span className="field-label">主读法：</span>
            <Highlight
              text={ins.text}
              ranges={rangesFor(hits, version.source, 'inscription', ins.text)}
            />
          </div>
          {ins.altText && (
            <div className="inscription-line alt-line">
              <span className="field-label">异　读：</span>
              <Highlight
                text={ins.altText}
                ranges={rangesFor(hits, version.source, 'altInscription', ins.altText)}
              />
              <span className="alt-note">{ins.altNote}</span>
            </div>
          )}
        </div>
      ))}
      {version.note && <p className="version-note">{version.note}</p>}
      {vHits.length > 0 && (
        <div className="hit-badges">
          {vHits.map((h, i) => (
            <HitBadge key={i} hit={h} />
          ))}
        </div>
      )}
    </div>
  )
}

interface RubbingCardProps {
  row: RubbingRow
  stashed: boolean
  activeSource: SourceId
  onSwitchSource: (rowId: string, source: SourceId) => void
  onToggleStash: (rowId: string) => void
  onOpenDetail: (rowId: string) => void
}

export function RubbingCard({
  row,
  stashed,
  activeSource,
  onSwitchSource,
  onToggleStash,
  onOpenDetail,
}: RubbingCardProps) {
  const { rubbing } = row
  const badge = RELATION_BADGE[rubbing.relation]
  const merged = rubbing.relation === 'merged'
  const shownVersion =
    row.pinnedVersion ?? rubbing.versions.find((v) => v.source === activeSource) ?? rubbing.versions[0]

  return (
    <article className={`rubbing-card${stashed ? ' is-stashed' : ''}`} data-rowid={row.rowId}>
      <header className="card-head">
        <button type="button" className="card-title-btn" onClick={() => onOpenDetail(row.rowId)}>
          <h3>{shownVersion.title}</h3>
        </button>
        {badge && <span className={badge.cls}>{badge.text}</span>}
      </header>

      <div className="card-meta">
        <span className="meta-item">年代：{rubbing.era}</span>
        <span className="meta-item">
          出土地：{siteName(rubbing.siteId)}
          <span className="meta-sub">（{siteRegion(rubbing.siteId)}）</span>
        </span>
        <span className="meta-item">内部 ID：{rubbing.id}</span>
      </div>

      {merged && (
        <div className="source-tabs" role="tablist" aria-label="切换来源版字段">
          {rubbing.versions.map((v) => (
            <button
              key={v.source}
              role="tab"
              aria-selected={v.source === shownVersion.source}
              className={v.source === shownVersion.source ? 'source-tab source-tab-on' : 'source-tab'}
              onClick={() => onSwitchSource(row.rowId, v.source)}
            >
              {SOURCES[v.source].short} · {v.catalogNo}
            </button>
          ))}
        </div>
      )}

      {merged ? (
        rubbing.versions.map((v) => (
          <VersionBlock key={v.source} version={v} hits={row.hits} active={v.source === shownVersion.source} />
        ))
      ) : (
        <VersionBlock version={shownVersion} hits={row.hits} active />
      )}

      {rubbing.note && <p className="card-note">考订备注：{rubbing.note}</p>}

      <footer className="card-actions">
        <button
          type="button"
          className={stashed ? 'btn btn-stash btn-stash-on' : 'btn btn-stash'}
          aria-pressed={stashed}
          onClick={() => onToggleStash(row.rowId)}
        >
          {stashed ? '✓ 已暂存候选（点按移除）' : '＋ 暂存为候选'}
        </button>
        <button type="button" className="btn btn-detail" onClick={() => onOpenDetail(row.rowId)}>
          打开详情与命中解释
        </button>
      </footer>
    </article>
  )
}
