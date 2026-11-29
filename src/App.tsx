import { useState } from 'react'
import { SCENARIOS } from './data/scenarios'
import { useStore } from './state/store'
import { calcMatch } from './engine/scoring'
import { FrozenBadge, ProvisionalBadge, StatusBadge, TieBadge } from './components/Badges'
import MatchView from './components/MatchView'

export default function App() {
  const { state, dispatch } = useStore()
  const scenario = SCENARIOS.find((s) => s.id === state.activeScenarioId)!
  const ss = state.scenarios[scenario.id]
  const [openMatchId, setOpenMatchId] = useState(scenario.matches[0].id)

  const match = scenario.matches.find((m) => m.id === openMatchId) ?? scenario.matches[0]

  const switchScenario = (id: string) => {
    dispatch({ type: 'switchScenario', scenarioId: id })
    const next = SCENARIOS.find((s) => s.id === id)!
    setOpenMatchId(next.matches[0].id)
  }

  return (
    <div className="app">
      <header className="topbar">
        <h1>辩论赛评分现场复核台</h1>
        <div className="scenario-tabs">
          {SCENARIOS.map((s) => (
            <button
              key={s.id}
              className={`scenario-tab ${s.id === scenario.id ? 'active' : ''}`}
              onClick={() => switchScenario(s.id)}
            >
              {s.name}
            </button>
          ))}
        </div>
        <div className="topbar-spacer" />
        <button
          className="btn"
          onClick={() => {
            if (window.confirm('清空当前赛例的全部复核记录（更正、冻结、规则修改），恢复假数据初始状态？')) {
              dispatch({ type: 'resetScenario' })
            }
          }}
        >
          重置本赛例
        </button>
        <button
          className="btn btn-danger"
          onClick={() => {
            if (window.confirm('清空所有赛例的本地存档并刷新？')) {
              dispatch({ type: 'resetAll' })
              setOpenMatchId(SCENARIOS[0].matches[0].id)
            }
          }}
        >
          全部重置
        </button>
      </header>

      <div className="layout">
        <aside className="sidebar">
          <h2>本场赛事 · 场次列表</h2>
          {scenario.matches.map((m) => {
            const frozen = Boolean(ss.freezes[m.id])
            const review = ss.reviews[m.id] ?? 'pending'
            const result = calcMatch(
              scenario,
              m,
              ss.rules,
              ss.corrections.filter((c) => c.matchId === m.id && c.applied),
            )
            return (
              <button
                key={m.id}
                className={`match-item ${m.id === match.id ? 'active' : ''}`}
                onClick={() => setOpenMatchId(m.id)}
              >
                <span className="match-name">{m.name}</span>
                <span className="match-meta">
                  <StatusBadge status={review} />
                  {frozen && <FrozenBadge />}
                  {result.provisional && <ProvisionalBadge />}
                  {!result.provisional && result.tieGroups.length > 0 && <TieBadge />}
                </span>
                <span className="small muted">
                  {m.teamIds
                    .map((tid) => scenario.teams.find((t) => t.id === tid)?.name ?? tid)
                    .join(' vs ')}
                </span>
              </button>
            )
          })}
          <div className="scenario-desc">{scenario.description}</div>
        </aside>

        <main className="main">
          <MatchView key={`${scenario.id}-${match.id}`} scenario={scenario} match={match} />
        </main>
      </div>
    </div>
  )
}
