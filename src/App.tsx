import { useEffect, useMemo, useRef, useState } from 'react'
import Chart, { CutRange } from './Chart'
import { decompose, segKey, sortPoints, totalFor, valueLinear, valueStep } from './math'
import { SAMPLES } from './samples'
import { Gap, Point, Selection, Series } from './types'
import { FLOW_UNITS, fmt, TIME_UNITS, TimeUnit } from './units'

const LS_KEY = 'flow-sampling-lab-v1'

interface Persisted {
  sampleId: string
  series: Series[]
  selection: Selection
  checked: string[]
  timeUnit: TimeUnit
  flowUnitId: string
}

function loadInitial(): Persisted {
  try {
    const raw = localStorage.getItem(LS_KEY)
    if (raw) return JSON.parse(raw) as Persisted
  } catch {
    /* ignore */
  }
  const sample = SAMPLES[1]
  return {
    sampleId: sample.id,
    series: sample.series,
    selection: { start: 10, end: 100 },
    checked: [],
    timeUnit: 's',
    flowUnitId: 'mls',
  }
}

let gapCounter = 100
const newGapId = () => `g${++gapCounter}`

export default function App() {
  const [initial] = useState(loadInitial)
  const [seriesList, setSeriesList] = useState<Series[]>(initial.series)
  const [sampleId, setSampleId] = useState(initial.sampleId)
  const [selection, setSelection] = useState<Selection>(initial.selection)
  const [checked, setChecked] = useState<Set<string>>(new Set(initial.checked))
  const [timeUnit, setTimeUnit] = useState<TimeUnit>(initial.timeUnit)
  const [flowUnitId, setFlowUnitId] = useState(initial.flowUnitId)
  const [activeSeriesId, setActiveSeriesId] = useState(initial.series[0]?.id ?? 'A')
  const [showLinear, setShowLinear] = useState(true)
  const [showStep, setShowStep] = useState(true)
  const [hoverT, setHoverT] = useState<number | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)

  const timeFactor = TIME_UNITS.find((u) => u.id === timeUnit)!.factor
  const flowUnit = FLOW_UNITS.find((u) => u.id === flowUnitId)!

  useEffect(() => {
    const p: Persisted = {
      sampleId,
      series: seriesList,
      selection,
      checked: [...checked],
      timeUnit,
      flowUnitId,
    }
    localStorage.setItem(LS_KEY, JSON.stringify(p))
  }, [seriesList, selection, checked, timeUnit, flowUnitId, sampleId])

  const activeSeries = seriesList.find((s) => s.id === activeSeriesId) ?? seriesList[0]

  // ---- 数据操作 ----
  const updateSeries = (id: string, fn: (s: Series) => Series) =>
    setSeriesList((list) => list.map((s) => (s.id === id ? fn(s) : s)))

  const onPointMove = (id: string, index: number, p: Point) =>
    updateSeries(id, (s) => {
      const pts = s.points.map((q, i) => (i === index ? p : q))
      return { ...s, points: sortPoints(pts) }
    })

  const onPointAdd = (id: string, p: Point) =>
    updateSeries(id, (s) => ({ ...s, points: sortPoints([...s.points, p]) }))

  const onPointDelete = (id: string, index: number) =>
    updateSeries(id, (s) => ({ ...s, points: s.points.filter((_, i) => i !== index) }))

  const addGap = (id: string) =>
    updateSeries(id, (s) => {
      const t0 = s.points[0]?.t ?? 0
      const t1 = s.points[s.points.length - 1]?.t ?? 120
      const start = t0 + (t1 - t0) * 0.3
      const end = t0 + (t1 - t0) * 0.5
      const g: Gap = { id: newGapId(), start, end, note: '仪器休息/漏记' }
      return { ...s, gaps: [...s.gaps, g] }
    })

  const updateGap = (id: string, gapId: string, patch: Partial<Gap>) =>
    updateSeries(id, (s) => ({
      ...s,
      gaps: s.gaps.map((g) => (g.id === gapId ? { ...g, ...patch } : g)),
    }))

  const removeGap = (id: string, gapId: string) =>
    updateSeries(id, (s) => ({ ...s, gaps: s.gaps.filter((g) => g.id !== gapId) }))

  /** 补录: 在缺测段中点按折线估值插入一个读数, 之后可继续拖动/修改 */
  const backfillGap = (id: string, gapId: string) =>
    updateSeries(id, (s) => {
      const g = s.gaps.find((x) => x.id === gapId)
      if (!g) return s
      const mid = (g.start + g.end) / 2
      const v = valueLinear(s.points, mid) ?? 0
      return { ...s, points: sortPoints([...s.points, { t: mid, v }]) }
    })

  const loadSample = (id: string) => {
    const sample = SAMPLES.find((s) => s.id === id)!
    setSampleId(id)
    setSeriesList(sample.series.map((s) => ({ ...s, points: [...s.points], gaps: s.gaps.map((g) => ({ ...g })) })))
    setActiveSeriesId(sample.series[0].id)
    setChecked(new Set())
    const all = sample.series.flatMap((s) => s.points.map((p) => p.t))
    setSelection({ start: Math.min(...all) + 5, end: Math.max(...all) - 10 })
  }

  // ---- 计算 ----
  const results = useMemo(
    () =>
      seriesList.map((s) => {
        const segs = decompose(s, selection.start, selection.end)
        return {
          series: s,
          segs,
          linear: totalFor(segs, 'linear'),
          step: totalFor(segs, 'step'),
        }
      }),
    [seriesList, selection],
  )

  const cutRanges: CutRange[] = useMemo(() => {
    const out: CutRange[] = []
    for (const r of results) {
      const pts = r.series.points
      const atPoint = (t: number) => pts.some((p) => Math.abs(p.t - t) < 1e-9)
      const first = r.segs[0]
      const last = r.segs[r.segs.length - 1]
      if (first && first.status !== 'unknown' && !atPoint(first.start))
        out.push({ seriesId: r.series.id, start: first.start, end: first.end })
      if (last && last !== first && last.status !== 'unknown' && !atPoint(last.end))
        out.push({ seriesId: r.series.id, start: last.start, end: last.end })
    }
    return out
  }, [results])

  // ---- 导出 ----
  const download = (name: string, content: string, mime: string) => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([content], { type: mime }))
    a.download = name
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const exportSvg = () => {
    const svg = svgRef.current
    if (!svg) return
    const clone = svg.cloneNode(true) as SVGSVGElement
    clone.setAttribute('width', '920')
    clone.setAttribute('height', '420')
    download(
      `chart_${selection.start.toFixed(0)}-${selection.end.toFixed(0)}s.svg`,
      new XMLSerializer().serializeToString(clone),
      'image/svg+xml',
    )
  }

  const exportCsv = () => {
    const lines: string[] = []
    lines.push(`# 出水量取样练习 · 逐段记录(可复算)`)
    lines.push(`# 导出时间,${new Date().toISOString()}`)
    lines.push(`# 选区(秒),${selection.start.toFixed(3)},${selection.end.toFixed(3)}`)
    lines.push(`# 折线贡献 = (首值+尾值)/2 × 时长; 阶梯贡献 = 左端值 × 时长; 单位 mL`)
    lines.push('series,seg_start_s,seg_end_s,duration_s,status,linear_mL,step_mL,checked')
    for (const r of results) {
      for (const g of r.segs) {
        const key = segKey(r.series.id, g.start, g.end)
        lines.push(
          [
            r.series.name,
            g.start.toFixed(3),
            g.end.toFixed(3),
            (g.end - g.start).toFixed(3),
            g.status,
            g.linear === null ? '' : g.linear.toFixed(3),
            g.step === null ? '' : g.step.toFixed(3),
            checked.has(key) ? 'yes' : 'no',
          ].join(','),
        )
      }
      lines.push(
        `# 合计 ${r.series.name},折线已知=${r.linear.known.toFixed(2)}mL${r.linear.hasUnknown ? ' +未知' : ''},阶梯已知=${r.step.known.toFixed(2)}mL${r.step.hasUnknown ? ' +未知' : ''}`,
      )
    }
    download(`segments_${Date.now()}.csv`, '﻿' + lines.join('\n'), 'text/csv;charset=utf-8')
  }

  const toggleChecked = (key: string) =>
    setChecked((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const selStartDisp = selection.start / timeFactor
  const selEndDisp = selection.end / timeFactor

  return (
    <div className="app">
      <header>
        <h1>出水量取样练习</h1>
        <p className="sub">
          读数间隔不等, 直接相加会出错 —— 在图上拖一个选区, 按<b>折线</b>与<b>阶梯</b>两种假设分别累计, 缺测段会明确标出"无法判断"。
        </p>
      </header>

      <div className="toolbar">
        <label>
          内置样例
          <select value={sampleId} onChange={(e) => loadSample(e.target.value)}>
            {SAMPLES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          横轴单位
          <select value={timeUnit} onChange={(e) => setTimeUnit(e.target.value as TimeUnit)}>
            {TIME_UNITS.map((u) => (
              <option key={u.id} value={u.id}>
                {u.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          流量单位
          <select value={flowUnitId} onChange={(e) => setFlowUnitId(e.target.value)}>
            {FLOW_UNITS.map((u) => (
              <option key={u.id} value={u.id}>
                {u.label}
              </option>
            ))}
          </select>
        </label>
        <label className="chk">
          <input type="checkbox" checked={showLinear} onChange={(e) => setShowLinear(e.target.checked)} />
          折线假设
        </label>
        <label className="chk">
          <input type="checkbox" checked={showStep} onChange={(e) => setShowStep(e.target.checked)} />
          阶梯假设
        </label>
        <button onClick={exportSvg}>导出当前范围图 (SVG)</button>
        <button onClick={exportCsv}>导出逐段记录 (CSV)</button>
      </div>

      <p className="hint">
        操作: 在空白处拖动可新建选区; 拖动蓝色把手微调; 选区内拖动可整体平移; 拖动圆点修改读数; 双击空白处向当前曲线添加读数。
      </p>

      <Chart
        series={seriesList}
        selection={selection}
        onSelection={setSelection}
        onPointMove={onPointMove}
        onPointAdd={onPointAdd}
        activeSeriesId={activeSeries?.id ?? ''}
        timeFactor={timeFactor}
        flowUnit={flowUnit}
        showLinear={showLinear}
        showStep={showStep}
        cutRanges={cutRanges}
        hoverT={hoverT}
        onHover={setHoverT}
        svgRef={svgRef}
      />

      <div className="readout">
        <div>
          选区:{' '}
          <input
            type="number"
            step="any"
            value={+selStartDisp.toFixed(3)}
            onChange={(e) => setSelection((s) => ({ ...s, start: +e.target.value * timeFactor }))}
          />{' '}
          ~{' '}
          <input
            type="number"
            step="any"
            value={+selEndDisp.toFixed(3)}
            onChange={(e) => setSelection((s) => ({ ...s, end: +e.target.value * timeFactor }))}
          />{' '}
          {timeUnit === 's' ? '秒' : '分钟'}（原始 {selection.start.toFixed(2)}s ~ {selection.end.toFixed(2)}s, 时长{' '}
          {(selection.end - selection.start).toFixed(2)}s）
        </div>
        {hoverT !== null && (
          <div className="hover-line">
            t = {fmt(hoverT / timeFactor)} {timeUnit === 's' ? 's' : 'min'}（{hoverT.toFixed(2)}s）:
            {seriesList.map((s) => {
              const vl = valueLinear(s.points, hoverT)
              const vs = valueStep(s.points, hoverT)
              return (
                <span key={s.id} style={{ color: s.color }}>
                  {' '}
                  {s.name} 折线 {vl === null ? '—' : `${fmt(vl / flowUnit.factor)} ${flowUnit.label}`}(原始
                  {vl === null ? '—' : `${fmt(vl)} mL/s`}) · 阶梯 {vs === null ? '—' : `${fmt(vs / flowUnit.factor)} ${flowUnit.label}`}
                </span>
              )
            })}
          </div>
        )}
      </div>

      {/* 每个系列的结果 */}
      {results.map((r) => (
        <section key={r.series.id} className="panel">
          <h2 style={{ color: r.series.color }}>
            {r.series.name} · 选区累计（{fmt(selection.end - selection.start)}s 内 {r.segs.length} 个小段）
          </h2>
          <div className="totals">
            <div className="total">
              <div className="total-label">折线(线性插值)假设</div>
              <div className="total-value">
                {fmt(r.linear.known / flowUnit.volFactor)} {flowUnit.volLabel}
                {r.linear.hasUnknown && <span className="unknown-tag"> + 未知段 {fmt(r.linear.unknownDuration)}s 无法判断</span>}
              </div>
            </div>
            <div className="total">
              <div className="total-label">阶梯(保持到下一次)假设</div>
              <div className="total-value">
                {fmt(r.step.known / flowUnit.volFactor)} {flowUnit.volLabel}
                {r.step.hasUnknown && <span className="unknown-tag"> + 未知段 {fmt(r.step.unknownDuration)}s 无法判断</span>}
              </div>
            </div>
          </div>
          <table className="segs">
            <thead>
              <tr>
                <th>小段</th>
                <th>起 ({timeUnit === 's' ? 's' : 'min'})</th>
                <th>止 ({timeUnit === 's' ? 's' : 'min'})</th>
                <th>时长(s)</th>
                <th>折线贡献 ({flowUnit.volLabel})</th>
                <th>阶梯贡献 ({flowUnit.volLabel})</th>
                <th>状态</th>
                <th>已核对</th>
              </tr>
            </thead>
            <tbody>
              {r.segs.map((g, i) => {
                const key = segKey(r.series.id, g.start, g.end)
                return (
                  <tr key={key} className={g.status}>
                    <td>#{i + 1}</td>
                    <td>{fmt(g.start / timeFactor)}</td>
                    <td>{fmt(g.end / timeFactor)}</td>
                    <td>{fmt(g.end - g.start)}</td>
                    <td>{g.linear === null ? '无法判断' : fmt(g.linear / flowUnit.volFactor)}</td>
                    <td>{g.step === null ? '无法判断' : fmt(g.step / flowUnit.volFactor)}</td>
                    <td>
                      {g.status === 'ok' && '正常'}
                      {g.status === 'backfilled' && '补录估算'}
                      {g.status === 'unknown' && '缺测 · 样例无法判断'}
                    </td>
                    <td>
                      <input type="checkbox" checked={checked.has(key)} onChange={() => toggleChecked(key)} />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
      ))}

      {/* 读数与缺测编辑 */}
      {activeSeries && (
        <section className="panel">
          <h2>
            读数编辑 ·{' '}
            {seriesList.map((s) => (
              <button
                key={s.id}
                className={s.id === activeSeries.id ? 'tab active' : 'tab'}
                style={{ borderColor: s.color, color: s.id === activeSeries.id ? '#fff' : s.color, background: s.id === activeSeries.id ? s.color : '#fff' }}
                onClick={() => setActiveSeriesId(s.id)}
              >
                {s.name}
              </button>
            ))}
          </h2>
          <table className="segs">
            <thead>
              <tr>
                <th>#</th>
                <th>时刻 ({timeUnit === 's' ? '秒' : '分钟'})</th>
                <th>流量 ({flowUnit.label})</th>
                <th>原始时刻(s)</th>
                <th>原始流量(mL/s)</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {activeSeries.points.map((p, i) => (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td>
                    <input
                      type="number"
                      step="any"
                      value={+(p.t / timeFactor).toFixed(4)}
                      onChange={(e) => onPointMove(activeSeries.id, i, { ...p, t: Math.max(0, +e.target.value * timeFactor) })}
                    />
                  </td>
                  <td>
                    <input
                      type="number"
                      step="any"
                      value={+(p.v / flowUnit.factor).toFixed(4)}
                      onChange={(e) => onPointMove(activeSeries.id, i, { ...p, v: Math.max(0, +e.target.value * flowUnit.factor) })}
                    />
                  </td>
                  <td className="raw">{p.t.toFixed(2)}</td>
                  <td className="raw">{p.v.toFixed(2)}</td>
                  <td>
                    <button onClick={() => onPointDelete(activeSeries.id, i)}>删除</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button
            onClick={() => {
              const last = activeSeries.points[activeSeries.points.length - 1]
              onPointAdd(activeSeries.id, { t: (last?.t ?? 0) + 10, v: last?.v ?? 10 })
            }}
          >
            + 添加读数
          </button>

          <h3>缺测 / 仪器休息段</h3>
          {activeSeries.gaps.length === 0 && <p className="hint">无。添加后, 落入该段的选区部分会标为"无法判断"。</p>}
          {activeSeries.gaps.map((g) => {
            const filled = activeSeries.points.some((p) => p.t > g.start && p.t < g.end)
            return (
              <div key={g.id} className="gap-row">
                <input
                  type="number"
                  step="any"
                  value={+(g.start / timeFactor).toFixed(3)}
                  onChange={(e) => updateGap(activeSeries.id, g.id, { start: +e.target.value * timeFactor })}
                />
                ~{' '}
                <input
                  type="number"
                  step="any"
                  value={+(g.end / timeFactor).toFixed(3)}
                  onChange={(e) => updateGap(activeSeries.id, g.id, { end: +e.target.value * timeFactor })}
                />
                {timeUnit === 's' ? '秒' : '分钟'}
                <input
                  className="note"
                  value={g.note ?? ''}
                  placeholder="备注"
                  onChange={(e) => updateGap(activeSeries.id, g.id, { note: e.target.value })}
                />
                <span className={filled ? 'tag filled' : 'tag missing'}>{filled ? '已补录(计入估算)' : '未补录(无法判断)'}</span>
                {!filled && <button onClick={() => backfillGap(activeSeries.id, g.id)}>在中点补录一条</button>}
                <button onClick={() => removeGap(activeSeries.id, g.id)}>移除标记</button>
              </div>
            )
          })}
          <button onClick={() => addGap(activeSeries.id)}>+ 标记一段缺测</button>
        </section>
      )}
    </div>
  )
}
