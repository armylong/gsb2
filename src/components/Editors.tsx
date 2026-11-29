// 左栏编辑面板：字体（字宽+轮廓）、字母分组、组规则与单独规则
import { useState } from 'react'
import type { FontDef, RuleSet } from '../kerning/types'
import { uid } from '../kerning/types'

// ---------- 字体 ----------

export function FontEditor({
  font,
  onChange,
}: {
  font: FontDef
  onChange: (f: FontDef) => void
}) {
  const [open, setOpen] = useState(false)
  const [editCh, setEditCh] = useState<string | null>(null)
  const [newCh, setNewCh] = useState('')

  const update = (ch: string, patch: Partial<{ advance: number; rows: string[] }>) =>
    onChange(font.map((l) => (l.ch === ch ? { ...l, ...patch } : l)))

  return (
    <div className="panel">
      <h3 onClick={() => setOpen(!open)} className="collapsible">
        {open ? '▾' : '▸'} 字母与字宽（{font.length} 个）
      </h3>
      {open && (
        <>
          <div className="hint">轮廓用 7 行文本表示：# 为实、. 为虚，每格 10 单位，字身总高 70。</div>
          <div className="font-list">
            {font.map((l) => (
              <div key={l.ch} className="font-item">
                <span className="font-ch">{l.ch === ' ' ? '␣' : l.ch}</span>
                <label>
                  字宽
                  <input
                    type="number"
                    value={l.advance}
                    onChange={(e) => update(l.ch, { advance: Number(e.target.value) || 0 })}
                  />
                </label>
                {l.ch !== ' ' && (
                  <button onClick={() => setEditCh(editCh === l.ch ? null : l.ch)}>轮廓</button>
                )}
                {l.ch !== ' ' && (
                  <button onClick={() => onChange(font.filter((x) => x.ch !== l.ch))}>删</button>
                )}
              </div>
            ))}
          </div>
          {editCh &&
            (() => {
              const l = font.find((x) => x.ch === editCh)
              if (!l) return null
              const rows = [...l.rows]
              while (rows.length < 7) rows.push('')
              return (
                <div className="outline-editor">
                  <div className="hint">「{l.ch}」轮廓（7 行）</div>
                  {rows.slice(0, 7).map((row, i) => (
                    <input
                      key={i}
                      className="outline-row"
                      value={row}
                      onChange={(e) => {
                        const v = e.target.value.replace(/[^#.]/g, '').slice(0, 8)
                        const next = [...rows.slice(0, 7)]
                        next[i] = v
                        update(l.ch, { rows: next })
                      }}
                    />
                  ))}
                </div>
              )
            })()}
          <div className="row">
            <input
              placeholder="新字母"
              value={newCh}
              maxLength={1}
              onChange={(e) => setNewCh(e.target.value.toUpperCase())}
              style={{ width: 60 }}
            />
            <button
              disabled={!newCh || font.some((l) => l.ch === newCh)}
              onClick={() => {
                onChange([...font, { ch: newCh, advance: 60, rows: Array(7).fill('') }])
                setNewCh('')
              }}
            >
              加字母
            </button>
          </div>
        </>
      )}
    </div>
  )
}

// ---------- 分组 ----------

export function GroupEditor({
  rules,
  onChange,
}: {
  rules: RuleSet
  onChange: (r: RuleSet) => void
}) {
  const side = (key: 'leftGroups' | 'rightGroups', title: string, hint: string) => (
    <div className="group-side">
      <h4>{title}</h4>
      <div className="hint">{hint}</div>
      {rules[key].map((g) => (
        <div key={g.id} className="group-item">
          <input
            className="gname"
            value={g.name}
            onChange={(e) =>
              onChange({
                ...rules,
                [key]: rules[key].map((x) => (x.id === g.id ? { ...x, name: e.target.value } : x)),
              })
            }
          />
          <input
            className="gchars"
            value={g.chars}
            placeholder="字母，如 AVWY"
            onChange={(e) => {
              const chars = [...new Set(e.target.value.toUpperCase().replace(/\s/g, ''))].join('')
              onChange({
                ...rules,
                [key]: rules[key].map((x) => (x.id === g.id ? { ...x, chars } : x)),
              })
            }}
          />
          <button
            title="删除组（连带删掉引用它的组规则）"
            onClick={() =>
              onChange({
                ...rules,
                [key]: rules[key].filter((x) => x.id !== g.id),
                groupRules: rules.groupRules.filter(
                  (r) => r.leftGroupId !== g.id && r.rightGroupId !== g.id,
                ),
              })
            }
          >
            删
          </button>
        </div>
      ))}
      <button
        onClick={() =>
          onChange({ ...rules, [key]: [...rules[key], { id: uid(), name: '新组', chars: '' }] })
        }
      >
        + 加一组
      </button>
    </div>
  )

  return (
    <div className="panel">
      <h3>字母分组</h3>
      <div className="hint">
        同一字母被同侧两个组收下会形成未解决的组关系，校样将暂时沿用最近一次可用结果。
      </div>
      <div className="group-sides">
        {side('leftGroups', '前字分组', '按字对里前一个字母分组')}
        {side('rightGroups', '后字分组', '按字对里后一个字母分组')}
      </div>
    </div>
  )
}

// ---------- 规则 ----------

export function RulesEditor({
  rules,
  onChange,
}: {
  rules: RuleSet
  onChange: (r: RuleSet) => void
}) {
  const [lg, setLg] = useState('')
  const [rg, setRg] = useState('')
  const [gval, setGval] = useState('-8')
  const [ol, setOl] = useState('')
  const [or, setOr] = useState('')
  const [oval, setOval] = useState('0')

  const gname = (id: string, side: 'left' | 'right') =>
    (side === 'left' ? rules.leftGroups : rules.rightGroups).find((g) => g.id === id)?.name ?? '?'

  const addGroupRule = () => {
    const v = Number(gval)
    if (!lg || !rg || !Number.isFinite(v)) return
    const existing = rules.groupRules.find((r) => r.leftGroupId === lg && r.rightGroupId === rg)
    onChange({
      ...rules,
      groupRules: existing
        ? rules.groupRules.map((r) => (r === existing ? { ...r, value: v } : r))
        : [...rules.groupRules, { id: uid(), leftGroupId: lg, rightGroupId: rg, value: v }],
    })
  }

  const addOverride = () => {
    const v = Number(oval)
    if (!ol || !or || !Number.isFinite(v)) return
    const existing = rules.pairOverrides.find((o) => o.left === ol && o.right === or)
    onChange({
      ...rules,
      pairOverrides: existing
        ? rules.pairOverrides.map((o) => (o === existing ? { ...o, value: v } : o))
        : [...rules.pairOverrides, { id: uid(), left: ol, right: or, value: v }],
    })
  }

  return (
    <div className="panel">
      <h3>字距规则</h3>
      <h4>组与组的默认字距</h4>
      <div className="row">
        <select value={lg} onChange={(e) => setLg(e.target.value)}>
          <option value="">前字组…</option>
          {rules.leftGroups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}（{g.chars}）
            </option>
          ))}
        </select>
        <select value={rg} onChange={(e) => setRg(e.target.value)}>
          <option value="">后字组…</option>
          {rules.rightGroups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}（{g.chars}）
            </option>
          ))}
        </select>
        <input type="number" value={gval} onChange={(e) => setGval(e.target.value)} style={{ width: 64 }} />
        <button onClick={addGroupRule} disabled={!lg || !rg}>
          设定
        </button>
      </div>
      <ul className="rule-list">
        {rules.groupRules.map((r) => (
          <li key={r.id}>
            「{gname(r.leftGroupId, 'left')} → {gname(r.rightGroupId, 'right')}」= {r.value}
            <button
              onClick={() =>
                onChange({ ...rules, groupRules: rules.groupRules.filter((x) => x.id !== r.id) })
              }
            >
              删
            </button>
          </li>
        ))}
        {rules.groupRules.length === 0 && <li className="hint">（暂无组规则）</li>}
      </ul>
      <h4>单独字对（覆盖组规则）</h4>
      <div className="hint">填 0 也算明确覆盖；只有删除这条设置，才回到组默认。</div>
      <div className="row">
        <input
          value={ol}
          maxLength={1}
          placeholder="前"
          style={{ width: 40 }}
          onChange={(e) => setOl(e.target.value.toUpperCase().slice(-1))}
        />
        <input
          value={or}
          maxLength={1}
          placeholder="后"
          style={{ width: 40 }}
          onChange={(e) => setOr(e.target.value.toUpperCase().slice(-1))}
        />
        <input type="number" value={oval} onChange={(e) => setOval(e.target.value)} style={{ width: 64 }} />
        <button onClick={addOverride} disabled={!ol || !or}>
          设定
        </button>
      </div>
      <ul className="rule-list">
        {rules.pairOverrides.map((o) => (
          <li key={o.id}>
            {o.left}·{o.right} = {o.value}
            {o.value === 0 && <span className="tag">明确覆盖为 0</span>}
            <button
              onClick={() =>
                onChange({
                  ...rules,
                  pairOverrides: rules.pairOverrides.filter((x) => x.id !== o.id),
                })
              }
            >
              删
            </button>
          </li>
        ))}
        {rules.pairOverrides.length === 0 && <li className="hint">（暂无单独规则）</li>}
      </ul>
    </div>
  )
}
