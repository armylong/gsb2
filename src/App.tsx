import { useEffect, useMemo, useRef, useState } from 'react'
import { buildLayout, type LabelSpec, type Layout } from './lib/layout'
import { decodeLayout, type DecodeResult, type SegmentFinding } from './lib/decode'
import { validateCode, SAMPLE_CODES } from './lib/rule'
import type { CardId, CardSpec, ProofState } from './lib/state'
import { DEFAULT_STATE, RESOLUTION_PAIR, loadState, saveState, differsOnlyInDpi } from './lib/state'
import { SampleCard } from './components/SampleCard'
import { ZoomChart } from './components/ZoomChart'

interface CardView {
  layout: Layout
  result: DecodeResult
}

function buildCard(code: string, spec: CardSpec): CardView {
  const layout = buildLayout(code, spec)
  return { layout, result: decodeLayout(layout) }
}

export function App({ initial }: { initial?: ProofState }) {
  const [state, setState] = useState<ProofState>(() => initial ?? loadState())
  const [note, setNote] = useState<string | null>(null)
  const [focusStartPx, setFocusStartPx] = useState(0)
  const [focusSpanPx, setFocusSpanPx] = useState(160)
  const [pickedFindings, setPickedFindings] = useState<Record<CardId, number | null>>({ A: null, B: null })
  const [pickedDigit, setPickedDigit] = useState<number | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [imported, setImported] = useState<null | { name: string; code: string; spec: LabelSpec; match: boolean; dpiClaim: number | null }>(null)

  useEffect(() => {
    saveState(state)
  }, [state])

  const codeError = useMemo(() => validateCode(state.code), [state.code])
  const codeValid = codeError === null
  const effectiveCode = codeValid ? state.code : state.code.replace(/[^0-9]/g, '').slice(0, 12)

  // 用输入里的数字重建，保证两套样张始终同时更新，即使输入尚未完全合法
  const cards = useMemo(() => {
    const code = effectiveCode || '00000000'
    return { A: buildCard(code, state.a), B: buildCard(code, state.b) }
  }, [effectiveCode, state.a, state.b])

  const activeFindings: Record<CardId, SegmentFinding[]> = {
    A: cards.A.result.findings,
    B: cards.B.result.findings,
  }

  // 放大图跟随「当前查看的一套」：导出选谁就默认看谁，点另一张卡的结果行也能切过去。
  const [viewTarget, setViewTarget] = useState<CardId>(state.exportTarget)

  const selectedFinding: SegmentFinding | null = useMemo(() => {
    const index = pickedFindings[viewTarget]
    if (index === null) return null
    return activeFindings[viewTarget].find((f) => f.elementIndex === index) ?? null
  }, [viewTarget, pickedFindings, activeFindings])

  const focusCard = cards[viewTarget]

  const handleCodeChange = (raw: string) => {
    // 不悄悄吞掉非法字符：原样留下，由校验提示说清楚哪里不对
    setState((prev) => ({ ...prev, code: raw.slice(0, 16) }))
    setPickedFindings({ A: null, B: null })
  }

  const handleSpecChange = (id: CardId, patch: Partial<CardSpec>) => {
    setState((prev) => ({ ...prev, [id.toLowerCase() as 'a' | 'b']: { ...prev[id.toLowerCase() as 'a' | 'b'], ...patch } }))
    setPickedFindings((prev) => ({ ...prev, [id]: null }))
  }

  const pickFinding = (id: CardId, elementIndex: number | null) => {
    setPickedFindings((prev) => ({ ...prev, [id]: elementIndex }))
    setViewTarget(id)
    setPickedDigit(null)
    if (elementIndex === null) return
    const item = cards[id].layout.elements.find((el) => el.element.index === elementIndex)
    if (item) centerOn(item.idealStartPx)
  }

  const centerOn = (px: number) => {
    setFocusStartPx(Math.max(0, Math.round(px - focusSpanPx / 2)))
  }

  const pickDigit = (digit: number) => {
    const next = pickedDigit === digit ? null : digit
    setPickedDigit(next)
    const read = focusCard.result.perDigit[digit]
    if (next !== null && read) centerOn(read.startPx)
  }

  const applyPreset = (preset: ProofState, label: string) => {
    setState(preset)
    setPickedFindings({ A: null, B: null })
    setPickedDigit(null)
    setViewTarget(preset.exportTarget)
    setNote(label)
  }

  const onlyDpi = differsOnlyInDpi(state.a, state.b)

  const mismatchNote = useMemo(() => {
    if (!onlyDpi) return '两套样张的宽度或留白不同，对比时请留意这一点'
    return null
  }, [onlyDpi])

  const downloadBlob = (bytes: Uint8Array, filename: string) => {
    const buffer = new ArrayBuffer(bytes.byteLength)
    new Uint8Array(buffer).set(bytes)
    const blob = new Blob([buffer], { type: 'image/png' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }

  const handleExport = async () => {
    try {
      const target = state.exportTarget
      const card = cards[target]
      const { buildProofPng } = await import('./lib/png')
      const bytes = await buildProofPng(card.layout, {
        version: 1,
        code: card.layout.code,
        widthMm: card.layout.spec.widthMm,
        dpi: card.layout.spec.dpi,
        marginMm: card.layout.spec.marginMm,
        labelWidthPx: card.layout.labelWidthPx,
        labelHeightPx: card.layout.labelHeightPx,
      })
      downloadBlob(bytes, `EX1-${card.layout.code}-${card.layout.spec.widthMm}mm-${card.layout.spec.dpi}dpi.png`)
      setNote(`已导出 ${target} 套：${card.layout.spec.widthMm} mm / ${card.layout.spec.dpi} dpi，含两端留白，不含屏幕上的检查标记`)
    } catch (error) {
      setNote(`导出失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const handleImport = async (file: File) => {
    const { readProofMeta, readPngDpi, pngToRaster } = await import('./lib/png')
    try {
      const buffer = await file.arrayBuffer()
      const meta = readProofMeta(buffer)
      const dpiClaim = readPngDpi(buffer)
      if (!meta) {
        setImported({ name: file.name, code: '', spec: { widthMm: 0, dpi: 0, marginMm: 0 }, match: false, dpiClaim })
        setNote('这个 PNG 里没有本工具写入的规格，无法核对条纹是否与当前样张一致')
        return
      }
      const layout = buildLayout(meta.code, { widthMm: meta.widthMm, dpi: meta.dpi, marginMm: meta.marginMm })
      const pixels = await pngToRaster(buffer)
      let match = pixels.width === layout.labelWidthPx && pixels.height === layout.labelHeightPx
      if (match) {
        for (let i = 0; i < layout.raster.length; i++) {
          if (pixels.raster[i] !== layout.raster[i]) {
            match = false
            break
          }
        }
      }
      setImported({ name: file.name, code: meta.code, spec: { widthMm: meta.widthMm, dpi: meta.dpi, marginMm: meta.marginMm }, match, dpiClaim })
      setState((prev) => ({
        ...prev,
        code: meta.code,
        a: { widthMm: meta.widthMm, dpi: meta.dpi, marginMm: meta.marginMm },
        exportTarget: 'A',
      }))
      setViewTarget('A')
      setNote(
        match
          ? '导入的 PNG 与按规格重建的条纹和留白逐像素一致'
          : '导入的 PNG 与按规格重建的条纹不一致（可能被重新缩放过）',
      )
    } catch (error) {
      setNote(`读取失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return (
    <div className="page">
      <header className="masthead">
        <div className="masthead__brand">
          <span className="masthead__mark">EX·1</span>
          <div>
            <h1>展品条码打样台</h1>
            <p>发印前在浏览器里把编号排成条纹、按真实打印精度落位并模拟读回</p>
          </div>
        </div>
        <div className="masthead__actions">
          <button type="button" className="btn btn--ghost" onClick={() => fileRef.current?.click()}>
            重新打开导出的 PNG
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/png"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) handleImport(file)
              e.target.value = ''
            }}
          />
          <button type="button" className="btn btn--primary" onClick={handleExport}>
            导出 {state.exportTarget} 套 PNG
          </button>
        </div>
      </header>

      {note && (
        <div className="note-bar">
          <span>{note}</span>
          <button type="button" onClick={() => setNote(null)} aria-label="收起">
            ×
          </button>
        </div>
      )}

      {imported && (
        <div className={`import-report${imported.match ? ' is-ok' : ' is-bad'}`}>
          <span className="import-report__file">{imported.name}</span>
          {imported.code ? (
            <>
              <span>
                编号 {imported.code} · {imported.spec.widthMm} mm · {imported.spec.dpi} dpi · 留白{' '}
                {imported.spec.marginMm} mm
              </span>
              <span>
                {imported.match ? '按规格重建后与文件逐像素一致，已载入 A 套' : '按规格重建后与文件逐像素不一致（可能被重新缩放或裁切过）'}
              </span>
              {imported.dpiClaim !== null && (
                <span className="import-report__dpi">文件自带打印尺寸 {imported.dpiClaim.toFixed(0)} dpi</span>
              )}
            </>
          ) : (
            <span>没有规格信息（不是本工具导出的 PNG）</span>
          )}
        </div>
      )}

      <main className="workbench">
        <aside className="sidebar">
          <section className="panel rule-panel">
            <h2>这套简化规则</h2>
            <ul>
              <li>
                编号 <b>8–12 位</b>数字，前导零照写。每位由 <b>5 根竖条</b>组成，条与条之间空 1 格。
              </li>
              <li>
                每根条宽 <b>1 格（窄）</b> 或 <b>2 格（宽）</b>，每位恰好两根宽条；10 个数字的宽窄位置互不相同。
              </li>
              <li>
                数字之间空 1 格；首尾各一个哨：<b>黑 2 · 白 1 · 黑 2</b>，哨与数字之间再空 1 格。
              </li>
              <li>
                模宽 =（标签宽 − 2 × 留白）÷ 总模数。总模数与位数有关：8 位 → 107 格，12 位 → 155 格。
              </li>
              <li>
                打印机按 <b>整像素</b> 落墨，理论边界四舍五入；窄条不足 1px 时会整根消失、相邻黑条并成一段。
              </li>
              <li>读回只看落位后的一行像素：先数黑段，再把每 5 根条按窄/宽对照上面的图案表。</li>
            </ul>
            <div className="rule-panel__table">
              {[
                ['0', [2, 2, 1, 1, 1]],
                ['1', [2, 1, 2, 1, 1]],
                ['2', [2, 1, 1, 2, 1]],
                ['3', [2, 1, 1, 1, 2]],
                ['4', [1, 2, 2, 1, 1]],
                ['5', [1, 2, 1, 2, 1]],
                ['6', [1, 2, 1, 1, 2]],
                ['7', [1, 1, 2, 2, 1]],
                ['8', [1, 1, 2, 1, 2]],
                ['9', [1, 1, 1, 2, 2]],
              ].map(([digit, pattern]) => (
                <div key={digit as string} className="rule-row">
                  <span className="rule-row__digit">{digit}</span>
                  <span className="rule-row__bars">
                    {(pattern as number[]).map((w, i) => (
                      <span key={i} className={`rule-bar rule-bar--${w}`} />
                    ))}
                  </span>
                  <span className="rule-row__code">{(pattern as number[]).join('·')}</span>
                </div>
              ))}
            </div>
          </section>

          <section className="panel code-panel">
            <h2>编号</h2>
            <label className="code-input">
              <span className="visually-hidden">展品编号</span>
              <input
                value={state.code}
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => handleCodeChange(e.target.value)}
                placeholder="例如 00127735"
                aria-invalid={codeValid ? undefined : true}
              />
            </label>
            <p className={`code-hint${codeValid ? '' : ' is-error'}`}>
              {codeError
                ? `${codeError.message}（样张暂按已输入的 ${effectiveCode.length || 0} 位数字排布）`
                : `共 ${state.code.length} 位 · 总模数 ${cards.A.layout.encoded.totalModules} 格`}
            </p>
            <div className="code-samples">
              {SAMPLE_CODES.map((sample) => (
                <button
                  key={sample.code}
                  type="button"
                  className={`sample-code${state.code === sample.code ? ' is-active' : ''}`}
                  onClick={() => {
                    handleCodeChange(sample.code)
                    setPickedDigit(null)
                  }}
                  title={sample.note}
                >
                  {sample.code}
                </button>
              ))}
            </div>
            <p className="code-panel__hint">{SAMPLE_CODES.find((s) => s.code === state.code)?.note ?? '也支持自己输入任意 8–12 位数字'}</p>
          </section>

          <section className="panel preset-panel">
            <h2>内置例子</h2>
            <button
              type="button"
              className="preset-card"
              onClick={() => applyPreset(RESOLUTION_PAIR, '已载入「只改精度」对照例：A 300 dpi 可读，B 150 dpi 读不出')}
            >
              <span className="preset-card__title">只改打印精度：可读 → 不可读</span>
              <span className="preset-card__desc">
                {RESOLUTION_PAIR.code} · 32 mm · 留白 3 mm<br />
                A＝300 dpi，B＝150 dpi，宽度和留白完全相同
              </span>
            </button>
            <button
              type="button"
              className="preset-card preset-card--quiet"
              onClick={() => applyPreset(DEFAULT_STATE, '已回到初始样张')}
            >
              <span className="preset-card__title">初始样张（30 mm，A 300 / B 150）</span>
              <span className="preset-card__desc">00127735 · 8 位 · 前导零</span>
            </button>
            <p className="preset-panel__note">
              两个例子都只差打印精度这一个变量，可以反复切换、拖动滑杆自己重试。
            </p>
          </section>
        </aside>

        <div className="samples">
          <div className="samples__head">
            <span>样张并排</span>
            {mismatchNote ? <span className="samples__mismatch">{mismatchNote}</span> : <span className="samples__same">两套只差打印精度</span>}
          </div>
          <div className="samples__grid">
            <SampleCard
              id="A"
              title="样张 A"
              spec={state.a}
              layout={cards.A.layout}
              result={cards.A.result}
              isExportTarget={state.exportTarget === 'A'}
              onSpecChange={handleSpecChange}
              onSelectExport={(id) => {
                setState((prev) => ({ ...prev, exportTarget: id }))
                setViewTarget(id)
              }}
              onPickFinding={pickFinding}
              selectedFindingIndex={pickedFindings.A}
            />
            <SampleCard
              id="B"
              title="样张 B"
              spec={state.b}
              layout={cards.B.layout}
              result={cards.B.result}
              isExportTarget={state.exportTarget === 'B'}
              onSpecChange={handleSpecChange}
              onSelectExport={(id) => {
                setState((prev) => ({ ...prev, exportTarget: id }))
                setViewTarget(id)
              }}
              onPickFinding={pickFinding}
              selectedFindingIndex={pickedFindings.B}
            />
          </div>
        </div>
      </main>

      <section className="zoom-panel">
        <div className="zoom-panel__head">
          <h2>放大与读回 · {viewTarget} 套</h2>
          <span>
            {focusCard.layout.spec.widthMm} mm · {focusCard.layout.spec.dpi} dpi · 留白 {focusCard.layout.spec.marginMm} mm
          </span>
        </div>
        <ZoomChart
          layout={focusCard.layout}
          result={focusCard.result}
          focusStartPx={focusStartPx}
          focusSpanPx={focusSpanPx}
          selectedFinding={selectedFinding}
          selectedDigit={pickedDigit}
          onFocusChange={(start, span) => {
            setFocusStartPx(start)
            setFocusSpanPx(span)
          }}
          onPickFinding={(finding) => {
            pickFinding(viewTarget, finding ? finding.elementIndex : null)
          }}
          onPickDigit={pickDigit}
        />
        {focusCard.result.failure && (
          <div className="zoom-panel__failure">
            <span className="zoom-panel__failure-tag">读回失败</span>
            <span>{focusCard.result.failure.message}</span>
            {focusCard.result.failure.positionPx !== null && (
              <span className="zoom-panel__failure-pos">x={focusCard.result.failure.positionPx}px</span>
            )}
          </div>
        )}
      </section>

      <footer className="footer">
        <p>
          本页的条码规则是为了打样检查而简化的，不是任何一种商用码制，不能直接拿去扫码收款。
          导出 PNG 只含打印机像素、白边与两端留白；放大图、标尺、定位线都只在屏幕上。
        </p>
      </footer>
    </div>
  )
}
