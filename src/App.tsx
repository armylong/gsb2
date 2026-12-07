import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BlockResult, Overlay, Snapshot, TextBlock } from './types'
import { CANVAS_W, CANVAS_H } from './types'
import { BACKGROUNDS } from './backgrounds'
import { rgbToHex } from './contrast'
import { measureBlock, measureBlocks, renderScene } from './render'
import { buildReport, downloadReport } from './report'

const initialBlocks: TextBlock[] = [
  { id: 't1', group: 'title', name: '主标题', text: '墨韵千秋', x: 60, y: 120, fontSize: 56, color: '#1a1a1a' },
  { id: 't2', group: 'title', name: '副标题', text: '当代书法邀请展', x: 64, y: 170, fontSize: 28, color: '#333333' },
  { id: 's1', group: 'small', name: '展期小字', text: '展期 2026.12.20 — 2027.01.15', x: 64, y: 230, fontSize: 16, color: '#444444' },
  { id: 's2', group: 'small', name: '地点小字', text: '城东美术馆 三楼 二号厅 · 免费参观', x: 64, y: 258, fontSize: 16, color: '#444444' },
]

const initialOverlay: Overlay = {
  enabled: false,
  x: 40,
  y: 60,
  w: 360,
  h: 240,
  color: '#f5f0e0',
  alpha: 0.6,
}

function Swatch({ hex, label }: { hex: string; label: string }) {
  return (
    <span className="swatch" title={label}>
      <span className="swatch-box" style={{ background: hex }} />
      <span className="swatch-label">{label}</span>
      <code>{hex}</code>
    </span>
  )
}

function ScoreBars({ results, threshold }: { results: BlockResult[]; threshold: number }) {
  return (
    <div className="score-bars">
      {results.map((r) => (
        <div key={r.blockId} className={`score-row ${r.pass ? '' : 'fail'}`}>
          <span className="score-name">{r.name}</span>
          <div className="score-track">
            <div
              className={`score-fill ${r.pass ? 'ok' : 'bad'}`}
              style={{ width: `${r.worstScore}%` }}
            />
            <div className="score-threshold" style={{ left: `${threshold}%` }} />
          </div>
          <span className="score-num">{r.worstScore}</span>
        </div>
      ))}
    </div>
  )
}

export default function App() {
  const [bgId, setBgId] = useState(BACKGROUNDS[0].id)
  const [overlay, setOverlay] = useState<Overlay>(initialOverlay)
  const [blocks, setBlocks] = useState<TextBlock[]>(initialBlocks)
  const [threshold, setThreshold] = useState(60)
  const [selectedId, setSelectedId] = useState<string>(initialBlocks[0].id)
  const [snapshots, setSnapshots] = useState<Snapshot[]>([])

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const dragRef = useRef<{ id: string; dx: number; dy: number } | null>(null)

  // 量测：找每段文字最难辨认处
  const results = useMemo(
    () => measureBlocks(bgId, overlay, blocks, threshold),
    [bgId, overlay, blocks, threshold],
  )

  // 重绘画布
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    const mctx = document.createElement('canvas').getContext('2d')!
    const sel = blocks.find((b) => b.id === selectedId)
    renderScene(ctx, bgId, overlay, blocks, {
      markers: results.map((r) => ({ x: r.worst.x, y: r.worst.y, pass: r.pass })),
      selectedRect: sel ? measureBlock(mctx, sel) : null,
    })
  }, [bgId, overlay, blocks, results, selectedId])

  const canvasPos = (e: React.PointerEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect()
    return {
      x: ((e.clientX - rect.left) / rect.width) * CANVAS_W,
      y: ((e.clientY - rect.top) / rect.height) * CANVAS_H,
    }
  }

  const onPointerDown = (e: React.PointerEvent) => {
    const p = canvasPos(e)
    const mctx = document.createElement('canvas').getContext('2d')!
    // 从上往下（后画的优先）命中文字框
    for (let i = blocks.length - 1; i >= 0; i--) {
      const r = measureBlock(mctx, blocks[i])
      if (p.x >= r.x - 4 && p.x <= r.x + r.w + 4 && p.y >= r.y - 4 && p.y <= r.y + r.h + 4) {
        const b = blocks[i]
        setSelectedId(b.id)
        dragRef.current = { id: b.id, dx: p.x - b.x, dy: p.y - b.y }
        ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
        return
      }
    }
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current
    if (!d) return
    const p = canvasPos(e)
    setBlocks((bs) =>
      bs.map((b) =>
        b.id === d.id
          ? {
              ...b,
              x: Math.round(Math.max(0, Math.min(CANVAS_W - 10, p.x - d.dx))),
              y: Math.round(Math.max(10, Math.min(CANVAS_H - 4, p.y - d.dy))),
            }
          : b,
      ),
    )
  }

  const onPointerUp = () => {
    dragRef.current = null
  }

  const updateBlock = (id: string, patch: Partial<TextBlock>) =>
    setBlocks((bs) => bs.map((b) => (b.id === id ? { ...b, ...patch } : b)))

  /** 固定当前样张（含渲染图与本次量测结果） */
  const pinSnapshot = useCallback(() => {
    const c = document.createElement('canvas')
    c.width = CANVAS_W
    c.height = CANVAS_H
    renderScene(c.getContext('2d')!, bgId, overlay, blocks, {
      markers: results.map((r) => ({ x: r.worst.x, y: r.worst.y, pass: r.pass })),
    })
    setSnapshots((ss) => [
      ...ss,
      {
        id: `snap-${Date.now()}`,
        time: new Date().toLocaleString('zh-CN'),
        image: c.toDataURL('image/png'),
        threshold,
        results,
      },
    ])
  }, [bgId, overlay, blocks, results, threshold])

  /** 导出一页自查稿 */
  const exportReport = useCallback(() => {
    const c = document.createElement('canvas')
    c.width = CANVAS_W
    c.height = CANVAS_H
    renderScene(c.getContext('2d')!, bgId, overlay, blocks, {
      markers: results.map((r) => ({ x: r.worst.x, y: r.worst.y, pass: r.pass })),
    })
    downloadReport(
      buildReport({
        image: c.toDataURL('image/png'),
        results,
        threshold,
        snapshots,
      }),
    )
  }, [bgId, overlay, blocks, results, threshold, snapshots])

  const selected = blocks.find((b) => b.id === selectedId)
  const selectedResult = results.find((r) => r.blockId === selectedId)
  const failCount = results.filter((r) => !r.pass).length

  return (
    <div className="app">
      <header>
        <h1>展签明暗核对台</h1>
        <span className="subtitle">
          演示用评分方法 · 拖动画布上的文字调整位置 · 十字标记为每段文字最难辨认处
        </span>
      </header>

      <main>
        <section className="left">
          <canvas
            ref={canvasRef}
            width={CANVAS_W}
            height={CANVAS_H}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          />
          <div className="canvas-actions">
            <button onClick={pinSnapshot}>📌 固定当前样张</button>
            <button onClick={exportReport}>🖨 导出自查稿</button>
            <span className={failCount ? 'status bad' : 'status ok'}>
              {failCount ? `${failCount} 段文字低于分数线` : '全部达标'}
            </span>
          </div>

          <h2>同一尺度比较（最差点评分 / 100）</h2>
          <ScoreBars results={results} threshold={threshold} />

          {snapshots.length > 0 && (
            <>
              <h2>固定样张对照（改动前）</h2>
              {snapshots.map((s, i) => (
                <div key={s.id} className="snapshot">
                  <div className="snapshot-head">
                    <strong>样张 {i + 1}</strong> · {s.time} · 当时分数线 {s.threshold}
                    <button
                      className="link"
                      onClick={() => setSnapshots((ss) => ss.filter((x) => x.id !== s.id))}
                    >
                      移除
                    </button>
                  </div>
                  <div className="snapshot-body">
                    <img src={s.image} alt={`样张 ${i + 1}`} width={CANVAS_W / 2} />
                    <ScoreBars results={s.results} threshold={s.threshold} />
                  </div>
                </div>
              ))}
            </>
          )}
        </section>

        <section className="right">
          <h2>底图</h2>
          <div className="bg-picker">
            {BACKGROUNDS.map((b) => (
              <button
                key={b.id}
                className={b.id === bgId ? 'active' : ''}
                onClick={() => setBgId(b.id)}
              >
                {b.name}
              </button>
            ))}
          </div>

          <h2>叠加底色（半透明）</h2>
          <label className="row">
            <input
              type="checkbox"
              checked={overlay.enabled}
              onChange={(e) => setOverlay({ ...overlay, enabled: e.target.checked })}
            />
            启用叠加色块
          </label>
          {overlay.enabled && (
            <div className="overlay-controls">
              <label className="row">
                颜色
                <input
                  type="color"
                  value={overlay.color}
                  onChange={(e) => setOverlay({ ...overlay, color: e.target.value })}
                />
                不透明度 {Math.round(overlay.alpha * 100)}%
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(overlay.alpha * 100)}
                  onChange={(e) => setOverlay({ ...overlay, alpha: Number(e.target.value) / 100 })}
                />
              </label>
              <div className="row nums">
                {(['x', 'y', 'w', 'h'] as const).map((k) => (
                  <label key={k}>
                    {k.toUpperCase()}
                    <input
                      type="number"
                      value={Math.round(overlay[k])}
                      onChange={(e) => setOverlay({ ...overlay, [k]: Number(e.target.value) })}
                    />
                  </label>
                ))}
              </div>
            </div>
          )}

          <h2>最低分数线</h2>
          <label className="row">
            <input
              type="number"
              min={0}
              max={100}
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value))}
            />
            分（0~100，低于此值的文字标红）
          </label>

          <h2>文字组</h2>
          <div className="block-list">
            {blocks.map((b) => {
              const r = results.find((x) => x.blockId === b.id)!
              return (
                <div
                  key={b.id}
                  className={`block-item ${b.id === selectedId ? 'active' : ''} ${r.pass ? '' : 'fail'}`}
                  onClick={() => setSelectedId(b.id)}
                >
                  <div className="row">
                    <strong>{b.name}</strong>
                    <span className="tag">{b.group === 'title' ? '标题' : '小字'}</span>
                    <span className={`pill ${r.pass ? 'ok' : 'bad'}`}>{r.worstScore} 分</span>
                  </div>
                  <input
                    className="text-input"
                    value={b.text}
                    onChange={(e) => updateBlock(b.id, { text: e.target.value })}
                  />
                  <div className="row">
                    <input
                      type="color"
                      value={b.color}
                      onChange={(e) => updateBlock(b.id, { color: e.target.value })}
                    />
                    <input
                      type="range"
                      min={10}
                      max={80}
                      value={b.fontSize}
                      onChange={(e) => updateBlock(b.id, { fontSize: Number(e.target.value) })}
                    />
                    <span>{b.fontSize}px</span>
                  </div>
                </div>
              )
            })}
          </div>

          {selected && selectedResult && (
            <>
              <h2>读数 · {selected.name}最难辨认处</h2>
              <div className="readings">
                <Swatch hex={rgbToHex(selectedResult.readings.bg)} label="底图" />
                <Swatch hex={rgbToHex(selectedResult.readings.effective)} label="叠加后" />
                <Swatch hex={rgbToHex(selectedResult.readings.text)} label="文字" />
              </div>
              <p className="meta">
                坐标 ({Math.round(selectedResult.worst.x)}, {Math.round(selectedResult.worst.y)})
                · 平均分 {selectedResult.avgScore}
              </p>
            </>
          )}
        </section>
      </main>
    </div>
  )
}
