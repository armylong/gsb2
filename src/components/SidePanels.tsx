import { useState } from 'react'
import { claimsAt, RELATION_TEXT } from '../engine'
import { GRIP_OPTIONS, type DrillStore } from '../store'
import type { EventKind, Side } from '../types'

const EVENT_NAME: Record<EventKind, string> = {
  firstTouch: '接棒人首次接触',
  jointHold: '两人共同持棒',
  fullRelease: '交棒人完全松开',
  drop: '棒落地（掉棒）',
}
const EVENT_COLOR: Record<EventKind, string> = {
  firstTouch: 'var(--c-touch)',
  jointHold: 'var(--c-joint)',
  fullRelease: 'var(--c-release)',
  drop: 'var(--critical)',
}
const SHAPE: Record<EventKind, string> = {
  firstTouch: '50%',
  jointHold: '2px',
  fullRelease: '0',
  drop: '0',
}

// ───────── 规则面板 ─────────
export function RulesPanel({ store }: { store: DrillStore }) {
  const { rules, setRules } = store
  const rows: { key: keyof typeof rules; title: string; desc: string }[] = [
    {
      key: 'requireFullRelease',
      title: '完全松开才算“交上”',
      desc: '关闭则首次接触即算完成（宽松口径，用于对照“碰过≠接住”的争议）',
    },
    {
      key: 'strictLine',
      title: '压线按出区处理（严格）',
      desc: '开启：棒身必须整体在线内；关闭：棒的任一部分在线内即可',
    },
    {
      key: 'allowRetryAfterDrop',
      title: '掉棒后允许拾起重交',
      desc: '关闭则棒落地直接判犯规',
    },
  ]
  return (
    <div className="card">
      <h2>① 课堂判定规则（先定规则再看画面）</h2>
      {rows.map((r) => (
        <div className="rule-row" key={r.key}>
          <input
            type="checkbox"
            checked={rules[r.key]}
            onChange={(e) => setRules({ ...rules, [r.key]: e.target.checked })}
            id={`rule-${r.key}`}
          />
          <div>
            <label htmlFor={`rule-${r.key}`}>
              <strong>{r.title}</strong>
            </label>
            <div className="desc">{r.desc}</div>
          </div>
        </div>
      ))}
    </div>
  )
}

// ───────── 事件与判定面板 ─────────
export function EventsPanel({ store }: { store: DrillStore }) {
  const { attemptResults } = store
  return (
    <div className="card">
      <h2>② 关键事件与判定结论</h2>
      {attemptResults.map((r) => (
        <div key={r.attempt.id} className="section-gap">
          <h3>
            {r.attempt.isRetry ? '重交尝试' : '第 1 次交接'}（帧 {r.attempt.frameRange[0] + 1}–
            {r.attempt.frameRange[1] + 1}）
          </h3>
          {r.events.length === 0 && <p className="hint">该尝试内未检出关键事件。</p>}
          {r.events.map((e) => (
            <div className="event-row" key={e.kind}>
              <span
                className="shape"
                style={{ background: EVENT_COLOR[e.kind], borderRadius: SHAPE[e.kind] }}
              />
              <strong>{EVENT_NAME[e.kind]}</strong>
              <span className="frame-tag">
                {e.earliest === e.latest
                  ? `不晚于第 ${e.earliest + 1} 帧`
                  : `可能在第 ${e.earliest + 1}–${e.latest + 1} 帧`}
                {e.pinnedFrame !== undefined && '（人工钉定）'}
              </span>
              <div style={{ width: '100%', display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                {e.relations.map((rel) => (
                  <span
                    key={rel.frameIndex}
                    className={`relation-chip ${
                      rel.relation === 'after'
                        ? 'bad'
                        : rel.relation === 'straddling-exit'
                          ? 'warn'
                          : ''
                    }`}
                    title={`第 ${rel.frameIndex + 1} 帧`}
                  >
                    帧{rel.frameIndex + 1}：{RELATION_TEXT[rel.relation]}
                  </span>
                ))}
              </div>
            </div>
          ))}
          <div className={`verdict-box ${r.verdict.status}`}>
            <span className={`badge ${r.verdict.status}`}>
              <span className="dot" />
              {r.verdict.label}
            </span>
            <div className="reason">{r.verdict.reason}</div>
          </div>
          {r.rejectedObs.length > 0 && (
            <div className="hint">⚠ {r.rejectedObs.length} 条人工观察与画面事实矛盾，未被采纳（见观察面板）。</div>
          )}
        </div>
      ))}
      <p className="hint" style={{ marginTop: 8 }}>
        采样只覆盖离散帧：事件实际发生在两帧之间，默认只能标“不晚于某帧”；补人工观察后可钉定或展开为区间。
      </p>
    </div>
  )
}

// ───────── 两侧主张与冲突面板 ─────────
export function ClaimsPanel({ store }: { store: DrillStore }) {
  const { lane, frameIndex, conflicts, setFrameIndex } = store
  const claims = claimsAt(lane, frameIndex)
  return (
    <div className="card">
      <h2>③ 两侧观察主张</h2>
      <h3>当前第 {frameIndex + 1} 帧</h3>
      {claims.map((c) => (
        <div
          key={c.side}
          className={`claim-box ${c.side} ${c.visible ? '' : 'blocked'}`}
        >
          <strong>{c.side === 'inner' ? '内侧观察员' : '外侧观察员'}</strong>
          <div>{c.claim}</div>
        </div>
      ))}

      <h3 className="section-gap">冲突帧清单（{conflicts.length}）</h3>
      {conflicts.length === 0 && <p className="hint">本跑道两侧记录一致，没有主张冲突。</p>}
      {conflicts.map((cf) => (
        <div key={cf.id} className="conflict-item" onClick={() => setFrameIndex(cf.frameIndex)}>
          <strong>{cf.summary}</strong>
          <div style={{ marginTop: 4, display: 'grid', gap: 2 }}>
            <span>内侧：{cf.innerClaim.claim}</span>
            <span>外侧：{cf.outerClaim.claim}</span>
          </div>
        </div>
      ))}
    </div>
  )
}

// ───────── 相邻帧对比面板 ─────────
const FIELD_LABELS: { key: 'incomingX' | 'outgoingX' | 'batonBack' | 'batonFront' | 'grip' | 'dropped'; label: string }[] = [
  { key: 'incomingX', label: '交棒人位置 (m)' },
  { key: 'outgoingX', label: '接棒人位置 (m)' },
  { key: 'batonBack', label: '棒后端 (m)' },
  { key: 'batonFront', label: '棒前端 (m)' },
  { key: 'grip', label: '持棒状态' },
  { key: 'dropped', label: '是否掉棒' },
]

const GRIP_TEXT: Record<string, string> = {
  incoming: '交棒人单持',
  joint: '共同持棒',
  outgoing: '接棒人单持',
  loose: '棒离手',
}

export function DiffPanel({ store }: { store: DrillStore }) {
  const { lane, diffPair, toggleDiff, setFrameIndex } = store
  if (!diffPair) {
    return (
      <div className="card">
        <h2>④ 相邻帧对比</h2>
        <p className="hint">
          在时间条上双击一帧，再双击它的相邻帧，即可看清两帧之间棒、人、持棒状态各差了什么——“帧间不确定”就藏在这 0.2
          秒里。
        </p>
      </div>
    )
  }
  const [a, b] = diffPair
  const fa = lane.frames[a]!
  const fb = lane.frames[b]!
  const fmt = (key: string, f: typeof fa) => {
    const v = f[key as keyof typeof f]
    if (key === 'grip') return GRIP_TEXT[v as string]
    if (key === 'dropped') return v ? '是（棒落地）' : '否'
    return typeof v === 'number' ? v.toFixed(2) : String(v)
  }
  return (
    <div className="card">
      <h2>④ 相邻帧对比</h2>
      <div className="controls-row" style={{ marginTop: 0 }}>
        <button className="tight" onClick={() => setFrameIndex(a)}>
          跳到帧 {a + 1}
        </button>
        <button className="tight" onClick={() => setFrameIndex(b)}>
          跳到帧 {b + 1}
        </button>
        <button className="tight" onClick={() => toggleDiff(a)}>
          清除对比
        </button>
      </div>
      <table className="diff" style={{ marginTop: 8 }}>
        <thead>
          <tr>
            <th>字段</th>
            <th>帧 {a + 1}（{fa.t.toFixed(1)}s）</th>
            <th>帧 {b + 1}（{fb.t.toFixed(1)}s）</th>
          </tr>
        </thead>
        <tbody>
          {FIELD_LABELS.map(({ key, label }) => {
            const changed = fmt(key as string, fa) !== fmt(key as string, fb)
            return (
              <tr key={key as string}>
                <td>{label}</td>
                <td className={changed ? 'changed' : ''}>{fmt(key as string, fa)}</td>
                <td className={changed ? 'changed' : ''}>{fmt(key as string, fb)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="hint" style={{ marginTop: 8 }}>
        红色格即两帧间发生变化的字段。若关键变化只出现在两帧之间，结论只能给区间——去“人工观察”面板补证据。
      </p>
    </div>
  )
}

// ───────── 人工观察面板 ─────────
export function ObservationPanel({ store }: { store: DrillStore }) {
  const { lane, frameIndex, observations, addObservation, removeObservation, attemptResults } = store
  const [side, setSide] = useState<Side>('inner')
  const [event, setEvent] = useState<EventKind | ''>('')
  const [mode, setMode] = useState<'pin' | 'bracket' | 'note'>('pin')
  const [bracketEnd, setBracketEnd] = useState<number>(frameIndex)
  const [text, setText] = useState('')

  const rejectedIds = new Set(attemptResults.flatMap((r) => r.rejectedObs))

  const submit = () => {
    // bracket 另一端默认取相邻帧，并保证与起点不同
    const end =
      mode === 'bracket'
        ? bracketEnd === frameIndex
          ? Math.min(frameIndex + 1, lane.frames.length - 1)
          : bracketEnd
        : undefined
    addObservation({
      side,
      frameIndex,
      event: event === '' ? null : event,
      mode: event === '' ? 'note' : mode,
      bracketEnd: end,
      text: text.trim() || '（无文字，仅事件约束）',
    })
    setText('')
  }

  return (
    <div className="card">
      <h2>⑤ 补一条人工观察</h2>
      <div className="inline-form">
        <div className="row2">
          <label>
            观察侧
            <select value={side} onChange={(e) => setSide(e.target.value as Side)}>
              <option value="inner">内侧</option>
              <option value="outer">外侧</option>
            </select>
          </label>
          <label>
            约束事件
            <select value={event} onChange={(e) => setEvent(e.target.value as EventKind | '')}>
              <option value="">纯文字备注（不约束结论）</option>
              <option value="firstTouch">首次接触</option>
              <option value="jointHold">共同持棒</option>
              <option value="fullRelease">完全松开</option>
              <option value="drop">掉棒</option>
            </select>
          </label>
        </div>
        {event !== '' && (
          <div className="row2">
            <label>
              约束方式
              <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
                <option value="pin">钉在当前帧（帧 {frameIndex + 1}）</option>
                <option value="bracket">限定在两帧之间</option>
              </select>
            </label>
            {mode === 'bracket' && (
              <label>
                区间另一端
                <select
                  value={bracketEnd}
                  onChange={(e) => setBracketEnd(Number(e.target.value))}
                >
                  {lane.frames.map((f) => (
                    <option key={f.id} value={f.index}>
                      帧 {f.index + 1}（{f.t.toFixed(1)}s）
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
        <label>
          观察内容
          <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="例：我在内侧看清交棒人手指在出口线前已张开" />
        </label>
        <button className="primary tight" onClick={submit}>
          追加观察并更新结论
        </button>
      </div>

      <h3 className="section-gap">已记录观察（{observations.length}）</h3>
      {observations.length === 0 && <p className="hint">暂无人工观察，结论完全来自画面帧。</p>}
      {observations.map((o) => (
        <div key={o.id} className={`obs-item ${rejectedIds.has(o.id) ? 'rejected' : ''}`}>
          <div className="meta">
            {o.side === 'inner' ? '内侧' : '外侧'} · 帧 {o.frameIndex + 1}
            {o.event ? ` · ${EVENT_NAME[o.event]}` : ' · 文字备注'} ·{' '}
            {o.mode === 'pin' ? '钉定' : o.mode === 'bracket' ? `区间至帧 ${(o.bracketEnd ?? 0) + 1}` : '备注'}
          </div>
          <div>{o.text}</div>
          {rejectedIds.has(o.id) && (
            <div style={{ color: 'var(--critical)', marginTop: 4 }}>
              ⚠ 与画面推出的事件帧区间矛盾，未采纳
            </div>
          )}
          <button className="tight" style={{ marginTop: 6 }} onClick={() => removeObservation(o.id)}>
            删除
          </button>
        </div>
      ))}
    </div>
  )
}

// ───────── 虚构事实编辑面板 ─────────
export function FactEditorPanel({ store }: { store: DrillStore }) {
  const { lane, rawLane, frameIndex, editFrameFact, editZoneFact, editVisibility, resetLane } = store
  const f = lane.frames[frameIndex]!
  const changed = JSON.stringify(lane) !== JSON.stringify(rawLane)
  return (
    <div className="card">
      <h2>⑥ 更改虚构事实（仅影响本跑道）</h2>
      <div className="fact-editor">
        <h3>交接区边线（当前编辑帧：{frameIndex + 1}）</h3>
        <label>
          入口线 (m)
          <input
            type="number"
            step={0.5}
            value={lane.zone.start}
            onChange={(e) => editZoneFact('zoneStart', Number(e.target.value))}
          />
        </label>
        <label>
          出口线 (m)
          <input
            type="number"
            step={0.5}
            value={lane.zone.end}
            onChange={(e) => editZoneFact('zoneEnd', Number(e.target.value))}
          />
        </label>

        <h3 className="section-gap">第 {frameIndex + 1} 帧画面</h3>
        <label>
          棒前端 (m)
          <input
            type="number"
            step={0.1}
            value={f.batonFront}
            onChange={(e) => editFrameFact(frameIndex, { batonFront: Number(e.target.value) })}
          />
        </label>
        <label>
          交棒人 (m)
          <input
            type="number"
            step={0.1}
            value={f.incomingX}
            onChange={(e) => editFrameFact(frameIndex, { incomingX: Number(e.target.value) })}
          />
        </label>
        <label>
          接棒人 (m)
          <input
            type="number"
            step={0.1}
            value={f.outgoingX}
            onChange={(e) => editFrameFact(frameIndex, { outgoingX: Number(e.target.value) })}
          />
        </label>
        <label>
          持棒状态
          <select
            value={f.grip}
            onChange={(e) =>
              editFrameFact(frameIndex, { grip: e.target.value as (typeof GRIP_OPTIONS)[number]['value'] })
            }
          >
            {GRIP_OPTIONS.map((g) => (
              <option key={g.value} value={g.value}>
                {g.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          掉棒
          <input
            type="checkbox"
            checked={f.dropped}
            onChange={(e) => editFrameFact(frameIndex, { dropped: e.target.checked })}
          />
        </label>

        <h3 className="section-gap">两侧可见性（模拟遮挡）</h3>
        <div className="vis-row">
          <label>
            <input
              type="checkbox"
              checked={f.visibility.inner}
              onChange={(e) => editVisibility(frameIndex, 'inner', e.target.checked)}
            />
            内侧可见
          </label>
          <label>
            <input
              type="checkbox"
              checked={f.visibility.outer}
              onChange={(e) => editVisibility(frameIndex, 'outer', e.target.checked)}
            />
            外侧可见
          </label>
        </div>
      </div>
      <div className="controls-row">
        <button className="tight" onClick={resetLane} disabled={!changed}>
          ↺ 恢复本跑道原始虚构事实
        </button>
        {!changed && <span className="hint">当前与原始样例一致</span>}
      </div>
      <p className="hint" style={{ marginTop: 8 }}>
        所有数字、画面均为编造。改任一事实后，只有当前跑道的事件标记、压线关系与判定说明重算，其他跑道不受影响。
      </p>
    </div>
  )
}
