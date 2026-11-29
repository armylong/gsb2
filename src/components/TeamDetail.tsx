import { useState } from 'react'
import type { Match, Scenario, TeamResult } from '../types'
import { fmtScore } from '../engine/scoring'
import ScoreMatrix from './ScoreMatrix'

interface Props {
  scenario: Scenario
  match: Match
  teamResult: TeamResult
  frozen: boolean
  absentJudgeIds: Set<string>
  onBack: () => void
}

export default function TeamDetail({ scenario, match, teamResult, frozen, absentJudgeIds, onBack }: Props) {
  const team = scenario.teams.find((t) => t.id === teamResult.teamId)!
  const [openComp, setOpenComp] = useState<string | null>(null)

  return (
    <div className="card">
      <div className="breadcrumb">
        <button onClick={onBack}>← 返回本场排名</button>
      </div>
      <h2>
        {team.name}
        <span className="muted small" style={{ fontWeight: 400, marginLeft: 8 }}>
          {team.side}
        </span>
      </h2>

      <div className="motion-box">
        <div className="label">辩题</div>
        <div style={{ fontWeight: 600 }}>{match.motion}</div>
      </div>

      <table>
        <thead>
          <tr>
            <th className="left">评分分项</th>
            <th style={{ width: 120 }}>分项结果</th>
            <th style={{ width: 140 }}>有效/保留</th>
            <th className="left">待定原因 / 计算说明</th>
            <th style={{ width: 90 }}>评委原分</th>
          </tr>
        </thead>
        <tbody>
          {teamResult.components.map((cr) => {
            const comp = scenario.components.find((c) => c.id === cr.componentId)!
            const validCount = cr.entries.filter((e) => !e.judgeAbsent && !e.missing).length
            const retainedCount = cr.entries.filter((e) => e.retained).length
            return (
              <tr key={cr.componentId} className="clickable" onClick={() => setOpenComp(cr.componentId)}>
                <td className="left">
                  <strong>{comp.name}</strong>
                  <span className="muted small">（满分 {comp.maxScore}）</span>
                </td>
                <td>
                  {cr.status === 'pending' ? (
                    <span className="pending-text">待定</span>
                  ) : (
                    <strong>{fmtScore(cr.value)}</strong>
                  )}
                </td>
                <td className="small">
                  有效 {validCount} 份 / 保留 {retainedCount} 份
                </td>
                <td className="left small muted">
                  {cr.status === 'pending'
                    ? cr.pendingReason
                    : `保留分 ${cr.retainedValues.map(fmtScore).join('、')} 的算术均值`}
                </td>
                <td>
                  <span className="badge badge-mini" style={{ background: 'var(--primary-soft)', color: 'var(--primary)' }}>
                    查看原分 →
                  </span>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>

      <div style={{ marginTop: 14, padding: '10px 14px', background: '#f8fafd', borderRadius: 8 }}>
        <span className="muted small">队伍总分：</span>
        {teamResult.total === null ? (
          <span className="pending-text">待定（存在待定分项，不做加总）</span>
        ) : (
          <strong style={{ fontSize: 18 }}>{fmtScore(teamResult.total)}</strong>
        )}
      </div>

      {openComp && (
        <div style={{ marginTop: 18, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
          <div className="breadcrumb">
            <button onClick={() => setOpenComp(null)}>收起原分矩阵</button>
            <span>/ {scenario.components.find((c) => c.id === openComp)?.name}</span>
          </div>
          <ScoreMatrix scenario={scenario} match={match} teamResult={teamResult} frozen={frozen} absentJudgeIds={absentJudgeIds} />
        </div>
      )}
      {!openComp && (
        <p className="muted small" style={{ marginTop: 12 }}>
          点任意分项行展开评委原分矩阵，可一路看到每个分数为何被保留或剔除。
        </p>
      )}
    </div>
  )
}
