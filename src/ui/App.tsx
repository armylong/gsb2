import { useRef, useState } from 'react'
import { useLabStore } from '../state/useLabStore'
import { builtinSamples } from '../state/samples'
import { exportDoc, importDocText } from '../state/storage'
import { GridCanvas } from './canvas/GridCanvas'
import { OperationPanel } from './panels/OperationPanel'
import { VertexPanel } from './panels/VertexPanel'
import { TracePanel } from './panels/TracePanel'
import { ComparePanel } from './panels/ComparePanel'
import { Worksheet } from './Worksheet'
import type { DisplayMode } from '../state/types'
import { stepColor } from './canvas/coords'

type Tab = 'ops' | 'vertices' | 'trace' | 'compare'

const initialTab = (): Tab => {
  const t = new URLSearchParams(window.location.search).get('tab')
  return t === 'vertices' || t === 'trace' || t === 'compare' ? t : 'ops'
}

const ModeSeg = ({ mode, setMode }: { mode: DisplayMode; setMode: (m: DisplayMode) => void }) => (
  <div className="seg" title="只改变显示，不改变内部精确坐标">
    <button className={mode === 'exact' ? 'active' : ''} onClick={() => setMode('exact')}>精确值</button>
    <button className={mode === 'decimal' ? 'active' : ''} onClick={() => setMode('decimal')}>小数</button>
    <button className={mode === 'integer' ? 'active' : ''} onClick={() => setMode('integer')}>整数读数</button>
  </div>
)

export const App = () => {
  const store = useLabStore()
  const [tab, setTab] = useState<Tab>(initialTab)
  const [page, setPage] = useState<'lab' | 'worksheet'>(
    () => (new URLSearchParams(window.location.search).get('page') === 'worksheet' ? 'worksheet' : 'lab'),
  )
  const [showFrames, setShowFrames] = useState(true)
  const [showAllSteps, setShowAllSteps] = useState(true)
  const [showMirrorLines, setShowMirrorLines] = useState(true)
  const fileRef = useRef<HTMLInputElement>(null)

  if (page === 'worksheet') {
    return (
      <div className="app">
        <Worksheet store={store} onBack={() => setPage('lab')} />
      </div>
    )
  }

  const onImportFile = async (file: File): Promise<void> => {
    try {
      const text = await file.text()
      const doc = importDocText(text)
      store.replaceDoc(doc)
      setTab('ops')
    } catch (e) {
      alert(`导入失败：${(e as Error).message}`)
    }
  }

  const stepLabels = ['初始图', ...store.doc.operations.map((o, i) => `${i + 1}. ${o.label}${o.enabled ? '' : '（关）'}`)]
  const approx = store.evalResult.steps[store.stepIndex]?.approximate

  return (
    <div className="app">
      <header className="topbar">
        <h1>平面变换实验室</h1>
        <input
          className="title-input"
          value={store.doc.title}
          onChange={(e) => store.setTitle(e.target.value)}
          aria-label="过程标题"
        />
        <span className="spacer" />
        <select
          style={{ width: 210 }}
          value=""
          onChange={(e) => {
            const key = e.target.value
            const entry = builtinSamples.find((s) => s.key === key)
            if (entry) {
              store.replaceDoc(entry.build())
              setTab('ops')
            }
          }}
          title="打开内置的、可反复重新打开的过程样例"
        >
          <option value="">打开内置样例…</option>
          {builtinSamples.map((s) => <option key={s.key} value={s.key}>{s.build().title}</option>)}
        </select>
        <button onClick={() => exportDoc(store.doc)} title="导出为 .ptl.json，可随时重新打开">导出过程</button>
        <button onClick={() => fileRef.current?.click()}>导入过程</button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void onImportFile(f)
            e.target.value = ''
          }}
        />
        <button onClick={() => setPage('worksheet')}>练习单 / 打印</button>
        <button className="danger" onClick={() => {
          if (window.confirm('清空当前过程并恢复默认练习？快照会保留。')) store.resetAll()
        }}>重置</button>
      </header>

      <div className="main">
        <section className="canvas-wrap">
          <div className="canvas-toolbar">
            <ModeSeg mode={store.mode} setMode={store.setMode} />
            <label className="chip">
              <input
                type="checkbox"
                checked={showAllSteps}
                onChange={(e) => setShowAllSteps(e.target.checked)}
              />
              叠加显示每一步
            </label>
            <label className="chip">
              <input type="checkbox" checked={showFrames} onChange={(e) => setShowFrames(e.target.checked)} />
              随图坐标轴
            </label>
            <label className="chip">
              <input type="checkbox" checked={showMirrorLines} onChange={(e) => setShowMirrorLines(e.target.checked)} />
              翻转参照线
            </label>
            <button
              onClick={() => store.setView({ scale: 40, centerX: 0, centerY: 0 })}
              title="回到原点、默认缩放"
            >
              视图归位
            </button>
            {approx && (
              <span className="badge approx" title="存在非 15° 倍数角，这部分使用浮点近似；15° 倍数角仍是精确运算">
                含近似角
              </span>
            )}
          </div>

          <GridCanvas
            doc={store.doc}
            evalResult={store.evalResult}
            view={store.view}
            setView={store.setView}
            stepIndex={store.stepIndex}
            mode={store.mode}
            onAddVertex={store.addVertexAt}
            onMoveVertex={store.moveVertexExact}
            flashOpIds={store.flash?.opIds ?? null}
            flashNonce={store.flash?.nonce ?? 0}
            showFrames={showFrames}
            showAllSteps={showAllSteps}
            showMirrorLines={showMirrorLines}
          />

          {store.flash && (
            <div className="flash-toast" key={store.flash.nonce}>
              {store.flash.reason}
            </div>
          )}

          <div className="step-bar">
            <button
              disabled={store.stepIndex === 0}
              onClick={() => store.setStepIndex(store.stepIndex - 1)}
            >
              上一步
            </button>
            <input
              type="range"
              min={0}
              max={store.maxStep}
              step={1}
              value={store.stepIndex}
              onChange={(e) => store.setStepIndex(Number(e.target.value))}
              aria-label="步骤"
            />
            <button
              disabled={store.stepIndex === store.maxStep}
              onClick={() => store.setStepIndex(store.stepIndex + 1)}
            >
              下一步
            </button>
            <span className="chip">
              <span className="dot" style={{ background: stepColor(store.stepIndex) }} />
              {stepLabels[store.stepIndex]}
            </span>
          </div>
        </section>

        <aside className="sidebar">
          <div className="tabs">
            <button className={tab === 'ops' ? 'active' : ''} onClick={() => setTab('ops')}>操作序列</button>
            <button className={tab === 'vertices' ? 'active' : ''} onClick={() => setTab('vertices')}>顶点</button>
            <button className={tab === 'trace' ? 'active' : ''} onClick={() => setTab('trace')}>追踪</button>
            <button className={tab === 'compare' ? 'active' : ''} onClick={() => setTab('compare')}>对照</button>
          </div>
          <div className="tab-body">
            {tab === 'ops' && <OperationPanel store={store} />}
            {tab === 'vertices' && <VertexPanel store={store} />}
            {tab === 'trace' && <TracePanel store={store} />}
            {tab === 'compare' && <ComparePanel store={store} />}
          </div>
        </aside>
      </div>
    </div>
  )
}
