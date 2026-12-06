import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  graphemes,
  markStates,
  resolveDirection,
  snapOffset,
  type Para,
  type ParaDirection,
} from '../model'

export interface Jump {
  paraId: string
  from: number
  to: number
  key: number
}

interface Props {
  para: Para
  index: number
  active: boolean
  jump: Jump | null
  editorRef: (paraId: string, el: HTMLTextAreaElement | null) => void
  onChangeText: (paraId: string, value: string) => void
  onDirection: (paraId: string, dir: ParaDirection) => void
  onMarkSelection: (paraId: string, from: number, to: number) => void
  onRemoveMark: (paraId: string, markId: string) => void
  onReaffirmMark: (paraId: string, markId: string) => void
  onRepinMark: (paraId: string, markId: string, from: number, to: number) => void
  onSplitAt: (paraId: string, at: number) => void
  onMergeDown: (paraId: string) => void
  onDeletePara: (paraId: string) => void
  onFocusPara: (paraId: string) => void
  onSelectionChange: (paraId: string, from: number, to: number) => void
  onNotice: (msg: string, kind?: 'ok' | 'warn') => void
}

const DIR_OPTIONS: { value: ParaDirection; label: string; hint: string }[] = [
  { value: 'auto', label: '按内容', hint: '按第一个强字符自动判断' },
  { value: 'ltr', label: '左起', hint: '强制整段从左往右' },
  { value: 'rtl', label: '右起', hint: '强制整段从右往左' },
]

export function ParaEditor({
  para,
  index,
  active,
  jump,
  editorRef,
  onChangeText,
  onDirection,
  onMarkSelection,
  onRemoveMark,
  onReaffirmMark,
  onRepinMark,
  onSplitAt,
  onMergeDown,
  onDeletePara,
  onFocusPara,
  onSelectionChange,
  onNotice,
}: Props) {
  const ref = useRef<HTMLTextAreaElement | null>(null)
  const [sel, setSel] = useState({ from: 0, to: 0, caret: null as number | null })
  const [fixOpen, setFixOpen] = useState<string | null>(null)
  const [fixFrom, setFixFrom] = useState(0)
  const [fixTo, setFixTo] = useState(0)
  const [anchorToast, setAnchorToast] = useState<string | null>(null)
  const [splitToast, setSplitToast] = useState<string | null>(null)

  const res = resolveDirection(para)
  const dir = res.dir
  const states = markStates(para)
  const issues = states.filter((s) => s.state !== 'valid')

  const syncSel = () => {
    const el = ref.current
    if (!el) return
    const from = el.selectionStart ?? 0
    const to = el.selectionEnd ?? 0
    setSel({ from, to, caret: from === to ? from : null })
    onSelectionChange(para.id, from, to)
  }

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.max(64, el.scrollHeight)}px`
  }, [para.text])

  useEffect(() => {
    const el = ref.current
    if (!el || !jump || jump.paraId !== para.id) return
    el.focus()
    el.setSelectionRange(jump.from, jump.to)
    setSel({
      from: jump.from,
      to: jump.to,
      caret: jump.from === jump.to ? jump.from : null,
    })
    onSelectionChange(para.id, jump.from, jump.to)
    const t = window.setTimeout(() => el.scrollIntoView({ block: 'center', behavior: 'smooth' }), 40)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump, para.id])

  const caretChar = useMemo(() => {
    if (sel.caret == null) return null
    const c = sel.caret
    if (c === 0) return '段首之前'
    if (c >= para.text.length) return '段尾之后'
    const g = graphemes(para.text).find((x) => x.start <= c && x.end > c)
    if (!g) return null
    return `“${g.text}” 第 ${g.start}–${g.end}`
  }, [sel.caret, para.text])

  const selLabel =
    sel.from === sel.to
      ? sel.caret == null
        ? `选区 ${sel.from}–${sel.to}`
        : `插入点 ${sel.from}`
      : `选区 ${sel.from}–${sel.to} · ${sel.to - sel.from} 字符`

  const liveSel = () => {
    const el = ref.current
    if (!el) return { from: sel.from, to: sel.to, caret: sel.caret }
    const from = el.selectionStart ?? 0
    const to = el.selectionEnd ?? 0
    return { from, to, caret: from === to ? from : null }
  }

  const splitHere = () => {
    const live = liveSel()
    const at = snapOffset(para.text, live.caret ?? live.to)
    if (at <= 0 || at >= para.text.length) {
      onNotice('拆分点必须在段内：把光标放在想切开的位置（段首段尾不能拆）', 'warn')
      return
    }
    if (crossingMarks().length) {
      setSplitToast(
        `切口落在固定块 ${crossingMarks().map((m) => JSON.stringify(m.asserted)).join('、')} 中间：` +
          '两半各留一段标记，都标成"拆段时切开"，可点"原地修正"重新钉住完整的编号。',
      )
      window.setTimeout(() => setSplitToast(null), 6000)
    }
    onSplitAt(para.id, at)
  }

  const crossingMarks = () => {
    const live = liveSel()
    const at = snapOffset(para.text, live.caret ?? live.to)
    return para.marks.filter((m) => m.start < at && m.end > at)
  }

  const insertAtSelection = (text: string) => {
    const el = ref.current
    if (!el) return
    const from = el.selectionStart ?? 0
    const to = el.selectionEnd ?? 0
    const next = para.text.slice(0, from) + text + para.text.slice(to)
    el.focus()
    onChangeText(para.id, next)
    const caret = from + text.length
    requestAnimationFrame(() => {
      const cur = ref.current
      if (!cur) return
      cur.setSelectionRange(caret, caret)
      cur.scrollTop = cur.scrollHeight
      setSel({ from: caret, to: caret, caret })
    })
    setAnchorToast(`已在 ${from} 位置插入 ${JSON.stringify(text)}：段首从数字变成了${text.trim() ? '字母' : '空'}，看方向栏与预览`)
    window.setTimeout(() => setAnchorToast(null), 5200)
  }

  const openFix = (markId: string, from: number, to: number) => {
    setFixOpen(markId)
    setFixFrom(Math.max(0, Math.min(from, para.text.length)))
    setFixTo(Math.max(0, Math.min(to, para.text.length)))
  }

  return (
    <section
      className={`para ${active ? 'para-active' : ''}`}
      data-para={para.id}
      data-index={index}
      data-dir={dir}
      onFocusCapture={() => onFocusPara(para.id)}
      aria-label={`段 ${index + 1}`}
    >
      <header className="para-head">
        <span className="para-no">{index + 1}</span>
        <span className={`dir-chip ${dir}`}>{dir === 'rtl' ? 'RTL · 右起' : 'LTR · 左起'}</span>
        <span className="dir-reason" data-first-strong={res.strong?.char ?? ''}>
          {dirReason(para)}
        </span>
        <span className="spacer" />
        <div className="dir-toggle" role="group" aria-label="段落阅读方向">
          {DIR_OPTIONS.map((o) => (
            <button
              key={o.value}
              className={`mini ${para.direction === o.value ? 'on' : ''}`}
              onClick={() => onDirection(para.id, o.value)}
              title={o.hint}
              aria-pressed={para.direction === o.value}
            >
              {o.label}
            </button>
          ))}
        </div>
      </header>

      {para.tag && <div className="para-tag">{para.tag}</div>}
      {anchorToast && <div className="anchor-toast">{anchorToast}</div>}
      {splitToast && <div className="anchor-toast warn">{splitToast}</div>}

      <textarea
        ref={(el) => {
          ref.current = el
          editorRef(para.id, el)
        }}
        className="para-text"
        dir={dir}
        spellCheck={false}
        rows={2}
        aria-label={`段 ${index + 1} 的留言文本`}
        value={para.text}
        placeholder="在这一段输入留言…"
        onChange={(e) => {
          onChangeText(para.id, e.currentTarget.value)
          syncSel()
        }}
        onSelect={syncSel}
        onKeyUp={syncSel}
        onClick={syncSel}
        onMouseUp={syncSel}
        onBlur={syncSel}
      />

      <LogicalRuler para={para} from={sel.from} to={sel.to} />

      <div className="para-meta">
        <span className="meta-sel">
          编辑区：{selLabel}
          {caretChar && <span className="meta-char"> · 光标在 {caretChar}</span>}
        </span>
        <span className="spacer" />
        <button
          className="mini"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const live = liveSel()
            onMarkSelection(para.id, live.from, live.to)
          }}
          title="把编辑器里选中的文字标成始终从左读的固定块"
        >
          标记选中为固定块
        </button>
        <button
          className="mini"
          onMouseDown={(e) => e.preventDefault()}
          onClick={splitHere}
          title="在编辑器插入点处拆分本段"
        >
          在插入点拆分
        </button>
        {issues.length > 0 && (
          <button
            className="mini warn"
            onClick={() => {
              const st = issues[0]
              openFix(st.mark.id, st.mark.start, st.mark.end)
            }}
          >
            修正 {issues.length} 个失效标记
          </button>
        )}
        {para.text.trimStart().length > 0 && /^[\d0-9]/.test(para.text.trimStart()) && (
          <button
            className="mini"
            onClick={() => {
              const el = ref.current
              if (el) {
                el.focus()
                el.setSelectionRange(0, 0)
                setSel({ from: 0, to: 0, caret: 0 })
              }
              insertAtSelection('م')
            }}
            title="在段首插入一个阿拉伯字母，观察自动方向从 LTR 翻成 RTL"
          >
            段首插阿拉伯字母
          </button>
        )}
        <button className="mini" onClick={() => onMergeDown(para.id)} title="把下一段并入本段">
          并入下一段
        </button>
        <button className="mini danger" onClick={() => onDeletePara(para.id)} title="删除整段">
          删段
        </button>
      </div>

      {para.marks.length > 0 && (
        <div className="marks">
          {states.map((st) => (
            <div key={st.mark.id} className={`mark-card ${st.state}`}>
              <span className="mark-swatch" aria-hidden />
              <span className="mark-main">
                <span className="mark-text">{JSON.stringify(st.mark.asserted || '')}</span>
                <span className="mark-range">
                  录入位置 {st.mark.start}–{st.mark.end}
                </span>
                {st.state === 'valid' ? (
                  <span className="mark-status ok">
                    {st.mark.issue === 'split' ? '拆分后的半块，仍有效' : '仍有效'} · 起始 {st.mark.start}，结束 {st.mark.end}
                  </span>
                ) : (
                  <span className={`mark-status ${st.state}`}>
                    {st.state === 'gone' ? '已失效' : st.state === 'truncated' ? '边界被删减，部分失效' : '内容被改，已失效'}：{st.detail}
                  </span>
                )}
              </span>
              {(st.state === 'edited' || st.state === 'truncated' || st.mark.issue === 'split') && (
                <>
                  <button
                    className="mini fix"
                    onClick={() => openFix(st.mark.id, st.mark.start, st.mark.end)}
                  >
                    原地修正
                  </button>

                  <button className="mini" onClick={() => onReaffirmMark(para.id, st.mark.id)}>
                    采用当前范围
                  </button>
                </>
              )}
              {st.state === 'gone' && (
                <button className="mini fix" onClick={() => onRemoveMark(para.id, st.mark.id)}>
                  清除失效标记
                </button>
              )}
              {st.state === 'valid' && (
                <button className="mini" onClick={() => onRemoveMark(para.id, st.mark.id)}>
                  去掉标记
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {fixOpen && (
        <FixPanel
          para={para}
          markId={fixOpen}
          from={fixFrom}
          to={fixTo}
          onFrom={setFixFrom}
          onTo={setFixTo}
          onClose={() => setFixOpen(null)}
          onRepin={() => {
            onRepinMark(para.id, fixOpen, Math.min(fixFrom, fixTo), Math.max(fixFrom, fixTo))
            setFixOpen(null)
          }}
          onRemove={() => {
            onRemoveMark(para.id, fixOpen)
            setFixOpen(null)
          }}
        />
      )}
    </section>
  )
}

function dirReason(p: Para): string {
  const r = resolveDirection(p)
  if (p.direction !== 'auto') return '手动指定，忽略内容'
  if (r.fallback) return '没有字母类强字符 → 默认左起'
  return `按首个字母 “${r.strong?.char}” ${r.code}`
}

function LogicalRuler({ para, from, to }: { para: Para; from: number; to: number }) {
  const len = para.text.length
  if (len === 0) return <div className="ruler ruler-empty">（空段：没有可映射的字符）</div>
  const a = Math.min(from, to)
  const b = Math.max(from, to)
  const pct = (v: number) => `${(v / len) * 100}%`
  const marks = para.marks.filter((m) => m.end > m.start)
  return (
    <div className="ruler" aria-label="按录入次序的字符位置条">
      {marks.map((m) => (
        <span
          key={m.id}
          className="ruler-mark"
          style={{ left: pct(m.start), width: pct(m.end - m.start) }}
          title={`固定块 ${JSON.stringify(m.asserted)}`}
        />
      ))}
      {a !== b && (
        <span
          className="ruler-sel"
          style={{ left: pct(a), width: pct(b - a) }}
          title={`选区 ${a}–${b}`}
        />
      )}
      <span className="ruler-tick start">0</span>
      <span className="ruler-tick mid">{Math.floor(len / 2)}</span>
      <span className="ruler-tick end">{len}</span>
    </div>
  )
}

function FixPanel({
  para,
  markId,
  from,
  to,
  onFrom,
  onTo,
  onClose,
  onRepin,
  onRemove,
}: {
  para: Para
  markId: string
  from: number
  to: number
  onFrom: (n: number) => void
  onTo: (n: number) => void
  onClose: () => void
  onRepin: () => void
  onRemove: () => void
}) {
  const st = markStates(para).find((s) => s.mark.id === markId)
  if (!st) return null
  const lo = Math.min(from, to)
  const hi = Math.max(from, to)
  const current = para.text.slice(lo, hi)
  const valid = hi > lo && current.length > 0
  return (
    <div className="fix-panel">
      <div className="fix-head">
        原地修正固定块 <code>{JSON.stringify(st.mark.asserted)}</code>
        <span className="spacer" />
        <button className="mini" onClick={onClose}>关闭</button>
      </div>
      <div className="fix-sentence" dir={resolveDirection(para).dir}>
        {para.text.slice(0, lo)}
        <span className="fix-hl">{current || '∅'}</span>
        {para.text.slice(hi)}
      </div>
      <div className="fix-row">
        <label>
          起点
          <input
            type="number"
            min={0}
            max={para.text.length}
            value={lo}
            onChange={(e) => onFrom(Math.max(0, Math.min(para.text.length, Number(e.target.value))))}
          />
        </label>
        <label>
          终点
          <input
            type="number"
            min={0}
            max={para.text.length}
            value={hi}
            onChange={(e) => onTo(Math.max(0, Math.min(para.text.length, Number(e.target.value))))}
          />
        </label>
        <span className="fix-num">
          {lo}–{hi} · {JSON.stringify(current || '')} · {hi - lo} 字符
        </span>
      </div>
      <div className="fix-actions">
        <button className="mini on" disabled={!valid} onClick={onRepin}>
          重新钉到这段文字
        </button>
        <button className="mini danger" onClick={onRemove}>
          删除这个标记
        </button>
        <span className="fix-tip">
          {valid
            ? '重新钉住后，固定块以当前范围内的字为准。'
            : '范围为空的修正会删除这个固定块。'}
        </span>
      </div>
    </div>
  )
}
