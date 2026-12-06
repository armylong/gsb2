import { useEffect, useMemo, useRef, useState } from 'react'
import {
  PRESETS,
  htmlForDoc,
  makePara,
  markStates,
  mergeParas,
  plainText,
  reaffirmMark,
  removeMark,
  repinMark,
  replaceText,
  resolveDirection,
  selectionPieces,
  splitPara,
  type Doc,
  type Para,
  type ParaDirection,
} from './model'
import { ParaEditor } from './components/ParaEditor'
import { PreviewPane, type ParaMeasure } from './components/PreviewPane'
import type { LogEntry } from './types'
import './styles.css'

interface Notice {
  id: number
  text: string
  kind: 'ok' | 'warn'
}

let seq = 0

export default function App() {
  const [doc, setDoc] = useState<Doc>(() => PRESETS[0].build())
  const [presetKey, setPresetKey] = useState(PRESETS[0].key)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [sel, setSel] = useState<{ paraId: string; anchor: number; focus: number } | null>(null)
  const [jump, setJump] = useState<{ paraId: string; from: number; to: number; key: number } | null>(null)
  const [notices, setNotices] = useState<Notice[]>([])
  const [log, setLog] = useState<LogEntry[]>([])
  const [measures, setMeasures] = useState<{ narrow: Record<string, ParaMeasure>; wide: Record<string, ParaMeasure> }>({ narrow: {}, wide: {} })
  const [narrowW, setNarrowW] = useState(360)
  const [wideW, setWideW] = useState(560)
  const [pasteBox, setPasteBox] = useState('')
  const [expected, setExpected] = useState<string | null>(null)
  const [lastCopy, setLastCopy] = useState('')
  const [showHtml, setShowHtml] = useState(false)

  const editors = useRef<Map<string, HTMLTextAreaElement>>(new Map())
  const jumpKey = useRef(0)
  const noticeTimers = useRef<number[]>([])

  useEffect(() => () => noticeTimers.current.forEach((t) => clearTimeout(t)), [])

  const notify = (text: string, kind: 'ok' | 'warn' = 'ok') => {
    const n: Notice = { id: ++seq, text, kind }
    setNotices((prev) => [...prev.slice(-3), n])
    const t = window.setTimeout(() => {
      setNotices((prev) => prev.filter((x) => x.id !== n.id))
    }, 4600)
    noticeTimers.current.push(t)
  }

  const pushLog = (op: string, note: string, before: string, after: string) => {
    setLog((prev) => [{ id: ++seq, op, note, before, after }, ...prev].slice(0, 14))
  }

  const activePara = doc.paras.find((p) => p.id === activeId) ?? null
  const selPara = sel ? doc.paras.find((p) => p.id === sel.paraId) ?? null : null

  const updatePara = (paraId: string, fn: (p: Para) => Para) => {
    setDoc((d) => ({ ...d, paras: d.paras.map((p) => (p.id === paraId ? fn(p) : p)) }))
  }

  const editorRef = (paraId: string, el: HTMLTextAreaElement | null) => {
    if (el) editors.current.set(paraId, el)
    else editors.current.delete(paraId)
  }

  const onMeasure = (pane: 'narrow' | 'wide') => (m: ParaMeasure) => {
    setMeasures((prev) => {
      const old = prev[pane][m.paraId]
      if (
        old &&
        old.totalLines === m.totalLines &&
        old.caret?.line === m.caret?.line &&
        old.pieces.length === m.pieces.length &&
        old.pieces.every((p, i) => {
          const q = m.pieces[i]
          return p.start === q.start && p.end === q.end && p.screenRank === q.screenRank && p.rects.length === q.rects.length
        })
      ) {
        return prev
      }
      return { ...prev, [pane]: { ...prev[pane], [m.paraId]: m } }
    })
  }

  /* ------------------------ text edits ------------------------ */

  const onChangeText = (paraId: string, value: string) => {
    updatePara(paraId, (p) => replaceText(p, value))
  }

  const onDirection = (paraId: string, direction: ParaDirection) => {
    const p = doc.paras.find((x) => x.id === paraId)
    if (!p) return
    const before = resolveDirection(p).dir
    updatePara(paraId, (cur) => ({ ...cur, direction }))
    const after = resolveDirection({ ...p, direction }).dir
    pushLog('方向切换', `段 ${doc.paras.indexOf(p) + 1}：${direction}`, `${before}`, `${after}`)
    notify(`${before === after ? '显示方向不变' : `显示方向 ${before} → ${after}`}；两侧预览同步`)
  }

  const onMarkSelection = (paraId: string, from: number, to: number) => {
    const p = doc.paras.find((x) => x.id === paraId)
    if (!p) return
    if (from === to) {
      notify('先在编辑区选中编号一类的文字，再点“标记选中为固定块”', 'warn')
      return
    }
    const lo = Math.min(from, to)
    const hi = Math.max(from, to)
    const text = p.text.slice(lo, hi)
    if (!text.trim()) {
      notify('不能把空白标成固定块', 'warn')
      return
    }
    const clash = p.marks.find((m) => lo < m.end && hi > m.start)
    if (clash) {
      notify(
        `选区 ${lo}–${hi} 与已有的固定块 ${JSON.stringify(clash.asserted)}（${clash.start}–${clash.end}）重叠；` +
          '已拒绝创建。先去掉或修正那个固定块再来。',
        'warn',
      )
      return
    }
    updatePara(paraId, (cur) => ({
      ...cur,
      marks: [...cur.marks, { id: 'm_' + Math.random().toString(36).slice(2, 8), start: lo, end: hi, asserted: text }],
    }))
    pushLog('标记固定块', `${lo}–${hi}`, text, 'LTR 隔离')
    notify(`已把 ${JSON.stringify(text)} 标记为始终从左读的固定块`)
  }

  const onReaffirm = (paraId: string, markId: string) => {
    updatePara(paraId, (p) => reaffirmMark(p, markId))
    notify('已采用当前范围：这个固定块以现在圈住的字为准')
  }

  const onRepin = (paraId: string, markId: string, from: number, to: number) => {
    const p = doc.paras.find((x) => x.id === paraId)
    if (!p) return
    if (to <= from) {
      updatePara(paraId, (cur) => removeMark(cur, markId))
      notify('修正范围为空，这个固定块已删除', 'warn')
      return
    }
    updatePara(paraId, (cur) => repinMark(cur, markId, from, to))
    notify(`固定块已重新钉到 ${from}–${to}：${JSON.stringify(p.text.slice(from, to))}`)
  }

  const onRemoveMark = (paraId: string, markId: string) => {
    updatePara(paraId, (p) => removeMark(p, markId))
    notify('已去掉这个固定块，文字回到普通段落内容', 'warn')
  }

  /* ------------------------ structural ------------------------ */

  const onSplitAt = (paraId: string, at: number) => {
    const p = doc.paras.find((x) => x.id === paraId)
    if (!p) return
    const crossing = p.marks.filter((m) => m.start < at && m.end > at)
    const idx = doc.paras.indexOf(p)
    setDoc((d) => {
      const list = d.paras.slice()
      const target = list.findIndex((x) => x.id === paraId)
      const [left, right] = splitPara(list[target], at)
      list.splice(target, 1, left, right)
      return { ...d, paras: list }
    })
    setSel(null)
    if (crossing.length) {
      notify(
        `拆在 ${at}：固定块 ${crossing.map((m) => JSON.stringify(m.asserted)).join('、')} 正好跨在切口上，两半各留标记并标为“拆分截断”，可在标记卡片里原地修正。`,
        'warn',
      )
    } else {
      notify(`已拆成段 ${idx + 1} / ${idx + 2} 两段；${p.marks.length} 个标记随文字留在各自一侧`)
    }
    pushLog('拆段', `段 ${idx + 1} @ ${at}`, JSON.stringify(p.text), '→ 两段')
  }

  const onMergeDown = (paraId: string) => {
    const i = doc.paras.findIndex((p) => p.id === paraId)
    if (i < 0 || i >= doc.paras.length - 1) {
      notify('没有下一段可并入', 'warn')
      return
    }
    const merged = mergeParas(doc.paras[i], doc.paras[i + 1])
    setDoc((d) => {
      const list = d.paras.slice()
      const at = list.findIndex((p) => p.id === paraId)
      list.splice(at, 2, mergeParas(list[at], list[at + 1]))
      return { ...d, paras: list }
    })
    setActiveId(merged.id)
    setSel(null)
    notify(`段 ${i + 1} + 段 ${i + 2} 已合并（中间留一个换行）；${merged.marks.length} 个固定块按新位置整体平移，仍指向原来的字`)
    pushLog('合段', `段 ${i + 1} + ${i + 2}`, JSON.stringify(doc.paras[i].text), JSON.stringify(merged.text))
  }

  const onDeletePara = (paraId: string) => {
    const i = doc.paras.findIndex((p) => p.id === paraId)
    if (i < 0) return
    setDoc((d) => {
      let list = d.paras.filter((x) => x.id !== paraId)
      if (list.length === 0) list = [makePara('', 'auto', [], '新段')]
      return { ...d, paras: list }
    })
    if (activeId === paraId) setActiveId(null)
    if (sel?.paraId === paraId) setSel(null)
    notify(`已删除段 ${i + 1}，其中 ${doc.paras[i].marks.length} 个固定块一并移除`, 'warn')
  }

  const addPara = (afterId?: string) => {
    const p = makePara('', 'auto', [], '新段')
    setDoc((d) => {
      if (!afterId) return { ...d, paras: [...d.paras, p] }
      const i = d.paras.findIndex((x) => x.id === afterId)
      const list = d.paras.slice()
      list.splice(i + 1, 0, p)
      return { ...d, paras: list }
    })
    setActiveId(p.id)
    setSel(null)
    requestAnimationFrame(() => editors.current.get(p.id)?.focus())
  }

  const loadPreset = (key: string) => {
    const preset = PRESETS.find((x) => x.key === key)
    if (!preset) return
    setPresetKey(key)
    setDoc(preset.build())
    setSel(null)
    setActiveId(null)
    setMeasures({ narrow: {}, wide: {} })
    setLog([])
    setPasteBox('')
    setExpected(null)
    setShowHtml(false)
    notify(`已载入「${preset.label}」`)
  }

  /* ------------------------ selection ------------------------ */

  const pickPreview = (paraId: string, anchor: number, focus: number, focusInput: boolean) => {
    setSel({ paraId, anchor, focus })
    setActiveId(paraId)
    if (focusInput) {
      jumpKey.current += 1
      setJump({
        paraId,
        from: Math.min(anchor, focus),
        to: Math.max(anchor, focus),
        key: jumpKey.current,
      })
    }
  }

  const pickChunk = (paraId: string, start: number, end: number) => {
    setSel({ paraId, anchor: start, focus: end })
    setActiveId(paraId)
    jumpKey.current += 1
    setJump({ paraId, from: start, to: end, key: jumpKey.current })
    const p = doc.paras.find((x) => x.id === paraId)
    if (p) {
      notify(`点选片段 ${JSON.stringify(p.text.slice(start, end))} @ ${start}–${end}，已回到编辑区对应文字`)
    }
  }

  /* ------------------------ copy ------------------------ */

  const copyText = async (text: string, label: string) => {
    const trimmed = text
    try {
      await navigator.clipboard.writeText(trimmed)
      setLastCopy(trimmed)
      notify(`已复制${label}（${trimmed.length} 字符）`)
      return true
    } catch {
      setLastCopy(trimmed)
      notify(`浏览器拒绝写剪贴板：已在下方“手动复制”框里给出同样的 ${trimmed.length} 字符`, 'warn')
      return false
    }
  }

  const copyAll = () => {
    const t = plainText(doc.paras)
    setExpected(t)
    void copyText(t, '普通文本全文')
  }

  const copySelection = () => {
    if (!selPara || !sel) {
      notify('先在预览里拖选或点选一段', 'warn')
      return
    }
    const a = Math.min(sel.anchor, sel.focus)
    const b = Math.max(sel.anchor, sel.focus)
    if (a === b) {
      notify('当前只有插入点，没有可复制的选区', 'warn')
      return
    }
    const t = selPara.text.slice(a, b)
    setExpected(t)
    void copyText(t, `选区（${a}–${b}）`)
  }

  const copyHtml = () => {
    const html = htmlForDoc(doc.paras)
    setShowHtml(true)
    void copyText(html, '带阅读方向的 HTML')
  }

  /* ------------------------ derived ------------------------ */

  const selPieces = useMemo(() => {
    if (!selPara || !sel) return []
    const a = Math.min(sel.anchor, sel.focus)
    const b = Math.max(sel.anchor, sel.focus)
    if (a === b) return []
    return selectionPieces(selPara, a, b)
  }, [selPara, sel])

  const pasteOk = expected != null && pasteBox !== '' ? pasteBox === expected : null

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">⇄</span>
          <div>
            <div className="brand-title">双向留言输入试验台</div>
            <div className="brand-sub">英文与阿拉伯语混排 · 编号 / 括号 / 空段 · 只看排版，不做翻译</div>
          </div>
        </div>
        <div className="presets">
          {PRESETS.map((p) => (
            <button
              key={p.key}
              className={`preset ${presetKey === p.key ? 'on' : ''}`}
              onClick={() => loadPreset(p.key)}
              title={p.hint}
            >
              {p.label}
            </button>
          ))}
          <button className="preset" onClick={() => loadPreset(presetKey)} title="重新载入当前示例，丢掉所有改动">
            重置示例
          </button>
        </div>
      </header>

      <section className="hintbar">
        <span>① 留言按段输入，每段可选方向</span>
        <span>② 两栏不同栏宽，改方向两边同步</span>
        <span>③ 预览里点片段 → 回到输入里的起止</span>
        <span>④ 拆段 / 合段保留编号标记</span>
        <span>⑤ 复制普通文本 + 带方向 HTML</span>
        <span>⑥ 手机断行 / 开头翻转的验收示例</span>
      </section>

      <main className="columns">
        <section className="editor-col">
          <div className="col-head">
            <h2>录入</h2>
            <span className="col-sub">{doc.paras.length} 段 · 光标与选区按录入次序（逻辑位置）</span>
            <button className="mini on" onClick={() => addPara()}>
              + 加一段
            </button>
          </div>

          {doc.paras.map((p, i) => (
            <ParaEditor
              key={p.id}
              para={p}
              index={i}
              active={activeId === p.id}
              jump={jump && jump.paraId === p.id ? jump : null}
              editorRef={editorRef}
              onChangeText={onChangeText}
              onDirection={onDirection}
              onMarkSelection={onMarkSelection}
              onRemoveMark={onRemoveMark}
              onReaffirmMark={onReaffirm}
              onRepinMark={onRepin}
              onSplitAt={onSplitAt}
              onMergeDown={onMergeDown}
              onDeletePara={onDeletePara}
              onFocusPara={setActiveId}
              onSelectionChange={(paraId, from, to) => {
                setActiveId(paraId)
                setSel({ paraId, anchor: from, focus: to })
              }}
              onNotice={notify}
            />
          ))}

          <div className="editor-foot">
            <button className="preset" onClick={() => addPara(doc.paras[doc.paras.length - 1]?.id)}>
              在末尾加段
            </button>
          </div>
        </section>

        <section className="preview-col">
          <div className="col-head">
            <h2>预览</h2>
            <span className="col-sub">点一个片段回到输入；拖选跨方向文字会按屏幕分块高亮</span>
          </div>
          <div className="width-controls">
            <label>
              窄栏 <b>{narrowW}px</b>
              <input type="range" min={220} max={420} value={narrowW} onChange={(e) => setNarrowW(Number(e.target.value))} />
            </label>
            <label>
              宽栏 <b>{wideW}px</b>
              <input type="range" min={380} max={760} value={wideW} onChange={(e) => setWideW(Number(e.target.value))} />
            </label>
          </div>
          <div className="panes">
            <PreviewPane
              paneId="narrow"
              width={narrowW}
              paras={doc.paras}
              sel={sel}
              activeId={activeId}
              onSelect={pickPreview}
              onPickChunk={pickChunk}
              onMeasure={onMeasure('narrow')}
            />
            <PreviewPane
              paneId="wide"
              width={wideW}
              paras={doc.paras}
              sel={sel}
              activeId={activeId}
              onSelect={pickPreview}
              onPickChunk={pickChunk}
              onMeasure={onMeasure('wide')}
            />
          </div>

          <div className="inspect">
            <div className="inspect-head">选区在屏幕上的分块</div>
            {!selPara || !sel ? (
              <div className="inspect-empty">还没有选区：在任一预览里拖选一段文字，这里会列出屏幕上分开的几块。</div>
            ) : Math.min(sel.anchor, sel.focus) === Math.max(sel.anchor, sel.focus) ? (
              <div className="inspect-empty">
                当前是插入点 {sel.anchor}（段 {doc.paras.indexOf(selPara) + 1}）。拖选后这里会列出分块。
              </div>
            ) : (
              <SelectionInspector
                para={selPara}
                from={Math.min(sel.anchor, sel.focus)}
                to={Math.max(sel.anchor, sel.focus)}
                narrow={measures.narrow[selPara.id]}
                wide={measures.wide[selPara.id]}
                pieces={selPieces}
              />
            )}
          </div>

          <CaretPanel
            active={activePara}
            index={activePara ? doc.paras.indexOf(activePara) + 1 : null}
            narrow={activePara ? measures.narrow[activePara.id] : undefined}
            wide={activePara ? measures.wide[activePara.id] : undefined}
            sel={sel && selPara && activePara && selPara.id === activePara.id ? sel : null}
          />
        </section>
      </main>

      <section className="output-col">
        <div className="out-card">
          <div className="out-head">
            <h3>复制普通文本</h3>
            <span className="out-sub">只有字母、数字、括号、换行；不带标记与方向</span>
          </div>
          <div className="out-actions">
            <button className="mini on" onClick={copyAll}>复制全文</button>
            <button className="mini" onClick={copySelection}>复制当前选区</button>
          </div>
          <textarea className="out-text" readOnly value={plainText(doc.paras)} spellCheck={false} />
          <div className="out-note">
            空段会保留成一个换行；选区复制按录入次序取字，不多带前后字符。
          </div>
        </div>

        <div className="out-card">
          <div className="out-head">
            <h3>粘贴核对</h3>
            <span className="out-sub">把刚复制的文本贴进下面这个简单输入框</span>
          </div>
          <textarea
            className="paste-box"
            value={pasteBox}
            onChange={(e) => setPasteBox(e.target.value)}
            placeholder="在这里 Ctrl/Cmd+V 粘贴…"
            spellCheck={false}
            dir="auto"
          />
          {expected != null && (
            <div className={`paste-check ${pasteOk ? 'ok' : pasteOk === false ? 'bad' : 'idle'}`}>
              {pasteOk === true && <>顺序一致：粘贴内容与复制内容逐字符相同（{expected.length} 字符）</>}
              {pasteOk === false && (
                <>
                  与复制内容不一致：粘贴 {pasteBox.length} 字符 / 应为 {expected.length} 字符。
                  <div className="paste-diff">
                    <span>期望：{JSON.stringify(expected.slice(0, 120))}</span>
                    <span>实际：{JSON.stringify(pasteBox.slice(0, 120))}</span>
                  </div>
                </>
              )}
              {pasteOk === null && <>已把期望内容记下（{expected.length} 字符），粘贴后这里会逐字符比对。</>}
            </div>
          )}
          {lastCopy && (
            <div className="manual-copy">
              <div className="manual-head">手动复制（浏览器不给剪贴板时用这个框）</div>
              <textarea readOnly value={lastCopy} spellCheck={false} dir="auto" />
            </div>
          )}
        </div>

        <div className="out-card">
          <div className="out-head">
            <h3>带阅读方向的网页预览</h3>
            <span className="out-sub">单独一份 HTML：段用 dir 定方向，固定块用 dir=ltr + isolate</span>
          </div>
          <div className="out-actions">
            <button className="mini on" onClick={copyHtml}>复制 HTML</button>
            <button className="mini" onClick={() => setShowHtml((v) => !v)}>
              {showHtml ? '收起源码' : '看源码'}
            </button>
            <button
              className="mini"
              onClick={() => {
                const w = window.open('', '_blank')
                if (!w) {
                  notify('浏览器拦截了新窗口；可先复制 HTML', 'warn')
                  return
                }
                w.document.open()
                w.document.write(htmlForDoc(doc.paras))
                w.document.close()
              }}
            >
              在新窗口打开
            </button>
          </div>
          {showHtml && <textarea className="out-text html" readOnly value={htmlForDoc(doc.paras)} spellCheck={false} />}
        </div>

        <div className="out-card log-card">
          <div className="out-head">
            <h3>操作记录</h3>
            <span className="out-sub">看编辑操作前后的起点 / 起点变化</span>
          </div>
          {log.length === 0 ? (
            <div className="inspect-empty">还没有操作。试试改字、切方向、拆段或合段。</div>
          ) : (
            <ul className="log-list">
              {log.map((l) => (
                <li key={l.id}>
                  <span className="log-op">{l.op}</span>
                  <span className="log-note">{l.note}</span>
                  <span className="log-text">
                    {l.before} → {l.after}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="accept">
        <h3>两条验收留言</h3>
        <div className="accept-grid">
          <AcceptCard
            title="手机宽度断两行"
            desc="窄栏切到手机宽度 360px 左右，最后一段正好折成两行；再窄就变三行、再宽就收成一行。在编辑区把光标从行尾往回移，看光标在第 1/2 行之间跳。"
            action={() => {
              loadPreset('mixed')
              setNarrowW(360)
              notify('已切到手机宽度 360px：最后一段折成两行，其他段的行数也跟着变')
            }}
            label="载入并调窄"
          />
          <AcceptCard
            title="开头从数字改成右向字母"
            desc="载入「数字开头 → 右向字母」，在段 1 开头插入一个阿拉伯字母（或点下面的按钮），看“按内容”方向从 LTR 翻成 RTL，以及光标 / 选区在两栏里的位置变化。"
            action={() => {
              loadPreset('flip')
              notify('已载入翻转示例：在段 1 的 0 号位置插入阿拉伯字母试试')
            }}
            label="载入翻转示例"
          />
        </div>
      </section>

      <div className="notices">
        {notices.map((n) => (
          <div key={n.id} className={`notice ${n.kind}`}>
            {n.text}
          </div>
        ))}
      </div>
    </div>
  )
}

function SelectionInspector({
  para,
  from,
  to,
  narrow,
  wide,
  pieces,
}: {
  para: Para
  from: number
  to: number
  narrow?: ParaMeasure
  wide?: ParaMeasure
  pieces: { start: number; end: number; text: string; dir: 'ltr' | 'rtl'; island: boolean }[]
}) {
  const states = markStates(para)
  const order = pieces
    .map((p, i) => ({ ...p, i }))
    .sort((a, b) => {
      if (a.start !== b.start) return a.start - b.start
      return a.i - b.i
    })
  const copyText = para.text.slice(from, to)
  return (
    <div className="inspect-body">
      <div className="inspect-line">
        <span className="k">录入次序</span>
        <span className="v">
          {from}–{to} · {to - from} 字符 · {JSON.stringify(copyText)}
        </span>
      </div>
      <div className="inspect-line">
        <span className="k">分块</span>
        <span className="v">
          共 {pieces.length} 块；
          {pieces.length > 1
            ? '中间没有选中的字不会被染色（每块只画自己的矩形）'
            : '单块'}
        </span>
      </div>
      {order.map((p) => (
        <div key={p.i} className={`piece-row ${p.island ? 'island' : ''} ${p.dir}`}>
          <span className="piece-no">块 {p.i + 1}</span>
          <span className={`piece-dir ${p.dir}`}>{p.dir === 'rtl' ? 'RTL' : 'LTR'}{p.island ? ' · 固定块' : ''}</span>
          <span className="piece-range">{p.start}–{p.end}</span>
          <span className="piece-text">{JSON.stringify(p.text)}</span>
        </div>
      ))}
      <div className="inspect-line">
        <span className="k">屏幕位置</span>
        <span className="v">
          {narrow
            ? `窄栏：${narrow.pieces
                .slice()
                .sort((a, b) => a.screenRank - b.screenRank)
                .map((p) => `块${p.screenRank}(${p.dir === 'rtl' ? 'R' : 'L'} ${JSON.stringify(p.text.slice(0, 8))})`)
                .join(' → ')}（${narrow.totalLines} 行）`
            : '窄栏测量中…'}
        </span>
      </div>
      <div className="inspect-line">
        <span className="k">屏幕位置</span>
        <span className="v">
          {wide
            ? `宽栏：${wide.pieces
                .slice()
                .sort((a, b) => a.screenRank - b.screenRank)
                .map((p) => `块${p.screenRank}(${p.dir === 'rtl' ? 'R' : 'L'} ${JSON.stringify(p.text.slice(0, 8))})`)
                .join(' → ')}（${wide.totalLines} 行）`
            : '宽栏测量中…'}
        </span>
      </div>
      {states.length > 0 && (
        <div className="inspect-line">
          <span className="k">固定块</span>
          <span className="v">
            {states
              .map((s) => `${JSON.stringify(s.mark.asserted)}·${s.mark.start}–${s.mark.end}·${s.state}`)
              .join('；')}
          </span>
        </div>
      )}
      <div className="inspect-line">
        <span className="k">粘贴应该是</span>
        <span className="v mono">{JSON.stringify(copyText)}</span>
      </div>
    </div>
  )
}

function CaretPanel({
  active,
  index,
  narrow,
  wide,
  sel,
}: {
  active: Para | null
  index: number | null
  narrow?: ParaMeasure
  wide?: ParaMeasure
  sel: { paraId: string; anchor: number; focus: number } | null
}) {
  if (!active) {
    return (
      <div className="caret-panel">
        <div className="caret-head">光标 / 选区变化</div>
        <div className="inspect-empty">点进任一段（或点预览里的片段）后，这里显示两栏各自的光标行号与选区行号。</div>
      </div>
    )
  }
  const dir = resolveDirection(active).dir
  const nr = narrow?.caret
  const wr = wide?.caret
  const a = sel ? Math.min(sel.anchor, sel.focus) : null
  const b = sel ? Math.max(sel.anchor, sel.focus) : null
  return (
    <div className="caret-panel">
      <div className="caret-head">
        光标 / 选区 · 段 {index} <span className={`dir-chip ${dir}`}>{dir === 'rtl' ? 'RTL' : 'LTR'}</span>
      </div>
      <div className="caret-grid">
        <div className="caret-cell">
          <span className="k">窄栏</span>
          {nr ? (
            <span className="v">
              光标在第 {nr.line} / {nr.totalLines} 行 · 水平 {Math.round(nr.left)}px
              {sel && a !== b ? ` · 选区 ${a}–${b}` : sel ? ` · 插入点 ${sel.anchor}` : ''}
            </span>
          ) : (
            <span className="v">无光标</span>
          )}
        </div>
        <div className="caret-cell">
          <span className="k">宽栏</span>
          {wr ? (
            <span className="v">
              光标在第 {wr.line} / {wr.totalLines} 行 · 水平 {Math.round(wr.left)}px
              {sel && a !== b ? ` · 选区 ${a}–${b}` : sel ? ` · 插入点 ${sel.anchor}` : ''}
            </span>
          ) : (
            <span className="v">无光标</span>
          )}
        </div>
        <div className="caret-cell">
          <span className="k">说明</span>
          <span className="v">
            {sel && a != null && b != null && a !== b
              ? `选区 ${a}–${b}（${b - a} 字符）跨 ${narrow?.pieces.length ?? 0} / ${wide?.pieces.length ?? 0} 个屏幕块`
              : sel
                ? `插入点 ${sel.anchor}，两栏行号不同是因为栏宽不同导致折行位置不同`
                : '在编辑区或预览里放一个插入点'}
          </span>
        </div>
      </div>
    </div>
  )
}

function AcceptCard({
  title,
  desc,
  action,
  label,
}: {
  title: string
  desc: string
  action: () => void
  label: string
}) {
  return (
    <div className="accept-card">
      <div className="accept-title">{title}</div>
      <div className="accept-desc">{desc}</div>
      <button className="mini on" onClick={action}>{label}</button>
    </div>
  )
}

