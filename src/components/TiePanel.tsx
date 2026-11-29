import type { Match, MatchResult, Scenario, TieTrialResult } from '../types'
import { fmtScore, trialTie } from '../engine/scoring'
import { useStore } from '../state/store'
import { TieBadge } from './Badges'

interface Props {
  scenario: Scenario
  match: Match
  result: MatchResult
  frozen: boolean
}

export default function TiePanel({ scenario, match, result, frozen }: Props) {
  const { state, dispatch } = useStore()
  const ss = state.scenarios[scenario.id]
  const rules = ss.rules
  const seeds = ss.tieSeeds[match.id] ?? {}
  const teamName = (id: string) => scenario.teams.find((t) => t.id === id)?.name ?? id

  if (result.tieGroups.length === 0) {
    return (
      <div className="card">
        <h2>加赛逐项试算</h2>
        <p className="muted">本场不存在正式同分队伍，无需加赛试算。</p>
      </div>
    )
  }

  const orderedItems = rules.tieBreakOrder
    .map((id) => scenario.tieBreakItems.find((t) => t.id === id))
    .filter((t): t is NonNullable<typeof t> => Boolean(t))

  return (
    <div className="card">
      <h2>
        加赛逐项试算
        <span style={{ marginLeft: 10 }}>
          <TieBadge />
        </span>
      </h2>
      <p className="muted small">
        先按正式规则展示同分状态；再按规则指定的加赛次序逐项试算，在哪一项分出先后会明确标出。某项未填则该步无法判断、继续并列，绝不按 0 处理。
      </p>

      {result.tieGroups.map((group) => (
        <TieGroup
          key={group.join('-')}
          scenario={scenario}
          group={group}
          orderedItemIds={orderedItems.map((i) => i.id)}
          trial={trialTie(scenario, group, rules, seeds)}
          seeds={seeds}
          frozen={frozen}
          teamName={teamName}
          onSeed={(teamId, itemId, value) =>
            dispatch({
              type: 'updateTieSeed',
              matchId: match.id,
              teamId,
              itemId,
              value,
            })
          }
        />
      ))}
    </div>
  )
}

interface GroupProps {
  scenario: Scenario
  group: string[]
  orderedItemIds: string[]
  trial: TieTrialResult
  seeds: Record<string, Record<string, number | null>>
  frozen: boolean
  teamName: (id: string) => string
  onSeed: (teamId: string, itemId: string, value: number | null) => void
}

function TieGroup({
  scenario,
  group,
  orderedItemIds,
  trial,
  seeds,
  frozen,
  teamName,
  onSeed,
}: GroupProps) {
  const orderedItems = orderedItemIds
    .map((id) => scenario.tieBreakItems.find((t) => t.id === id)!)
    .filter(Boolean)

  return (
    <div className="tie-panel">
      <h3 style={{ marginTop: 0 }}>
        同分组：{group.map(teamName).join('、')}（正式总分相同）
      </h3>

      <table>
        <thead>
          <tr>
            <th className="left">队伍</th>
            {orderedItems.map((item, idx) => (
              <th key={item.id}>
                第 {idx + 1} 项 · {item.name}
                <div className="muted small" style={{ fontWeight: 400 }}>
                  满分 {item.maxScore}
                </div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {group.map((tid) => (
            <tr key={tid}>
              <td className="left">
                <strong>{teamName(tid)}</strong>
              </td>
              {orderedItems.map((item) => {
                const v = seeds[tid]?.[item.id] ?? null
                return (
                  <td key={item.id}>
                    <input
                      className="tie-seed-input"
                      type="number"
                      disabled={frozen}
                      value={v === null ? '' : v}
                      placeholder="未填"
                      onChange={(e) =>
                        onSeed(
                          tid,
                          item.id,
                          e.target.value.trim() === '' ? null : Number(e.target.value),
                        )
                      }
                    />
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>

      <h3>试算过程（按指定次序）</h3>
      {trial.steps.map((step, idx) => {
        const item = scenario.tieBreakItems.find((t) => t.id === step.itemId)!
        return (
          <div
            key={step.itemId}
            className={`tie-step ${step.decidedBy ? 'decided' : 'tied'}`}
          >
            <strong>
              第 {idx + 1} 项 · {item.name}
            </strong>
            <div className="small">
              {group
                .map((tid) => `${teamName(tid)}：${fmtScore(step.values[tid] ?? null)}`)
                .join('　')}
            </div>
            <div className={step.decidedBy ? '' : 'muted'}>
              {step.decidedBy ? '✓ ' : '· '}
              {step.note}
            </div>
          </div>
        )
      })}

      <div className="tie-order">
        <span className="muted small">试算次序：</span>
        {trial.decided ? (
          trial.order.map((tid, idx) => (
            <span key={tid} className="chip">
              {idx + 1}. {teamName(tid)}
            </span>
          ))
        ) : (
          <>
            {trial.order.map((tid) => (
              <span key={tid} className="chip tied-chip">
                {teamName(tid)}（仍并列）
              </span>
            ))}
            <span className="badge badge-provisional badge-mini">
              加赛项用尽仍未分出，维持暂定并列
            </span>
          </>
        )}
      </div>
    </div>
  )
}
