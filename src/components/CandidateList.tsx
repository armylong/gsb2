import { edgeKeyOf } from '../engine/history'
import { studentName } from '../engine/explain'
import type { CandidatePlan, RolePair, RoundRecord, SolveResult, Student } from '../engine/types'
import { PairCard } from './PairCard'
import { MetricChip } from './ui'
import { CheckIcon, EyeIcon, SparkIcon } from './icons'

interface CandidateListProps {
  result: SolveResult
  students: Student[]
  records: RoundRecord[]
  adoptedKey: string | null
  preserveKeys: Set<string>
  onAdopt: (plan: CandidatePlan, index: number) => void
  onToggleLockPair: (pair: RolePair) => void
}

export function CandidateList({
  result,
  students,
  records,
  adoptedKey,
  preserveKeys,
  onAdopt,
  onToggleLockPair,
}: CandidateListProps) {
  if (!result.feasible) return null
  const plans = result.plans

  return (
    <div className="candidate-list" data-testid="candidate-list">
      <div className="candidate-list__intro">
        <p className="candidate-list__count">
          共枚举到 <strong data-testid="total-legal">{result.totalLegal}</strong> 种合法排法，
          下面按配对规则评分，列出最靠前的 <strong>{plans.length}</strong> 种。
        </p>
        <p className="candidate-list__order-note">
          排序优先级：保住上一版组数 → 历史重复更少 → 新位置机会更多 → 起读位更熟练 → 抽签号稳定序。
        </p>
      </div>

      <ol className="candidate-stack">
        {plans.map((plan, i) => {
          const adopted = plan.key === adoptedKey
          const repeatByKey = new Map(plan.repeatDetails.map((d) => [d.key, d]))
          const flagByKey = new Map(plan.pairFlags.map((f) => [f.key, f]))
          const m = plan.metrics
          return (
            <li
              key={plan.key}
              className={`candidate-card ${adopted ? 'is-adopted' : ''}`}
              data-testid={`candidate-${i}`}
            >
              <header className="candidate-card__head">
                <div className="candidate-card__rank">
                  <span className="rank-num">#{i + 1}</span>
                  {adopted && (
                    <span className="adopted-badge" data-testid={`adopted-badge-${i}`}>
                      <CheckIcon width={13} height={13} />
                      当前采用
                    </span>
                  )}
                </div>
                <div className="candidate-card__metrics">
                  <MetricChip
                    tone={m.repeatCount === 0 ? 'good' : 'bad'}
                    value={`${m.repeatCount} 对`}
                    label="重复历史"
                    testId={`candidate-${i}-repeat`}
                    title="本方案中与已确认历史配对重合的对数"
                  />
                  <MetricChip
                    tone="info"
                    value={`${m.positionGain} 人次`}
                    label="新位置机会"
                    testId={`candidate-${i}-gain`}
                    title="被安排到自己从未练过的位置的人次"
                  />
                  {preserveKeys.size > 0 && (
                    <MetricChip
                      tone={m.preservedCount > 0 ? 'good' : 'warn'}
                      value={`${m.preservedCount} 组`}
                      label="保住旧组"
                      testId={`candidate-${i}-preserved`}
                      title="与移出前上一版方案相比保留的组数"
                    />
                  )}
                  <MetricChip
                    tone="neutral"
                    value={`${m.pairCount} 组`}
                    label={plan.observerId ? '另有旁听' : '全员成对'}
                    title="配对组数"
                  />
                </div>
                <button
                  type="button"
                  className={`btn ${adopted ? 'btn--success' : 'btn--primary'} btn--sm adopt-btn`}
                  onClick={() => onAdopt(plan, i)}
                  data-testid={`adopt-${i}`}
                >
                  {adopted ? (
                    <>
                      <CheckIcon width={14} height={14} />
                      已采用
                    </>
                  ) : (
                    '采用此排法'
                  )}
                </button>
              </header>

              {/* 这一方案重复了哪些历史配对，一目了然 */}
              {plan.repeatDetails.length > 0 ? (
                <div className="candidate-repeats" data-testid={`candidate-${i}-repeats`}>
                  <span className="candidate-repeats__title">
                    <SparkIcon width={14} height={14} />
                    本方案重复的历史配对：
                  </span>
                  <ul>
                    {plan.repeatDetails.map((d) => (
                      <li key={d.key}>
                        <strong>
                          {studentName(students, d.a)} × {studentName(students, d.b)}
                        </strong>
                        <span className="candidate-repeats__where">
                          （{d.occurrences.map((o) => o.roundTitle).join('、')}）
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="candidate-fresh" data-testid={`candidate-${i}-fresh`}>
                  <CheckIcon width={14} height={14} />
                  本方案所有配对都没有在已确认的历史轮次中出现过。
                </div>
              )}

              {plan.observerId && (
                <div className="observer-banner" data-testid={`candidate-${i}-observer`}>
                  <EyeIcon width={15} height={15} />
                  单数名单：本方案由 <strong>{studentName(students, plan.observerId)}</strong> 先旁听，不占任何一组。
                </div>
              )}

              <div className="pairs-grid">
                {plan.pairs.map((pair, pi) => (
                  <PairCard
                    key={`${edgeKeyOf(pair)}-${pi}`}
                    pair={pair}
                    pairIndex={pi}
                    candidateIndex={i}
                    students={students}
                    records={records}
                    flag={flagByKey.get(edgeKeyOf(pair))}
                    repeat={repeatByKey.get(edgeKeyOf(pair))}
                    preserved={preserveKeys.has(edgeKeyOf(pair))}
                    onToggleLock={onToggleLockPair}
                  />
                ))}
              </div>

              <footer className="candidate-card__foot">
                <span className="score-line">
                  评分明细：保住旧组 {m.preservedCount} · 历史重复 {m.repeatCount} · 新位置机会{' '}
                  {m.positionGain} · 起读熟悉度合计 {m.levelLeadBonus} · 抽签序 {m.tieHash.toString(16)}
                </span>
              </footer>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
