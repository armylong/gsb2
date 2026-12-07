import React, { useEffect, useMemo, useState } from 'react'
import {
  Path,
  Transect,
  buildContours,
  cellKey,
  contourLevels,
  sampleBilinear,
  transectCrossings,
  GridData,
  LevelContours,
} from './contour'
import { CELL_METERS, SAMPLES } from './samples'
import MapView, { Mode, Transform, fitTransform } from './MapView'
import ProfileView from './ProfileView'
import SaddlePanel from './SaddlePanel'
import { buildSvg, downloadSvg } from './exportSvg'

const PROFILE_N = 240

export default function App() {
  const [sampleKey, setSampleKey] = useState<string>('saddle')
  const [grid, setGrid] = useState<GridData>(() => SAMPLES[0].make())
  const [interval, setInterval_] = useState(100)
  const [selectedLevel, setSelectedLevel] = useState<number | null>(null)
  const [mode, setMode] = useState<Mode>('edit')
  const [transform, setTransform] = useState<Transform>(() => fitTransform(grid))
  const [selectedNode, setSelectedNode] = useState<{ r: number; c: number } | null>(null)
  const [nodeDraft, setNodeDraft] = useState('')
  const [flips, setFlips] = useState<Set<string>>(new Set())
  const [inspect, setInspect] = useState<{ i: number; j: number } | null>(null)
  const [transect, setTransect] = useState<Transect | null>(null)
  const [snapshot, setSnapshot] = useState<{ level: number; paths: Path[] } | null>(null)
  const [hoverCrossing, setHoverCrossing] = useState<number | null>(null)
  const [hoverT, setHoverT] = useState<number | null>(null)

  const levels = useMemo(() => contourLevels(grid, interval), [grid, interval])

  // 标高列表变化时,保持/修正选中标高
  useEffect(() => {
    if (levels.length === 0) {
      setSelectedLevel(null)
      return
    }
    setSelectedLevel((cur) => {
      if (cur != null && levels.includes(cur)) return cur
      if (cur != null) {
        return levels.reduce((a, b) =>
          Math.abs(b - cur) < Math.abs(a - cur) ? b : a,
        )
      }
      return levels[Math.floor(levels.length / 2)]
    })
  }, [levels])

  const contours = useMemo(() => {
    const m = new Map<number, LevelContours>()
    for (const lv of levels) m.set(lv, buildContours(grid, lv, flips))
    return m
  }, [grid, levels, flips])

  const allSegments = useMemo(
    () => [...contours.values()].flatMap((c) => c.segments),
    [contours],
  )

  const crossings = useMemo(
    () => (transect ? transectCrossings(allSegments, transect) : []),
    [allSegments, transect],
  )

  const profileSamples = useMemo(() => {
    if (!transect) return []
    const out: (number | null)[] = []
    for (let k = 0; k <= PROFILE_N; k++) {
      const t = k / PROFILE_N
      const x = transect.p0.x + t * (transect.p1.x - transect.p0.x)
      const y = transect.p0.y + t * (transect.p1.y - transect.p0.y)
      out.push(sampleBilinear(grid, x, y))
    }
    return out
  }, [transect, grid])

  const transectLenM = transect
    ? Math.hypot(transect.p1.x - transect.p0.x, transect.p1.y - transect.p0.y) *
      CELL_METERS
    : 0

  const selContours = selectedLevel != null ? contours.get(selectedLevel) : undefined
  const loopCount = selContours?.paths.filter((p) => p.closed).length ?? 0
  const openCount = (selContours?.paths.length ?? 0) - loopCount
  const snapshotLoops = snapshot?.paths.filter((p) => p.closed).length ?? 0

  const loadSample = (key: string) => {
    const s = SAMPLES.find((s) => s.key === key)!
    const g = s.make()
    setSampleKey(key)
    setGrid(g)
    setFlips(new Set())
    setSnapshot(null)
    setTransect(null)
    setSelectedNode(null)
    setInspect(null)
    setTransform(fitTransform(g))
  }

  const commitNode = (r: number, c: number, raw: string) => {
    const v = raw.trim() === '' ? null : Number(raw)
    if (raw.trim() !== '' && !Number.isFinite(v)) return
    setGrid((g) => {
      const z = g.z.map((row) => row.slice())
      z[r][c] = v
      return { ...g, z }
    })
  }

  const inspectSaddle =
    inspect && selContours
      ? selContours.saddles.find((s) => s.i === inspect.i && s.j === inspect.j) ??
        null
      : null

  const flipCell = (i: number, j: number) =>
    setFlips((f) => {
      const nf = new Set(f)
      const k = cellKey(i, j)
      if (nf.has(k)) nf.delete(k)
      else nf.add(k)
      return nf
    })

  const resetCell = (i: number, j: number) =>
    setFlips((f) => {
      const nf = new Set(f)
      nf.delete(cellKey(i, j))
      return nf
    })

  const exportSvg = () => {
    const svg = buildSvg({
      grid,
      contours,
      levels,
      selectedLevel,
      transect,
      crossings,
      interval,
      cellMeters: CELL_METERS,
    })
    downloadSvg(svg, `等高线_${sampleKey}_间距${interval}m.svg`)
  }

  const btn = (active: boolean): React.CSSProperties => ({
    padding: '4px 10px',
    marginRight: 6,
    border: '1px solid #999',
    borderRadius: 5,
    background: active ? '#3465a4' : 'white',
    color: active ? 'white' : '#222',
    cursor: 'pointer',
  })

  return (
    <div style={{ maxWidth: 1240, margin: '0 auto', padding: 12, fontFamily: 'sans-serif' }}>
      <h2 style={{ margin: '4px 0' }}>等高线遇上马鞍形山口:为什么会有两种接法?</h2>
      <div style={{ color: '#555', fontSize: 13, marginBottom: 8 }}>
        移动方格法逐格追踪等高线。普通格子只有一对边有交点,连法唯一;山口所在格四角高低交错,
        四条边都有交点,两种连法都说得通 —— 页面默认用「四角均值」判中心高低来决定接法(橙色菱形格,可点开检查、手动切换)。
        格点高程恰好等于标高时按 ≥ 规则算作高侧。
      </div>

      {/* 工具栏 */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8, fontSize: 13 }}>
        <span>
          样例:
          {SAMPLES.map((s) => (
            <button key={s.key} style={btn(sampleKey === s.key)} onClick={() => loadSample(s.key)}>
              {s.label}
            </button>
          ))}
        </span>
        <label>
          等高间距(m):
          <input
            type="number"
            value={interval}
            min={1}
            style={{ width: 64, marginLeft: 4 }}
            onChange={(e) => {
              const v = Number(e.target.value)
              if (Number.isFinite(v) && v > 0) setInterval_(v)
            }}
          />
        </label>
        <label>
          选中标高:
          <select
            value={selectedLevel ?? ''}
            onChange={(e) => setSelectedLevel(Number(e.target.value))}
            style={{ marginLeft: 4 }}
          >
            {levels.map((lv) => (
              <option key={lv} value={lv}>
                {lv} m
              </option>
            ))}
          </select>
        </label>
        <span>
          操作:
          <button style={btn(mode === 'edit')} onClick={() => setMode('edit')}>改格点</button>
          <button style={btn(mode === 'transect')} onClick={() => setMode('transect')}>拖测线</button>
          <button style={btn(mode === 'pan')} onClick={() => setMode('pan')}>平移</button>
        </span>
        <button style={btn(false)} onClick={() => setTransform(fitTransform(grid))}>复位视图</button>
        <button
          style={btn(false)}
          onClick={() =>
            selectedLevel != null &&
            setSnapshot({ level: selectedLevel, paths: selContours?.paths ?? [] })
          }
        >
          记录当前 {selectedLevel ?? '—'} m 线作对比
        </button>
        {snapshot && (
          <button style={btn(false)} onClick={() => setSnapshot(null)}>清除对比</button>
        )}
        <button style={btn(false)} onClick={exportSvg}>下载 SVG</button>
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        {/* 左:平面图 */}
        <div style={{ flex: 1, minWidth: 0 }}>
          <MapView
            grid={grid}
            contours={contours}
            levels={levels}
            selectedLevel={selectedLevel}
            mode={mode}
            transform={transform}
            setTransform={setTransform}
            selectedNode={selectedNode}
            onSelectNode={(n) => {
              setSelectedNode(n)
              if (n) setNodeDraft(grid.z[n.r][n.c]?.toString() ?? '')
            }}
            transect={transect}
            onTransect={setTransect}
            crossings={crossings}
            hoverCrossing={hoverCrossing}
            setHoverCrossing={setHoverCrossing}
            snapshot={snapshot}
            onInspectSaddle={(i, j) => setInspect({ i, j })}
            hoverT={hoverT}
            cellMeters={CELL_METERS}
          />
          <div style={{ fontSize: 13, marginTop: 4, color: '#333' }}>
            选中标高 <b style={{ color: '#d62728' }}>{selectedLevel ?? '—'} m</b>:
            闭环 <b>{loopCount}</b> 条,开线 <b>{openCount}</b> 条
            {snapshot && (
              <span style={{ marginLeft: 12, color: '#666' }}>
                对比(灰色虚线 = 修改前 {snapshot.level} m,闭环 {snapshotLoops} 条)
                {snapshot.level === selectedLevel &&
                  (loopCount !== snapshotLoops
                    ? ` → 闭环数 ${snapshotLoops} → ${loopCount},有闭环${loopCount > snapshotLoops ? '合上' : '断开'}了`
                    : ' → 闭环数不变,看线的形状变化')}
              </span>
            )}
          </div>

          {/* 剖面 */}
          {transect && profileSamples.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <b style={{ fontSize: 13 }}>测线剖面</b>
              <ProfileView
                samples={profileSamples}
                lengthM={transectLenM}
                levels={levels}
                selectedLevel={selectedLevel}
                crossings={crossings}
                hoverCrossing={hoverCrossing}
                setHoverCrossing={setHoverCrossing}
                onHoverT={setHoverT}
              />
            </div>
          )}
        </div>

        {/* 右:侧栏 */}
        <div style={{ width: 360, flexShrink: 0, fontSize: 13 }}>
          {inspectSaddle && (
            <SaddlePanel
              saddle={inspectSaddle}
              onFlip={flipCell}
              onReset={resetCell}
              onClose={() => setInspect(null)}
            />
          )}

          <div style={{ border: '1px solid #ccc', borderRadius: 8, padding: 10, marginTop: inspectSaddle ? 10 : 0 }}>
            <b>格点编辑</b>
            {selectedNode ? (
              <div style={{ marginTop: 6 }}>
                <div>
                  选中格点:{selectedNode.r + 1} 行 {selectedNode.c + 1} 列
                </div>
                <div style={{ marginTop: 4 }}>
                  高程(m):
                  <input
                    type="number"
                    value={nodeDraft}
                    style={{ width: 90, marginLeft: 4 }}
                    onChange={(e) => {
                      setNodeDraft(e.target.value)
                      commitNode(selectedNode.r, selectedNode.c, e.target.value)
                    }}
                  />
                  <button
                    style={{ marginLeft: 6 }}
                    onClick={() => {
                      commitNode(selectedNode.r, selectedNode.c, '')
                      setNodeDraft('')
                    }}
                  >
                    设为空值
                  </button>
                </div>
                <div style={{ color: '#888', fontSize: 12, marginTop: 4 }}>
                  把某个格点改成恰好等于选中标高,可以看到等高线穿过该点;在鞍部附近改一格,
                  观察闭环如何断开/合上。
                </div>
              </div>
            ) : (
              <div style={{ color: '#888', marginTop: 4 }}>
                「改格点」模式下点击平面图中的格点。滚轮缩放,「平移」模式拖拽,切换显示范围后编辑的仍是同一份格点数据。
              </div>
            )}
          </div>

          <div style={{ border: '1px solid #ccc', borderRadius: 8, padding: 10, marginTop: 10, color: '#555', lineHeight: 1.7 }}>
            <b>课堂提示</b>
            <ul style={{ margin: '6px 0', paddingLeft: 18 }}>
              <li>光标靠近等高线可查看标高和它依次经过的格子(经过的格子会加亮)。</li>
              <li>山口样例里找橙色菱形格,点开看两种接法,切换后对比山口两侧等高线。</li>
              <li>「拖测线」模式在图上拖出 A→B,下方出现剖面;圆点是测线与等高线的交点,两图联动。测线出界或跨过空值时剖面断开,其余部分保留。</li>
              <li>先「记录当前线作对比」,再改格点或换标高,灰色虚线就是修改前的样子。</li>
              <li>「下载 SVG」得到带比例尺和标高注记的线图,测线落点与页面一致。</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  )
}
