import { studentName } from '../engine/explain'
import type { RoundRecord, Student } from '../engine/types'
import { Card, RolePill } from './ui'
import { BookIcon, CheckIcon, HistoryIcon, RotateIcon } from './icons'
import { useState } from 'react'

interface HistoryPanelProps {
  records: RoundRecord[]
  students: Student[]
  activeId: string
  onSelect: (id: string) => void
  onResetExtra: () => void
}

export function HistoryPanel({ records, students, activeId, onSelect, onResetExtra }: HistoryPanelProps) {
  const active = records.find((r) => r.id === activeId) ?? records[0]
  const [confirmReset, setConfirmReset] = useState(false)
  const extraCount = records.filter((r) => !r.seeded).length

  return (
    <Card
      id="history-card"
      title={
        <>
          <HistoryIcon width={18} height={18} />
          演练记录与排法依据
        </>
      }
      extra={
        extraCount > 0 ? (
          <button
            type="button"
            className={`btn btn--ghost btn--sm ${confirmReset ? 'btn--danger' : ''}`}
            data-testid="reset-records"
            onClick={() => {
              if (confirmReset) {
                onResetExtra()
                setConfirmReset(false)
              } else {
                setConfirmReset(true)
                window.setTimeout(() => setConfirmReset(false), 3000)
              }
            }}
          >
            <RotateIcon width={13} height={13} />
            {confirmReset ? '再点一次，清空本次确认' : '清空本次记录'}
          </button>
        ) : undefined
      }
      className="history-card"
    >
      <p className="hint-text">
        最近两轮是内置的已确认演练；在上方把本轮排法点「确认计入记录」后，才会追加到这里并成为以后避重的依据。
        改规则重新看本轮，不会改动已经确认的历史。
      </p>

      <div className="record-tabs" role="tablist" aria-label="演练轮次" data-testid="record-tabs">
        {records.map((r) => (
          <button
            key={r.id}
            role="tab"
            aria-selected={r.id === active.id}
            type="button"
            className={`record-tab ${r.id === active.id ? 'is-active' : ''}`}
            onClick={() => onSelect(r.id)}
            data-testid={`record-tab-${r.id}`}
          >
            <span className="record-tab__title">{r.title}</span>
            <span className="record-tab__date">{r.dateLabel}</span>
            {r.seeded ? <span className="record-tab__tag">内置</span> : <span className="record-tab__tag record-tab__tag--new">已确认</span>}
          </button>
        ))}
      </div>

      <div className="record-detail" data-testid="record-detail" key={active.id}>
        <div className="record-detail__head">
          <div>
            <h3 className="record-detail__title">{active.title}</h3>
            <p className="record-detail__date">{active.dateLabel}</p>
          </div>
          <div className="record-detail__meta">
            <span className="meta-pill">抽签号 {active.seed}</span>
            <span className="meta-pill">{active.participantIds.length} 人参与</span>
            {active.observerId && <span className="meta-pill meta-pill--warn">旁听：{studentName(students, active.observerId)}</span>}
          </div>
        </div>

        <p className="record-summary" data-testid="record-summary">
          <BookIcon width={15} height={15} />
          {active.summary}
        </p>

        <div className="record-pairs" data-testid="record-pairs">
          {active.pairs.map((p, i) => (
            <div className="record-pair-row" key={i} data-testid={`record-pair-${i}`}>
              <span className="record-pair-row__index">{i + 1}</span>
              <RolePill role="lead">{studentName(students, p.lead)}</RolePill>
              <span className="record-pair-row__arrow">→</span>
              <RolePill role="respond">{studentName(students, p.respond)}</RolePill>
            </div>
          ))}
        </div>

        <div className="why-box" data-testid="why-box">
          <h4 className="why-box__title">
            <CheckIcon width={15} height={15} />
            当时为什么这样排
          </h4>
          <ul className="why-list">
            {active.reasons.map((line, i) => {
              const sub = line.startsWith('　·')
              const text = sub ? line.replace(/^　·\s?/, '') : line
              return sub ? (
                <li key={i} className="why-list__sub">
                  {text}
                </li>
              ) : (
                <li key={i} className="why-list__item">
                  {text}
                </li>
              )
            })}
          </ul>
        </div>
      </div>
    </Card>
  )
}
