// 规则试用：临时试一条规则，列出文本里每一处实际变化 / 被单独规则盖住的字对
import { useState } from 'react'
import type { RuleSet } from '../kerning/types'
import { diffTrial } from '../kerning/engine'
import type { TrialOccurrence, TrialRule } from '../kerning/engine'

export function TrialPanel({
  rules,
  text,
  disabled,
  onHighlight,
  onLocate,
  onApply,
}: {
  rules: RuleSet
  text: string
  disabled: boolean
  onHighlight: (m: Map<number, 'changed' | 'masked'>) => void
  onLocate: (index: number) => void
  onApply: (t: TrialRule) => void
}) {
  const [kind, setKind] = useState<'pair' | 'group'>('pair')
  const [left, setLeft] = useState('')
  const [right, setRight] = useState('')
  const [lgId, setLgId] = useState('')
  const [rgId, setRgId] = useState('')
  const [value, setValue] = useState('-8')
  const [results, setResults] = useState<TrialOccurrence[] | null>(null)

  const build = (): TrialRule | null => {
    const v = Number(value)
    if (!Number.isFinite(v)) return null
    if (kind === 'pair') {
      if (!left || !right) return null
      return { kind: 'pair', left, right, value: v }
    }
    if (!lgId || !rgId) return null
    return { kind: 'group', leftGroupId: lgId, rightGroupId: rgId, value: v }
  }

  const analyze = () => {
    const t = build()
    if (!t) return
    const occ = diffTrial(text, rules, t)
    setResults(occ)
    const m = new Map<number, 'changed' | 'masked'>()
    occ.forEach((o) => {
      if (o.masked) m.set(o.index, 'masked')
      else if (o.changed) m.set(o.index, 'changed')
    })
    onHighlight(m)
  }

  const changedCount = results?.filter((o) => o.changed).length ?? 0
  const maskedCount = results?.filter((o) => o.masked).length ?? 0

  return (
    <div className="panel">
      <h3>规则试用</h3>
      {disabled ? (
        <div className="hint">存在未解决的组关系，先解决冲突再试用规则。</div>
      ) : (
        <>
          <div className="row">
            <label>
              <input type="radio" checked={kind === 'pair'} onChange={() => setKind('pair')} /> 字对
            </label>
            <label>
              <input type="radio" checked={kind === 'group'} onChange={() => setKind('group')} /> 组对
            </label>
          </div>
          {kind === 'pair' ? (
            <div className="row">
              <input
                value={left}
                maxLength={1}
                placeholder="前"
                style={{ width: 40 }}
                onChange={(e) => setLeft(e.target.value.toUpperCase().slice(-1))}
              />
              <input
                value={right}
                maxLength={1}
                placeholder="后"
                style={{ width: 40 }}
                onChange={(e) => setRight(e.target.value.toUpperCase().slice(-1))}
              />
            </div>
          ) : (
            <div className="row">
              <select value={lgId} onChange={(e) => setLgId(e.target.value)}>
                <option value="">前字组…</option>
                {rules.leftGroups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
              <select value={rgId} onChange={(e) => setRgId(e.target.value)}>
                <option value="">后字组…</option>
                {rules.rightGroups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="row">
            <label>
              字距
              <input type="number" value={value} onChange={(e) => setValue(e.target.value)} style={{ width: 64 }} />
            </label>
            <button onClick={analyze}>分析影响</button>
            <button
              disabled={!build()}
              title="把这条试用规则正式写入当前版本"
              onClick={() => {
                const t = build()
                if (!t) return
                onApply(t)
                setResults(null)
                onHighlight(new Map())
              }}
            >
              应用为正式规则
            </button>
          </div>
          {results && (
            <>
              <div className="hint">
                命中 {results.length} 处：实际改变 {changedCount} 处，被单独规则盖住 {maskedCount} 处。
                点击条目可在校样中定位。
              </div>
              <ul className="trial-list">
                {results.map((o, i) => (
                  <li
                    key={i}
                    className={o.masked ? 'masked' : o.changed ? 'changed' : ''}
                    onClick={() => onLocate(o.index)}
                  >
                    #{o.index} {o.a}·{o.b}：{o.before} → {o.after}
                    {o.masked ? '（不生效）' : o.changed ? '（变了）' : '（不变）'}
                    {o.note && <div className="hint">{o.note}</div>}
                  </li>
                ))}
                {results.length === 0 && <li className="hint">当前文本没有这条规则能命中的字对</li>}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  )
}
