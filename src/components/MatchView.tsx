import { useMemo, useState } from 'react'
import type { Match, Scenario } from '../types'
import { calcMatch } from '../engine/scoring'
import { buildSnapshot, useStore } from '../state/store'
import { FrozenBadge, StatusBadge } from './Badges'
import RankingTable from './RankingTable'
import RulePanel from './RulePanel'
import TiePanel from './TiePanel'
import CorrectionPanel from './CorrectionPanel'
import TeamDetail from './TeamDetail'

interface Props {
  scenario: Scenario
  match: Match
}

export default function MatchView({ scenario, match }: Props) {
  const { state, dispatch } = useStore()
  const ss = state.scenarios[scenario.id]
  const [openTeamId, setOpenTeamId] = useState<string | null>(null)
  const [preview, setPreview] = useState(true)

  const snapshot = ss.freezes[match.id]
  const frozen = Boolean(snapshot)
  const [viewingSnapshot, setViewingSnapshot] = useState(true)
  const review = ss.reviews[match.id] ?? 'pending'
  const showFrozen = frozen && viewingSnapshot

  const appliedCorrections = useMemo(
    () => ss.corrections.filter((c) => c.matchId === match.id && c.applied),
    [ss.corrections, match.id],
  )
  const draftCorrections = ss.corrections.filter((c) => c.matchId === match.id && !c.applied)

  // 冻结且正在查看存档时读存档；否则实时计算。预览开关决定未确认更正是否参与试算
  const liveResult = useMemo(() => {
    const corrections = preview
      ? ss.corrections.filter((c) => c.matchId === match.id)
      : appliedCorrections
    return calcMatch(scenario, match, ss.rules, corrections)
  }, [scenario, match, ss.rules, ss.corrections, preview, appliedCorrections])

  const result = showFrozen ? snapshot!.matchResult : liveResult

  const teamResult = openTeamId
    ? result.teams.find((t) => t.teamId === openTeamId) ?? null
    : null

  const doFreeze = () => {
    // 冻结以“已确认更正 + 当前规则”的实时结果为准
    const fresh = calcMatch(scenario, match, ss.rules, appliedCorrections)
    if (fresh.provisional) {
      const ok = window.confirm(
        '本场仍有待定分项，排序为暂定。确定仍要冻结当前复核结果吗？（冻结后改动不再影响该存档）',
      )
      if (!ok) return
    }
    dispatch({
      type: 'freezeMatch',
      matchId: match.id,
      snapshot: buildSnapshot(scenario.id, match.id, ss.rules, appliedCorrections, fresh),
    })
  }

  return (
    <div className={showFrozen ? 'frozen-view' : ''}>
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ marginBottom: 6 }}>
              {match.name}
              <span style={{ marginLeft: 10 }}>
                <StatusBadge status={review} />
              </span>
              {frozen && (
                <span style={{ marginLeft: 8 }}>
                  <FrozenBadge />
                </span>
              )}
            </h2>
            <div className="muted small">
              辩题：<strong style={{ color: 'var(--text)' }}>{match.motion}</strong>
            </div>
          </div>
          <div className="actions-row" style={{ margin: 0 }}>
            {!frozen && draftCorrections.length > 0 && (
              <label className="small muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="checkbox"
                  checked={preview}
                  onChange={(e) => setPreview(e.target.checked)}
                />
                试算预览（含 {draftCorrections.length} 处未确认更正）
              </label>
            )}
            {!frozen ? (
              <>
                {review === 'confirmed' && (
                  <button
                    className="btn"
                    onClick={() => dispatch({ type: 'reopenMatch', matchId: match.id })}
                  >
                    重新打开复核
                  </button>
                )}
                <button
                  className="btn btn-primary"
                  onClick={() => dispatch({ type: 'confirmMatch', matchId: match.id })}
                >
                  确认本场（{draftCorrections.length > 0 ? `生效 ${draftCorrections.length} 处更正并重算` : '标记已复核'}）
                </button>
                <button className="btn" onClick={doFreeze}>
                  冻结最终结果
                </button>
              </>
            ) : (
              <>
                <button
                  className="btn"
                  onClick={() => setViewingSnapshot((v) => !v)}
                >
                  {viewingSnapshot ? '查看当前实时结果对照' : '回到冻结存档'}
                </button>
                <span className="small muted" style={{ alignSelf: 'center' }}>
                  冻结于 {new Date(snapshot!.frozenAt).toLocaleString('zh-CN')}，刷新页面后仍可查看
                </span>
              </>
            )}
          </div>
        </div>

        {showFrozen && (
          <div className="freeze-banner" style={{ marginTop: 12 }}>
            <span>
              本页展示冻结存档（当时规则、已生效更正与排名）。当前规则或分数若已变化，可点右侧按钮对照实时结果；冻结场次不允许再登记更正。
            </span>
          </div>
        )}
        {frozen && !viewingSnapshot && (
          <div className="rule-note" style={{ marginTop: 12 }}>
            对照模式：以下为按<strong>当前规则与分数</strong>实时重算的结果，仅供核对，不会覆盖冻结存档。
          </div>
        )}
      </div>

      {teamResult ? (
        <TeamDetail
          scenario={scenario}
          match={match}
          teamResult={teamResult}
          frozen={showFrozen}
          absentJudgeIds={new Set(match.absentJudgeIds)}
          onBack={() => setOpenTeamId(null)}
        />
      ) : (
        <RankingTable scenario={scenario} result={result} onOpenTeam={setOpenTeamId} />
      )}

      {!teamResult && <TiePanel scenario={scenario} match={match} result={result} frozen={showFrozen} />}

      {!teamResult && <RulePanel scenario={scenario} match={match} frozen={showFrozen} frozenRules={showFrozen ? snapshot?.rules : undefined} />}

      <CorrectionPanel scenario={scenario} match={match} frozen={showFrozen} />
    </div>
  )
}
