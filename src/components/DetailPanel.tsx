import { useState } from 'react'
import { SOURCES, RUBBINGS } from '../data'
import { siteName, siteRegion } from '../search'
import type { RubbingRow, SourceId, TextHit } from '../types'
import { Highlight } from './Highlight'

interface DetailPanelProps {
  row: RubbingRow
  onClose: () => void
}

const FIELD_LABEL: Record<TextHit['field'], string> = {
  inscription: '题字主读法',
  altInscription: '题字异读（第二种读法）',
  title: '登记标题（可能只有半句）',
}

/** 找出与当前记录「未确认同件」的配对记录，详情里互相点名 */
function findUncertainPeers(row: RubbingRow): RubbingRow[] {
  if (row.rubbing.relation !== 'uncertain') return []
  return RUBBINGS.filter(
    (r) => r.relation === 'uncertain' && r.id !== row.rubbing.id && r.siteId === row.rubbing.siteId,
  ).flatMap((r) => r.versions.map((v) => ({ rowId: `${r.id}::${v.source}`, rubbing: r, pinnedVersion: v, hits: [] })))
}

export function DetailPanel({ row, onClose }: DetailPanelProps) {
  const { rubbing } = row
  const [source, setSource] = useState<SourceId>(
    row.pinnedVersion?.source ?? rubbing.versions[0].source,
  )
  const version = rubbing.versions.find((v) => v.source === source) ?? rubbing.versions[0]
  const peers = findUncertainPeers(row)

  const hitsForVersion = row.hits.filter((h) => h.source === version.source)
  const hitGroups = new Map<string, TextHit[]>()
  for (const h of hitsForVersion) {
    const key = `${h.field}-${h.sourceText}`
    const arr = hitGroups.get(key) ?? []
    if (!arr.some((x) => x.start === h.start && x.end === h.end)) arr.push(h)
    hitGroups.set(key, arr)
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="拓片详情">
      <div className="modal">
        <header className="modal-head">
          <div>
            <h2>{version.title}</h2>
            <p className="modal-sub">
              {rubbing.era} · {siteName(rubbing.siteId)}（{siteRegion(rubbing.siteId)}）· 内部 ID {rubbing.id}
            </p>
          </div>
          <button type="button" className="btn btn-close" onClick={onClose} aria-label="关闭详情">
            关闭并回到刚才那一行
          </button>
        </header>

        {rubbing.versions.length > 1 && (
          <div className="source-tabs" role="tablist">
            {rubbing.versions.map((v) => (
              <button
                key={v.source}
                role="tab"
                aria-selected={v.source === source}
                className={v.source === source ? 'source-tab source-tab-on' : 'source-tab'}
                onClick={() => setSource(v.source)}
              >
                {SOURCES[v.source].name} · {v.catalogNo}
              </button>
            ))}
          </div>
        )}

        <div className="modal-body">
          <section className="detail-section">
            <h3>来源版字段</h3>
            <dl className="detail-fields">
              <dt>来源机构</dt>
              <dd>{SOURCES[version.source].name}</dd>
              <dt>该来源编号</dt>
              <dd>{version.catalogNo}</dd>
              <dt>登记标题</dt>
              <dd>
                <Highlight
                  text={version.title}
                  ranges={[...hitGroups.get(`title-${version.title}`) ?? []].map((h) => ({ start: h.start, end: h.end }))}
                />
              </dd>
            </dl>
            {version.inscriptions.map((ins, i) => (
              <div className="detail-inscription" key={i}>
                <p>
                  <strong>主读法：</strong>
                  <Highlight
                    text={ins.text}
                    ranges={[...(hitGroups.get(`inscription-${ins.text}`) ?? [])].map((h) => ({
                      start: h.start,
                      end: h.end,
                    }))}
                  />
                </p>
                {ins.altText && (
                  <p className="alt-line">
                    <strong>异读（第二种读法）：</strong>
                    <Highlight
                      text={ins.altText}
                      ranges={[...(hitGroups.get(`altInscription-${ins.altText}`) ?? [])].map((h) => ({
                        start: h.start,
                        end: h.end,
                      }))}
                    />
                  </p>
                )}
                {ins.altNote && <p className="alt-note">读法分歧说明：{ins.altNote}</p>}
              </div>
            ))}
            {version.note && <p className="card-note">版本备注：{version.note}</p>}
          </section>

          <section className="detail-section">
            <h3>为什么这条会命中</h3>
            {hitsForVersion.length === 0 ? (
              <p className="empty-hint">当前没有题字关键词（或该来源版字段未直接命中，可切换其他来源版查看）。</p>
            ) : (
              <ol className="hit-explain-list">
                {[...hitGroups.entries()].map(([key, group]) => {
                  const first = group[0]
                  return (
                    <li key={key} className="hit-explain-item">
                      <p>
                        <strong>{FIELD_LABEL[first.field]}</strong>
                        被查询词「<code>{first.query}</code>」命中，原文为：
                      </p>
                      <p className="hit-source-text">
                        <Highlight
                          text={first.sourceText}
                          ranges={group.map((g) => ({ start: g.start, end: g.end }))}
                        />
                      </p>
                      {first.field === 'altInscription' && (
                        <p className="alt-note">
                          注意：主读法里没有这个词，是按第二种读法命中的。{first.altNote}
                        </p>
                      )}
                      {first.field === 'title' && (
                        <p className="alt-note">登记标题只抄了半句，命中位置如上。</p>
                      )}
                    </li>
                  )
                })}
              </ol>
            )}
          </section>

          <section className="detail-section">
            <h3>同件关系</h3>
            {rubbing.relation === 'merged' && (
              <p>
                经考订与
                {rubbing.versions
                  .filter((v) => v.source !== source)
                  .map((v) => `${SOURCES[v.source].name}（编号 ${v.catalogNo}）`)
                  .join('、')}
                为同一件拓片，列表中已合并为一行，可在上方切换来源版字段。
              </p>
            )}
            {rubbing.relation === 'uncertain' && (
              <>
                <p className="uncertain-note">
                  本记录与下列条目可能是同件，但字口/缺字比对尚无定论，因此在结果里分别保留，不做合并：
                </p>
                <ul className="peer-list">
                  {peers.map((peer) => (
                    <li key={peer.rowId}>
                      {peer.pinnedVersion?.title}（{SOURCES[peer.pinnedVersion!.source].name} ·{' '}
                      {peer.pinnedVersion?.catalogNo}，内部 ID {peer.rubbing.id}）
                    </li>
                  ))}
                </ul>
              </>
            )}
            {rubbing.relation === 'single' && <p>仅一个来源有登记，暂无可合并或待确认的配对记录。</p>}
            {rubbing.note && <p className="card-note">考订备注：{rubbing.note}</p>}
          </section>
        </div>
      </div>
    </div>
  )
}
