import { useState } from 'react'
import type { Match, RuleSet, Scenario } from '../types'
import { effectiveRules } from '../engine/scoring'
import { useStore } from '../state/store'

interface Props {
  scenario: Scenario
  match: Match
  frozen: boolean
  /** 冻结查看模式下，传入冻结时的规则 */
  frozenRules?: RuleSet
}

type Tab = 'shared' | 'override'

type NumericRuleField = 'dropHigh' | 'dropLow' | 'minValidJudges' | 'minRetained'

const FIELD_LABELS: { key: NumericRuleField; label: string; hint: string }[] = [
  { key: 'dropHigh', label: '去掉最高分个数', hint: '每队每个分项去掉的最高评委分数量' },
  { key: 'dropLow', label: '去掉最低分个数', hint: '每队每个分项去掉的最低评委分数量' },
  { key: 'minValidJudges', label: '最少有效评委份数', hint: '不足时该分项直接待定（漏填/缺席不计入）' },
  { key: 'minRetained', label: '去高去低后最少保留份数', hint: '保留份数不足时该分项待定' },
]

export default function RulePanel({ scenario, match, frozen, frozenRules }: Props) {
  const { state, dispatch } = useStore()
  const ss = state.scenarios[scenario.id]
  const [tab, setTab] = useState<Tab>('shared')
  const liveRules = ss.rules
  const rules = frozenRules ?? liveRules
  const eff = effectiveRules(rules, match)
  const usingOverride = Boolean(match.override)

  const update = (key: NumericRuleField, raw: string) => {
    const n = Number(raw)
    if (Number.isNaN(n) || n < 0) return
    dispatch({ type: 'updateRules', rules: { ...liveRules, [key]: n } })
  }

  return (
    <div className="card">
      <h2>评分规则</h2>
      <div className="rule-tabs">
        <button
          className={`rule-tab ${tab === 'shared' ? 'active' : ''}`}
          onClick={() => setTab('shared')}
        >
          全场共用规则
        </button>
        <button
          className={`rule-tab ${tab === 'override' ? 'active' : ''}`}
          onClick={() => setTab('override')}
        >
          当场特例
          {usingOverride && <span className="badge badge-mini badge-pending" style={{ marginLeft: 6 }}>本场启用</span>}
        </button>
      </div>

      {frozen && frozenRules && (
        <div className="rule-note">
          本场结果已冻结，以下展示的是<strong>冻结时存档的规则依据</strong>。共用规则之后即使被修改，也不影响本存档；可切换到“共用规则”对比当前值。
        </div>
      )}

      {tab === 'shared' && (
        <>
          <div className="rule-grid">
            {FIELD_LABELS.map((f) => (
              <div className="rule-field" key={f.key}>
                <label title={f.hint}>
                  {f.label}
                  <span className="muted">（{f.hint}）</span>
                </label>
                <input
                  type="number"
                  min={0}
                  disabled={frozen}
                  value={rules[f.key] as number}
                  onChange={(e) => update(f.key, e.target.value)}
                />
                {frozen && liveRules[f.key] !== frozenRules![f.key] && (
                  <div className="small diff-row" style={{ display: 'block', marginTop: 6 }}>
                    当前共用规则已改为 <span className="diff-new">{liveRules[f.key] as number}</span>
                    ，冻结时为 <span className="diff-old">{frozenRules![f.key] as number}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="rule-field" style={{ marginTop: 12 }}>
            <label>并列加赛试算次序（按顺序逐项试算）</label>
            <div>
              {rules.tieBreakOrder.map((id, idx) => {
                const item = scenario.tieBreakItems.find((t) => t.id === id)
                return (
                  <span key={id} className="chip" style={{ marginRight: 8 }}>
                    {idx + 1}. {item?.name ?? id}
                  </span>
                )
              })}
            </div>
          </div>
          {!frozen && (
            <p className="muted small" style={{ marginBottom: 0 }}>
              修改共用规则后，未复核/需重核的场次会自动标记“需重核”；已复核与已冻结的场次不会被要求重新确认。
            </p>
          )}
        </>
      )}

      {tab === 'override' && (
        <>
          {!match.override ? (
            <p className="muted">本场没有当轮特例，全部走全场共用规则。</p>
          ) : (
            <div className="override-box">
              <h3 style={{ marginTop: 0 }}>特例说明</h3>
              <p style={{ margin: '0 0 10px' }}>{match.override.reason}</p>
              {FIELD_LABELS.map((f) => {
                const over = match.override?.[f.key]
                if (over === undefined) return null
                return (
                  <div className="diff-row" key={f.key}>
                    <span style={{ minWidth: 170 }}>{f.label}：</span>
                    <span className="diff-old">共用 {liveRules[f.key] as number}</span>
                    <span>→</span>
                    <span className="diff-new">本场 {over}</span>
                  </div>
                )
              })}
            </div>
          )}

          <h3>本场实际生效规则</h3>
          <ul className="reason-list">
            {FIELD_LABELS.map((f) => (
              <li key={f.key}>
                {f.label}：<strong>{eff[f.key] as number}</strong>
                {match.override?.[f.key] !== undefined && (
                  <span className="muted">（来自当场特例）</span>
                )}
              </li>
            ))}
            <li>
              加赛次序：
              {eff.tieBreakOrder
                .map((id) => scenario.tieBreakItems.find((t) => t.id === id)?.name ?? id)
                .join(' → ')}
            </li>
          </ul>

          <h3>哪些分会被排除 / 为什么出现待定</h3>
          <ul className="reason-list">
            <li>整轮缺席评委的所有分项分一律不参与，页面标“缺席”。</li>
            <li>在场评委单项漏填时该格标“漏填”，按缺一份有效分处理，<strong>不会当成 0 分</strong>。</li>
            <li>
              有效份数 ≥ {eff.minValidJudges} 才进入去高去低；每队每项去 {eff.dropHigh} 个最高、
              {eff.dropLow} 个最低。
            </li>
            <li>
              去高去低后保留分少于 {eff.minRetained} 份（例如人数不够还要去高去低），该分项标
              <strong>“待定”</strong>并在分项标题下写明原因。
            </li>
          </ul>
        </>
      )}
    </div>
  )
}
