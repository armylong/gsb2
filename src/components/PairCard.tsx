import { roleExperience, studentName } from '../engine/explain'
import type { PairFlag, RepeatDetail, RolePair, RoundRecord, Student } from '../engine/types'
import { LevelDots, RolePill } from './ui'
import { ArrowRightIcon, CheckIcon, LockIcon, UnlockIcon } from './icons'

interface PairCardProps {
  pair: RolePair
  pairIndex: number
  candidateIndex: number
  students: Student[]
  records: RoundRecord[]
  flag?: PairFlag
  repeat?: RepeatDetail
  preserved: boolean
  onToggleLock: (pair: RolePair) => void
}

function PersonBlock({
  studentId,
  role,
  students,
  records,
}: {
  studentId: string
  role: 'lead' | 'respond'
  students: Student[]
  records: RoundRecord[]
}) {
  const stu = students.find((s) => s.id === studentId)
  const count = roleExperience(records, studentId, role)
  const isNew = count === 0
  return (
    <div className={`person-block person-block--${role}`}>
      <RolePill role={role} />
      <div className="person-block__name">
        <span className="student-name">{stu?.name ?? studentId}</span>
        {isNew && <span className="novel-tag" title="这位同学还没有练过这个位置，本方案优先给到机会">新位置机会</span>}
      </div>
      <div className="person-block__meta">
        {stu ? <LevelDots level={stu.level} size="xs" /> : null}
        <span className="person-level-text">{stu?.level ?? '-'} 级</span>
        <span className={`person-role-count ${isNew ? 'is-new' : ''}`}>
          {role === 'lead' ? '起读' : '接读'} {count} 次
        </span>
      </div>
    </div>
  )
}

export function PairCard({
  pair,
  pairIndex,
  candidateIndex,
  students,
  records,
  flag,
  repeat,
  preserved,
  onToggleLock,
}: PairCardProps) {
  const key = `${pair.lead}|${pair.respond}`
  const locked = flag?.locked ?? false
  return (
    <article
      className={[
        'pair-card',
        repeat ? 'pair-card--repeat' : '',
        locked ? 'pair-card--locked' : '',
        preserved ? 'pair-card--preserved' : '',
      ].join(' ')}
      data-testid={`pair-${candidateIndex}-${pairIndex}`}
    >
      <div className="pair-card__top">
        <span className="pair-card__index">第 {pairIndex + 1} 组</span>
        <div className="pair-card__flags">
          {locked && (
            <span className="flag flag--lock">
              <LockIcon width={12} height={12} />
              已锁定{flag?.roleFixed ? '·位置已定' : ''}
            </span>
          )}
          {flag?.must && (
            <span className="flag flag--must">
              <CheckIcon width={12} height={12} />
              约定同组
            </span>
          )}
          {preserved && (
            <span className="flag flag--keep">
              <CheckIcon width={12} height={12} />
              沿用上版
            </span>
          )}
          <button
            type="button"
            className={`lock-btn ${locked ? 'is-on' : ''}`}
            onClick={() => onToggleLock(pair)}
            data-testid={`lock-${candidateIndex}-${key}`}
            title={locked ? '取消这对的锁定' : '把这一对（含当前位置）锁定为说定的组合'}
          >
            {locked ? <UnlockIcon width={13} height={13} /> : <LockIcon width={13} height={13} />}
            {locked ? '取消锁定' : '锁定这对'}
          </button>
        </div>
      </div>

      <div className="pair-flow">
        <PersonBlock studentId={pair.lead} role="lead" students={students} records={records} />
        <div className="pair-flow__middle" aria-hidden>
          <span className="pair-flow__line" />
          <span className="pair-flow__arrow">
            <ArrowRightIcon width={20} height={20} />
          </span>
          <span className="pair-flow__word">接读</span>
          <span className="pair-flow__line" />
        </div>
        <PersonBlock studentId={pair.respond} role="respond" students={students} records={records} />
      </div>

      <div className="pair-card__note">
        {repeat ? (
          <div className="repeat-note" data-testid={`repeat-note-${candidateIndex}-${pairIndex}`}>
            <span className="repeat-note__title">
              <WarningDot />
              历史重复配对
            </span>
            {repeat.occurrences.map((occ, i) => (
              <span key={i} className="repeat-note__line">
                曾在「{occ.roundTitle}」同组：当时 {studentName(students, occ.lead)} 起读、
                {studentName(students, occ.respond)} 接读
              </span>
            ))}
          </div>
        ) : (
          <span className="fresh-note">
            <CheckIcon width={13} height={13} />
            与已确认的历史轮次没有同组记录
          </span>
        )}
      </div>
    </article>
  )
}

function WarningDot() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9v4M12 17h.01" />
    </svg>
  )
}
