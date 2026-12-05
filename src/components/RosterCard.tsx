import { roleExperience } from '../engine/explain'
import type { RoundRecord, Student } from '../engine/types'
import { Card, LevelDots } from './ui'
import { EyeOffIcon, UsersIcon } from './icons'

interface RosterCardProps {
  students: Student[]
  records: RoundRecord[]
  selectedIds: string[]
  removedIds: string[]
  onToggle: (id: string) => void
  onSelectAll: () => void
  onSelectNone: () => void
  onRemoveTemp: (id: string) => void
  onRestore: (id: string) => void
}

export function RosterCard({
  students,
  records,
  selectedIds,
  removedIds,
  onToggle,
  onSelectAll,
  onSelectNone,
  onRemoveTemp,
  onRestore,
}: RosterCardProps) {
  const selectedSet = new Set(selectedIds)
  const removedSet = new Set(removedIds)

  return (
    <Card
      id="roster-card"
      title={
        <>
          <UsersIcon width={18} height={18} />
          参与名单
        </>
      }
      extra={
        <span className="card__count" data-testid="roster-count">
          已勾 {selectedIds.length}/{students.length}
        </span>
      }
      className="roster-card"
    >
      <div className="roster-toolbar">
        <p className="hint-text">勾选今天到场的同学；每人显示熟悉度和两个位置的历史练习情况。</p>
        <div className="roster-toolbar__actions">
          <button type="button" className="link-btn" onClick={onSelectAll} data-testid="select-all">
            全选
          </button>
          <span className="divider-dot" />
          <button type="button" className="link-btn" onClick={onSelectNone} data-testid="select-none">
            清空
          </button>
        </div>
      </div>

      <ul className="roster" data-testid="roster">
        {students.map((s) => {
          const checked = selectedSet.has(s.id)
          const removed = removedSet.has(s.id)
          const leadCount = roleExperience(records, s.id, 'lead')
          const respCount = roleExperience(records, s.id, 'respond')
          const leadGap = leadCount === 0
          const respGap = respCount === 0
          return (
            <li
              key={s.id}
              className={[
                'roster-row',
                checked ? 'is-checked' : 'is-unchecked',
                removed ? 'is-removed' : '',
              ].join(' ')}
              data-testid={`student-row-${s.id}`}
            >
              <label className="roster-row__check">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => onToggle(s.id)}
                  data-testid={`student-check-${s.id}`}
                  aria-label={`${checked ? '取消勾选' : '勾选'} ${s.name}`}
                />
                <span className="custom-check" aria-hidden>
                  <svg viewBox="0 0 16 16" width="12" height="12">
                    <path d="M3 8.5 6.5 12 13 4.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
              </label>

              <div className="roster-row__main">
                <div className="roster-row__name-line">
                  <span className="student-name">{s.name}</span>
                  <LevelDots level={s.level} size="xs" />
                  {removed && (
                    <span className="temp-removed-tag" data-testid={`removed-tag-${s.id}`}>
                      <EyeOffIcon width={12} height={12} />
                      临时移出
                    </span>
                  )}
                </div>
                <div className="roster-row__meta">
                  <span className="student-tag">{s.tag}</span>
                </div>
                <div className="role-badges">
                  <span className={`role-history-badge role-history-badge--lead ${leadGap ? 'is-gap' : ''}`} title="起读位置的历史练习次数">
                    起读 {leadCount} 次
                    {leadGap ? <em>缺机会</em> : null}
                  </span>
                  <span className={`role-history-badge role-history-badge--respond ${respGap ? 'is-gap' : ''}`} title="接读位置的历史练习次数">
                    接读 {respCount} 次
                    {respGap ? <em>缺机会</em> : null}
                  </span>
                </div>
              </div>

              <div className="roster-row__action">
                {removed ? (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => onRestore(s.id)}
                    data-testid={`restore-student-${s.id}`}
                  >
                    恢复
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => onRemoveTemp(s.id)}
                    disabled={!checked}
                    title="先锁定一对后，可把某位同学临时移走再重排"
                    data-testid={`remove-student-${s.id}`}
                  >
                    临时移出
                  </button>
                )}
              </div>
            </li>
          )
        })}
      </ul>

      <p className="hint-text hint-text--foot">
        橙色「缺」表示这位同学还没练过该位置，排法会优先把他/她安排到那个位置。「临时移出」用于锁定一对后突然少人的重排场景。
      </p>
    </Card>
  )
}
