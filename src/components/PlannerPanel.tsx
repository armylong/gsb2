import type {
  CandidatePlan,
  ConflictFix,
  LockedPair,
  RolePair,
  RoundRecord,
  SolveResult,
  Student,
} from '../engine/types'
import { CandidateList } from './CandidateList'
import { ConflictPanel } from './ConflictPanel'
import { Button, Card } from './ui'
import {
  CheckIcon,
  EyeIcon,
  HistoryIcon,
  LockIcon,
  SparkIcon,
  WarningIcon,
  XIcon,
} from './icons'

interface PlannerPanelProps {
  result: SolveResult
  students: Student[]
  records: RoundRecord[]
  activeIds: string[]
  removedIds: string[]
  locks: LockedPair[]
  selectedPlan: CandidatePlan | null
  adoptedKey: string | null
  preserveKeys: Set<string>
  justConfirmed: RoundRecord | null
  onAdopt: (plan: CandidatePlan, index: number) => void
  onToggleLockPair: (pair: RolePair) => void
  onUnlock: (lockId: string) => void
  onRestoreStudent: (id: string) => void
  onRestoreAllRemoved: () => void
  onFixConflict: (fix: ConflictFix) => void
  onConfirm: () => void
  onGoHistory: () => void
}

export function PlannerPanel(props: PlannerPanelProps) {
  const {
    result,
    students,
    records,
    activeIds,
    removedIds,
    locks,
    selectedPlan,
    adoptedKey,
    preserveKeys,
    justConfirmed,
    onAdopt,
    onToggleLockPair,
    onUnlock,
    onRestoreStudent,
    onRestoreAllRemoved,
    onFixConflict,
    onConfirm,
    onGoHistory,
  } = props

  const nameOf = (id: string) => students.find((s) => s.id === id)?.name ?? id
  const odd = activeIds.length % 2 === 1
  const observerName = selectedPlan?.observerId ? nameOf(selectedPlan.observerId) : null

  return (
    <Card
      id="planner-card"
      title={
        <>
          <SparkIcon width={18} height={18} />
          本轮配对排法
        </>
      }
      extra={
        <span className="card__count" data-testid="active-count">
          本轮可排 {activeIds.length} 人
          {odd ? '（单数 · 1 人旁听）' : '（偶数 · 全员成对）'}
        </span>
      }
      className="planner-card"
    >
      {/* 确认成功提示 */}
      {justConfirmed && (
        <div className="confirm-flash" data-testid="confirm-flash" role="status">
          <CheckIcon width={18} height={18} />
          <div>
            <strong>已确认并计入记录：{justConfirmed.title}</strong>
            <p>{justConfirmed.summary}</p>
          </div>
          <Button variant="default" size="sm" onClick={onGoHistory} testId="goto-history">
            <HistoryIcon width={14} height={14} />
            查看记录
          </Button>
        </div>
      )}

      {/* 单数旁听提示 */}
      {odd && result.feasible && observerName && (
        <div className="observer-banner observer-banner--top" data-testid="odd-observer-banner">
          <EyeIcon width={17} height={17} />
          <span>
            名单是单数（{activeIds.length} 人），当前采用的方案明确安排{' '}
            <strong>{observerName}</strong> 本轮先旁听；其余同学两两成对，没有人会占两组。
          </span>
        </div>
      )}

      {/* 锁定条 */}
      {locks.length > 0 && (
        <div className="context-bar context-bar--lock" data-testid="lock-bar">
          <span className="context-bar__label">
            <LockIcon width={14} height={14} />
            已说定并锁定 {locks.length} 对：
          </span>
          <div className="context-chips">
            {locks.map((l) => (
              <span key={l.id} className="context-chip context-chip--lock" data-testid={`lock-chip-${l.id}`}>
                <LockIcon width={12} height={12} />
                {l.lead && l.respond ? (
                  <>
                    {nameOf(l.lead)} <em>起读</em> × {nameOf(l.respond)} <em>接读</em>
                  </>
                ) : (
                  <>
                    {nameOf(l.a)} × {nameOf(l.b)}
                  </>
                )}
                <button
                  type="button"
                  className="chip-x"
                  onClick={() => onUnlock(l.id)}
                  data-testid={`unlock-${l.id}`}
                  aria-label="解除锁定"
                >
                  <XIcon width={12} height={12} />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* 临时移出条 */}
      {removedIds.length > 0 && (
        <div className="context-bar context-bar--removed" data-testid="removed-bar">
          <span className="context-bar__label">
            <WarningIcon width={14} height={14} />
            临时移出 {removedIds.length} 人（重排中已尽量保住其他组）：
          </span>
          <div className="context-chips">
            {removedIds.map((id) => (
              <span key={id} className="context-chip context-chip--removed" data-testid={`removed-chip-${id}`}>
                {nameOf(id)}
                <button
                  type="button"
                  className="chip-x"
                  onClick={() => onRestoreStudent(id)}
                  data-testid={`restore-context-${id}`}
                  aria-label={`恢复 ${nameOf(id)}`}
                >
                  <XIcon width={12} height={12} />
                </button>
              </span>
            ))}
            <button type="button" className="link-btn" onClick={onRestoreAllRemoved} data-testid="restore-all">
              全部恢复
            </button>
          </div>
        </div>
      )}

      {preserveKeys.size > 0 && (
        <p className="preserve-note" data-testid="preserve-note">
          正在基于移出前采用的方案重排：其他仍能成立的组会优先保住，候选中以「沿用上版」标记。
        </p>
      )}

      <ConflictPanel conflicts={result.conflicts} onFix={onFixConflict} />

      <CandidateList
        result={result}
        students={students}
        records={records}
        adoptedKey={adoptedKey}
        preserveKeys={preserveKeys}
        onAdopt={onAdopt}
        onToggleLockPair={onToggleLockPair}
      />

      {/* 确认入库 */}
      {result.feasible && selectedPlan && (
        <div className="confirm-bar" data-testid="confirm-bar">
          <div className="confirm-bar__info">
            <strong>
              当前采用方案 #{result.plans.findIndex((p) => p.key === selectedPlan.key) + 1}
              {selectedPlan.observerId ? ` · ${nameOf(selectedPlan.observerId)} 旁听` : ''}
            </strong>
            <span>
              {selectedPlan.metrics.repeatCount === 0
                ? '本方案不重复任何历史配对'
                : `本方案重复 ${selectedPlan.metrics.repeatCount} 对历史配对，已在上方逐条列出`}
              ；新位置机会 {selectedPlan.metrics.positionGain} 人次。
              确认后才会计入演练记录，成为下一轮避重依据。
            </span>
          </div>
          <Button variant="success" size="lg" onClick={onConfirm} testId="confirm-round">
            <CheckIcon width={18} height={18} />
            确认本轮结果，计入记录
          </Button>
        </div>
      )}

      {!result.feasible && result.conflicts.length === 0 && (
        <p className="empty-hint">当前名单和规则排不出方案，请调整左侧勾选或约定。</p>
      )}
    </Card>
  )
}
