import type { Match, Scenario } from '../types'
import { fmtScore } from '../engine/scoring'
import { useStore } from '../state/store'

interface Props {
  scenario: Scenario
  match: Match
  frozen: boolean
}

export default function CorrectionPanel({ scenario, match, frozen }: Props) {
  const { state, dispatch } = useStore()
  const ss = state.scenarios[scenario.id]
  const all = ss.corrections.filter((c) => c.matchId === match.id)
  const drafts = all.filter((c) => !c.applied)
  const applied = all.filter((c) => c.applied)

  const label = (c: (typeof all)[number]) => {
    const team = scenario.teams.find((t) => t.id === c.teamId)?.name ?? c.teamId
    const comp = scenario.components.find((x) => x.id === c.componentId)?.name ?? c.componentId
    const judge = scenario.judges.find((j) => j.id === c.judgeId)?.name ?? c.judgeId
    return `${team} · ${comp} · ${judge}`
  }

  return (
    <div className="card">
      <h2>
        模拟更正
        <span className="muted small" style={{ fontWeight: 400, marginLeft: 8 }}>
          原评分始终保留；未确认的更正只做试算，确认本场后才生效并触发重算
        </span>
      </h2>

      {all.length === 0 && (
        <p className="muted">
          暂无更正。可在队伍详情的评分矩阵里点任意分数格登记，漏填格也可以补登。
        </p>
      )}

      {drafts.length > 0 && (
        <>
          <h3>待确认（{drafts.length} 处，当前仅试算展示）</h3>
          {drafts.map((c) => (
            <div className="correction-row" key={c.id}>
              <div>
                <div className="correction-diff">
                  {label(c)}：
                  <span className="old">{fmtScore(c.original)}</span>
                  → <span className="diff-new">{fmtScore(c.corrected)}</span>
                  {c.corrected === null && <span className="muted small">（更正为漏填）</span>}
                </div>
                <div className="small muted">{c.note}</div>
              </div>
              {!frozen && (
                <button
                  className="btn btn-danger"
                  onClick={() => dispatch({ type: 'removeCorrection', correctionId: c.id })}
                >
                  撤销
                </button>
              )}
            </div>
          ))}
        </>
      )}

      {applied.length > 0 && (
        <>
          <h3>已确认生效（{applied.length} 处）</h3>
          {applied.map((c) => (
            <div className="correction-row applied" key={c.id}>
              <div>
                <div className="correction-diff">
                  {label(c)}：
                  <span className="old">{fmtScore(c.original)}</span>
                  → <span className="diff-new">{fmtScore(c.corrected)}</span>
                </div>
                <div className="small muted">{c.note}</div>
              </div>
              {!frozen && (
                <button
                  className="btn btn-danger"
                  onClick={() => dispatch({ type: 'removeCorrection', correctionId: c.id })}
                >
                  撤回更正
                </button>
              )}
            </div>
          ))}
        </>
      )}
    </div>
  )
}
