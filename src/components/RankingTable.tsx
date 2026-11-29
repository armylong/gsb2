import type { MatchResult, Scenario } from '../types'
import { fmtScore } from '../engine/scoring'
import { ProvisionalBadge, TieBadge } from './Badges'

interface Props {
  scenario: Scenario
  result: MatchResult
  onOpenTeam: (teamId: string) => void
}

export default function RankingTable({ scenario, result, onOpenTeam }: Props) {
  const teamName = (id: string) => scenario.teams.find((t) => t.id === id)?.name ?? id
  const teamSide = (id: string) => scenario.teams.find((t) => t.id === id)?.side ?? ''
  const tieSet = new Set(result.tieGroups.flat())

  return (
    <div className="card">
      <h2>
        本场排名
        {result.provisional ? (
          <span style={{ marginLeft: 10 }}>
            <ProvisionalBadge />
          </span>
        ) : result.tieGroups.length > 0 ? (
          <span style={{ marginLeft: 10 }}>
            <TieBadge />
          </span>
        ) : null}
      </h2>

      {result.provisional && (
        <p className="small" style={{ color: 'var(--danger)' }}>
          存在待定分项（有效评委分不足或去高去低后份数不足），本场排序为暂定，需补分或经裁判长确认后方可定稿。
        </p>
      )}

      <table>
        <thead>
          <tr>
            <th style={{ width: 70 }}>名次</th>
            <th className="left">队伍</th>
            {scenario.components.map((c) => (
              <th key={c.id}>{c.name}</th>
            ))}
            <th style={{ width: 110 }}>总分</th>
            <th style={{ width: 90 }}>状态</th>
          </tr>
        </thead>
        <tbody>
          {[...result.teams]
            .sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))
            .map((tr) => {
              const pending = tr.status === 'pending'
              return (
                <tr
                  key={tr.teamId}
                  className="clickable"
                  onClick={() => onOpenTeam(tr.teamId)}
                  title="点击查看分项与评委原分"
                >
                  <td>
                    {pending ? (
                      <span className="pending-text">待定</span>
                    ) : tieSet.has(tr.teamId) ? (
                      <span>
                        {tr.rank}
                        <TieBadge />
                      </span>
                    ) : (
                      tr.rank
                    )}
                  </td>
                  <td className="left">
                    <strong>{teamName(tr.teamId)}</strong>
                    <span className="muted small">（{teamSide(tr.teamId)}）</span>
                  </td>
                  {tr.components.map((cr) => (
                    <td key={cr.componentId}>
                      {cr.status === 'pending' ? (
                        <span className="pending-text" title={cr.pendingReason ?? ''}>
                          待定
                        </span>
                      ) : (
                        fmtScore(cr.value)
                      )}
                    </td>
                  ))}
                  <td>
                    {tr.total === null ? (
                      <span className="pending-text">待定</span>
                    ) : (
                      <strong>{fmtScore(tr.total)}</strong>
                    )}
                  </td>
                  <td>
                    {pending ? (
                      <span className="badge badge-provisional badge-mini">暂定</span>
                    ) : tieSet.has(tr.teamId) ? (
                      <span className="badge badge-tie badge-mini">同分</span>
                    ) : (
                      <span className="badge badge-confirmed badge-mini">正式</span>
                    )}
                  </td>
                </tr>
              )
            })}
        </tbody>
      </table>
      <p className="muted small" style={{ marginBottom: 0 }}>
        点任意队伍可下钻到分项与评委原分；“待定”悬浮可查看原因，漏填分不计 0。
      </p>
    </div>
  )
}
