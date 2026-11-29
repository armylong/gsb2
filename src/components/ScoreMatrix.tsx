import { useState } from 'react'
import type {
  ComponentResult,
  Correction,
  Match,
  Scenario,
  TeamResult,
} from '../types'
import { fmtScore } from '../engine/scoring'
import { useStore } from '../state/store'

interface Props {
  scenario: Scenario
  match: Match
  teamResult: TeamResult
  frozen: boolean
  absentJudgeIds: Set<string>
}

interface Draft {
  componentId: string
  judgeId: string
  value: string
  note: string
}

const reasonText: Record<string, string> = {
  'judge-absent': '评委整轮缺席，整列不参与计算',
  'score-missing': '评委在场但该项漏填，不计 0，从有效分中剔除',
  'trim-high': '按规则去掉一个最高分',
  'trim-low': '按规则去掉一个最低分',
}

export default function ScoreMatrix({ scenario, match, teamResult, frozen, absentJudgeIds }: Props) {
  const { state, dispatch } = useStore()
  const ss = state.scenarios[scenario.id]
  const team = scenario.teams.find((t) => t.id === teamResult.teamId)!
  const [draft, setDraft] = useState<Draft | null>(null)

  const compName = (id: string) =>
    scenario.components.find((c) => c.id === id)?.name ?? id
  const judge = (id: string) => scenario.judges.find((j) => j.id === id)!

  const relatedCorrections = ss.corrections.filter(
    (c) => c.matchId === match.id && c.teamId === team.id,
  )
  const correctionAt = (componentId: string, judgeId: string): Correction | undefined =>
    relatedCorrections.find((c) => c.componentId === componentId && c.judgeId === judgeId)

  const startDraft = (componentId: string, judgeId: string) => {
    if (frozen) return
    const entry = teamResult.components
      .find((c) => c.componentId === componentId)!
      .entries.find((e) => e.judgeId === judgeId)!
    setDraft({
      componentId,
      judgeId,
      value: entry.raw === null ? '' : String(entry.raw),
      note: '',
    })
  }

  const submitDraft = () => {
    if (!draft) return
    const raw = team.scores[draft.componentId]?.[draft.judgeId] ?? null
    const corrected = draft.value.trim() === '' ? null : Number(draft.value)
    if (draft.value.trim() !== '' && Number.isNaN(corrected)) return
    dispatch({
      type: 'addCorrection',
      correction: {
        matchId: match.id,
        teamId: team.id,
        componentId: draft.componentId,
        judgeId: draft.judgeId,
        original: raw,
        corrected,
        note: draft.note.trim() || '现场模拟更正（未填写说明）',
      },
    })
    setDraft(null)
  }

  const renderCell = (cr: ComponentResult, judgeId: string) => {
    const entry = cr.entries.find((e) => e.judgeId === judgeId)!
    const corr = correctionAt(cr.componentId, judgeId)
    const shown = corr ? corr.corrected : entry.raw

    let cls = ''
    let title = ''
    if (entry.judgeAbsent) {
      cls = 'score-absent'
      title = reasonText['judge-absent']
    } else if (entry.missing && !corr) {
      cls = 'score-missing'
      title = reasonText['score-missing']
    } else if (entry.excluded && entry.reason?.startsWith('trim')) {
      cls = 'cell-excluded'
      title = reasonText[entry.reason]
    } else if (entry.retained) {
      cls = 'cell-retained'
      title = '保留分，计入分项均值'
    }
    if (corr) cls += ' cell-corrected'

    return (
      <td
        key={judgeId}
        className={frozen ? '' : 'clickable'}
        title={corr ? `模拟更正：${corr.note}` : title}
        onClick={() => startDraft(cr.componentId, judgeId)}
      >
        {shown === null ? (
          entry.judgeAbsent ? (
            <span className={cls}>缺席</span>
          ) : (
            <span className={cls}>漏填</span>
          )
        ) : (
          <span className={cls}>{fmtScore(shown)}</span>
        )}
        {corr && <div className="small muted">改自 {fmtScore(entry.raw)}</div>}
      </td>
    )
  }

  return (
    <div>
      <div className="legend">
        <span>
          <i className="dot dot-retained" />
          保留分（计入均值）
        </span>
        <span>
          <i className="dot dot-trim" />
          去高/去低剔除
        </span>
        <span>
          <i className="dot dot-missing" />
          漏填（不计 0）
        </span>
        <span>
          <i className="dot dot-absent" />
          整轮缺席
        </span>
        {!frozen && <span className="muted">点任意分数格可登记模拟更正，原评分始终保留显示</span>}
      </div>

      {teamResult.components.map((cr) => (
        <div key={cr.componentId} style={{ marginBottom: 22 }}>
          <h3>
            {compName(cr.componentId)}
            {cr.status === 'pending' ? (
              <span className="pending-text" style={{ marginLeft: 10, fontSize: 13 }}>
                待定 — {cr.pendingReason}
              </span>
            ) : (
              <span style={{ marginLeft: 10, fontSize: 13 }} className="muted">
                保留 {cr.retainedValues.length} 份 · 均值{' '}
                <strong>{fmtScore(cr.value)}</strong>
              </span>
            )}
          </h3>
          <table>
            <thead>
              <tr>
                <th className="left" style={{ width: 130 }}>
                  评委
                </th>
                <th style={{ width: 110 }}>原分/当前分</th>
                <th style={{ width: 120 }}>处理</th>
                <th className="left">说明</th>
              </tr>
            </thead>
            <tbody>
              {cr.entries.map((entry) => {
                const j = judge(entry.judgeId)
                const corr = correctionAt(cr.componentId, entry.judgeId)
                return (
                  <tr key={entry.judgeId}>
                    <td className="left">
                      {j.name}
                      {absentJudgeIds.has(entry.judgeId) && (
                        <span className="badge badge-provisional badge-mini" style={{ marginLeft: 6 }}>
                          整轮缺席
                        </span>
                      )}
                    </td>
                    {renderCell(cr, entry.judgeId)}
                    <td>
                      {entry.excluded ? (
                        <span className="muted small">
                          {entry.reason ? reasonText[entry.reason] : '—'}
                        </span>
                      ) : (
                        <span className="small" style={{ color: 'var(--ok)' }}>
                          计入
                        </span>
                      )}
                    </td>
                    <td className="left small muted">
                      {corr ? `模拟更正：${corr.note}（${corr.applied ? '已确认生效' : '待确认'}）` : ''}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>

          {draft?.componentId === cr.componentId && (
            <div className="inline-edit">
              <strong className="small">{judge(draft.judgeId).name} 模拟更正：</strong>
              <input
                type="number"
                className="tie-seed-input"
                value={draft.value}
                placeholder="留空=漏填"
                onChange={(e) => setDraft({ ...draft, value: e.target.value })}
              />
              <input
                type="text"
                placeholder="更正原因（必填建议）"
                value={draft.note}
                onChange={(e) => setDraft({ ...draft, note: e.target.value })}
              />
              <button className="btn btn-primary" onClick={submitDraft}>
                登记（不影响原分）
              </button>
              <button className="btn" onClick={() => setDraft(null)}>
                取消
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
