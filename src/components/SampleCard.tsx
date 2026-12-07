import type { ReactNode } from 'react'
import type { CardSpec, CardId } from '../lib/state'
import type { Layout } from '../lib/layout'
import type { DecodeResult } from '../lib/decode'
import { failureLocation, resultSummary } from '../lib/decode'
import { LabelPreview } from './LabelPreview'

interface SampleCardProps {
  id: CardId
  title: string
  spec: CardSpec
  layout: Layout
  result: DecodeResult
  isExportTarget: boolean
  onSpecChange: (id: CardId, patch: Partial<CardSpec>) => void
  onSelectExport: (id: CardId) => void
  onPickFinding: (id: CardId, elementIndex: number | null) => void
  selectedFindingIndex: number | null
  children?: ReactNode
}

const DPI_OPTIONS = [150, 203, 300, 600]

export function SampleCard({
  id,
  title,
  spec,
  layout,
  result,
  isExportTarget,
  onSpecChange,
  onSelectExport,
  onPickFinding,
  selectedFindingIndex,
  children,
}: SampleCardProps) {
  const fails = !result.ok
  const vanished = result.findings.filter((f) => f.kind.endsWith('vanished'))
  const shifts = result.findings.filter((f) => f.kind.endsWith('shift'))

  return (
    <section className={`sample-card sample-card--${id.toLowerCase()}${fails ? ' is-failing' : ''}`}>
      <header className="sample-card__head">
        <div>
          <span className={`sample-card__tag sample-card__tag--${id.toLowerCase()}`}>{id}</span>
          <h2>{title}</h2>
        </div>
        <button
          type="button"
          className={`export-pick${isExportTarget ? ' is-active' : ''}`}
          onClick={() => onSelectExport(id)}
          aria-pressed={isExportTarget}
        >
          {isExportTarget ? '导出这一套' : '选为导出'}
        </button>
      </header>

      <div className="sample-card__verdict">
        <span className={`verdict verdict--${result.ok ? 'ok' : 'bad'}`}>
          {result.ok ? '✓ ' : '✕ '}
          {resultSummary(result)}
        </span>
        <span className="sample-card__spec">
          {spec.widthMm} mm · {spec.dpi} dpi · 留白 {spec.marginMm} mm · 模宽 {layout.modulePx.toFixed(2)}px
        </span>
      </div>

      {result.failure && (
        <div className="failure-note">
          <p>{result.failure.message}</p>
          <span className="failure-note__loc">
            {failureLocation(result)}
            {result.failure.digitIndex !== null && ` · 第 ${result.failure.digitIndex + 1} 位`}
          </span>
        </div>
      )}

      <LabelPreview layout={layout} title={`标签 ${id}`} accent={id.toLowerCase() as 'a' | 'b'} />

      <div className="spec-controls">
        <label>
          <span>标签宽</span>
          <input
            type="range"
            min={20}
            max={60}
            step={0.5}
            value={spec.widthMm}
            onChange={(e) => onSpecChange(id, { widthMm: Number(e.target.value) })}
          />
          <output>{spec.widthMm} mm</output>
        </label>
        <label>
          <span>两端留白</span>
          <input
            type="range"
            min={2}
            max={8}
            step={0.25}
            value={spec.marginMm}
            onChange={(e) => onSpecChange(id, { marginMm: Number(e.target.value) })}
          />
          <output>{spec.marginMm} mm</output>
        </label>
        <label className="spec-controls__dpi">
          <span>打印精度</span>
          <select value={spec.dpi} onChange={(e) => onSpecChange(id, { dpi: Number(e.target.value) })}>
            {DPI_OPTIONS.map((dpi) => (
              <option key={dpi} value={dpi}>
                {dpi} dpi
              </option>
            ))}
            {!DPI_OPTIONS.includes(spec.dpi) && <option value={spec.dpi}>{spec.dpi} dpi</option>}
          </select>
        </label>
      </div>

      <div className="finding-summary">
        <span>
          宽度变化 <b>{shifts.length}</b> 段
        </span>
        <span>
          消失 <b>{vanished.length}</b> 段
        </span>
        <span>
          黑段 {result.blackRunCount}/{result.expectedBlackRunCount}
        </span>
      </div>

      <div className="finding-list">
        {shifts.length > 0 || vanished.length > 0 ? (
          result.findings.map((finding) => (
            <button
              key={finding.elementIndex}
              type="button"
              className={`finding-row finding-row--${finding.kind.endsWith('vanished') ? 'gone' : 'shift'}${
                selectedFindingIndex === finding.elementIndex ? ' is-selected' : ''
              }`}
              onClick={() => onPickFinding(id, foundIndexOrSelf(finding.elementIndex, selectedFindingIndex))}
            >
              <span className="finding-row__tag">{finding.kind.endsWith('vanished') ? '消失' : '变宽窄'}</span>
              <span className="finding-row__label">{finding.label}</span>
              <span className="finding-row__nums">
                {finding.idealWidthPx.toFixed(2)} → {finding.actualWidthPx}px
              </span>
              <span className="finding-row__pos">x={finding.positionPx}</span>
            </button>
          ))
        ) : (
          <p className="finding-empty">落整像素后没有宽度变化或消失的段。</p>
        )}
      </div>

      {children}
    </section>
  )
}

function foundIndexOrSelf(elementIndex: number, current: number | null): number | null {
  return current === elementIndex ? null : elementIndex
}
