import { useEffect, useRef } from 'react'
import type { Label } from '../state/types'
import type { Match } from '../engine/types'
import type { RuleStatus } from '../state/useReplacer'

interface Props {
  label: Label
  matches: Match[]
  rules: { id: string; name: string }[]
  statuses: Record<string, RuleStatus>
  selection: ReadonlySet<string>
  jumpedMatchId?: string
  jumpNonce?: number
  jumpRuleId?: string
  onBodyChange: (id: string, body: string) => void
  onTitleChange: (id: string, title: string) => void
  onRemove: (id: string) => void
  onToggle: (matchId: string) => void
  onSetAll: (ids: string[], on: boolean) => void
  onJumpRule: (ruleId: string) => void
}

export function LabelCard(props: Props) {
  const {
    label,
    matches,
    rules,
    selection,
    jumpedMatchId,
    jumpNonce,
    jumpRuleId,
    onBodyChange,
    onTitleChange,
    onRemove,
    onToggle,
    onSetAll,
    onJumpRule,
  } = props

  const selectable = matches.filter((m) => !m.blocked)
  const selectableIds = selectable.map((m) => m.stableId)
  const selectedHere = selectableIds.filter((id) => selection.has(id))
  const allOn = selectableIds.length > 0 && selectedHere.length === selectableIds.length
  const ruleName = (id: string) => rules.find((r) => r.id === id)?.name ?? id
  const cardRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (jumpedMatchId && matches.some((m) => m.stableId === jumpedMatchId)) {
      cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }, [jumpedMatchId, jumpNonce, matches])

  return (
    <article ref={cardRef} className="panel label-card">
      <header className="panel-head">
        <input
          className="input label-title"
          value={label.title}
          onChange={(e) => onTitleChange(label.id, e.target.value)}
          aria-label="展签标题"
        />
        <button type="button" className="btn btn-mini btn-danger" onClick={() => onRemove(label.id)}>
          删除展签
        </button>
      </header>

      <div className="field">
        <label htmlFor={`body-${label.id}`}>原稿（可直接手动修改，受影响的勾选会自动失效）</label>
        <textarea
          id={`body-${label.id}`}
          className="input textarea"
          rows={4}
          value={label.body}
          onChange={(e) => onBodyChange(label.id, e.target.value)}
        />
      </div>

      <div className="hit-preview">
        <div className="hit-preview-head">
          <span>命中范围预览（{selectable.length} 处可应用，{matches.length - selectable.length} 处被压住）</span>
          {selectableIds.length > 0 && (
            <button
              type="button"
              className="btn btn-mini"
              onClick={() => onSetAll(selectableIds, !allOn)}
            >
              {allOn ? '全部取消' : '全选本签'}
            </button>
          )}
        </div>
        <HighlightedText text={label.body} matches={matches} />
      </div>

      {matches.length === 0 ? (
        <p className="empty-hint">当前规则在本签没有任何命中。</p>
      ) : (
        <ul className="match-list">
          {matches.map((m) => {
            const checked = selection.has(m.stableId)
            const jumped = jumpedMatchId === m.stableId || jumpRuleId === m.ruleId
            return (
              <li
                key={m.id}
                className={
                  'match-row' +
                  (m.blocked ? ' is-blocked' : '') +
                  (checked ? ' is-selected' : '') +
                  (jumped ? ' jump-flash' : '')
                }
                data-jump-nonce={jumped ? jumpNonce : undefined}
              >
                {m.blocked ? (
                  <span className="blocked-tag" title="与已接受的命中重叠，按固定顺序被压住，不会替换">
                    压住
                  </span>
                ) : (
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => onToggle(m.stableId)}
                    aria-label={`应用第 ${m.start + 1} 字起的命中`}
                  />
                )}

                <div className="match-body">
                  <div className="match-line">
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => onJumpRule(m.ruleId)}
                      title="跳到对应规则"
                    >
                      {ruleName(m.ruleId)}
                    </button>
                    <span className="match-range">
                      第 {m.start + 1}–{m.end} 字{m.zeroLength ? '（空命中·插入点）' : ''}
                    </span>
                  </div>
                  <div className="match-text">
                    <span className="match-old">
                      命中：<code>{m.zeroLength ? '∅（空）' : m.text}</code>
                    </span>
                    <span className="match-arrow">→</span>
                    <span className="match-new">
                      代入：<code>{m.replacement === '' ? '∅（空）' : m.replacement}</code>
                    </span>
                  </div>
                  {m.groups.length > 0 && (
                    <ul className="group-list">
                      {m.groups.map((g) => (
                        <li key={g.index}>
                          <code>${g.index}</code> = <code>{g.text === '' ? '∅（空）' : g.text}</code>
                          <span className="group-range">
                            （第 {g.start + 1}–{g.end} 字）
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {m.blocked && (
                    <p className="blocked-reason">
                      与更早接受的命中重叠
                      {m.blockedByRuleId ? `（压住它的规则：${ruleName(m.blockedByRuleId)}）` : ''}
                      ；调整规则顺序或勾选可改变结果。
                    </p>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </article>
  )
}

function HighlightedText({ text, matches }: { text: string; matches: Match[] }) {
  const accepted = matches
    .filter((m) => !m.blocked)
    .slice()
    .sort((a, b) => a.start - b.start)

  const nodes: React.ReactNode[] = []
  let prev = 0
  let key = 0
  for (const m of accepted) {
    if (m.start > prev) nodes.push(<span key={key++}>{text.slice(prev, m.start)}</span>)
    if (m.zeroLength) {
      nodes.push(
        <mark key={key++} className="hl hl-zero" title={`空命中（规则 ${m.ruleId}），替换将插入于此`}>
          <span className="zero-caret">⌇</span>
        </mark>,
      )
    } else {
      nodes.push(
        <mark key={key++} className="hl" title={`第 ${m.start + 1}–${m.end} 字`}>
          {text.slice(m.start, m.end)}
        </mark>,
      )
    }
    prev = Math.max(prev, m.end)
  }
  if (prev < text.length) nodes.push(<span key={key++}>{text.slice(prev)}</span>)

  return (
    <p className="highlighted-text" aria-label="命中范围高亮">
      {nodes.length > 0 ? nodes : <span>{text}</span>}
    </p>
  )
}
