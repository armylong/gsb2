import { useEffect, useState } from 'react';
import type { Arc } from '../lib/geometry';
import { arcEnd, clampSpan, fmtDeg, fmtSpan, norm, FULL_CIRCLE } from '../lib/geometry';
import type { HandleKind, LayerKind, Plan } from '../lib/types';

interface ArcListProps {
  plan: Plan;
  layer: LayerKind;
  arcs: Arc[];
  onSetArc: (layer: LayerKind, index: number, start: number, span: number) => void;
  onRemoveArc: (layer: LayerKind, index: number) => void;
  onAddArc: (layer: LayerKind) => void;
  onSelect: (layer: LayerKind, index: number, handle: HandleKind) => void;
}

function displayDeg(value: number, isSpan = false): string {
  if (isSpan && value >= FULL_CIRCLE - 0.05) return '360';
  return String(Math.round(norm(value) * 10) / 10);
}

/** 角度数值输入：本地字符串编辑，失焦或回车时提交，避免拖动时光标跳动 */
function AngleField({
  value,
  isSpan = false,
  onCommit,
  ariaLabel,
}: {
  value: number;
  isSpan?: boolean;
  onCommit: (v: number) => void;
  ariaLabel: string;
}) {
  const [text, setText] = useState(displayDeg(value, isSpan));
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (!editing) setText(displayDeg(value, isSpan));
  }, [value, editing, isSpan]);

  const commit = () => {
    const parsed = Number.parseFloat(text);
    if (Number.isFinite(parsed)) onCommit(isSpan ? parsed : norm(parsed));
    else setText(displayDeg(value, isSpan));
    setEditing(false);
  };

  return (
    <input
      className="num-input"
      inputMode="decimal"
      aria-label={ariaLabel}
      value={text}
      onFocus={() => setEditing(true)}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

export function ArcList({
  plan,
  layer,
  arcs,
  onSetArc,
  onRemoveArc,
  onAddArc,
  onSelect,
}: ArcListProps) {
  const isOcclusion = layer === 'occlusion';
  const canRemove = !isOcclusion ? arcs.length > 1 : arcs.length > 0;
  return (
    <div className="arc-list">
      {arcs.map((arc, index) => {
        const selected = plan.selectedLayer === layer && plan.selectedArcIndex === index;
        return (
          <div
            key={index}
            className={`arc-row${selected ? ' is-selected' : ''}`}
            onMouseDown={() => onSelect(layer, index, plan.selectedHandle)}
          >
            <span className="arc-index" aria-hidden>
              {index + 1}
            </span>
            <div className="arc-fields">
              <label className="field">
                <span className="field-label">起点</span>
                <AngleField
                  value={arc.start}
                  ariaLabel={`第 ${index + 1} 段起点角度`}
                  onCommit={(v) => onSetArc(layer, index, v, arc.span)}
                />
              </label>
              <label className="field">
                <span className="field-label">跨度</span>
                <AngleField
                  value={arc.span}
                  isSpan
                  ariaLabel={`第 ${index + 1} 段跨度`}
                  onCommit={(v) => onSetArc(layer, index, arc.start, clampSpan(v))}
                />
              </label>
              <span className="arc-summary">
                → {fmtDeg(arcEnd(arc))} · {fmtSpan(arc.span)}
              </span>
            </div>
            <button
              type="button"
              className="icon-btn"
              disabled={!canRemove}
              aria-label={`删除第 ${index + 1} 段`}
              onClick={() => onRemoveArc(layer, index)}
            >
              ✕
            </button>
          </div>
        );
      })}
      <button type="button" className="ghost-btn" onClick={() => onAddArc(layer)}>
        + 手绘一段{isOcclusion ? '遮挡' : '候选窗口'}
      </button>
    </div>
  );
}

interface SegmentListProps {
  segments: Arc[];
  highlight: Arc | null;
  fullCovered: boolean;
  onHighlight: (arc: Arc | null) => void;
}

export function SegmentList({ segments, highlight, fullCovered, onHighlight }: SegmentListProps) {
  if (fullCovered || segments.length === 0) {
    return (
      <div className="empty-state" role="status">
        {fullCovered ? '存在整圈遮挡：没有任何天空露出。' : '候选窗口全部落在遮挡内，没有剩余可见段。'}
      </div>
    );
  }
  return (
    <ul className="segment-list">
      {segments.map((seg, i) => {
        const active =
          highlight !== null &&
          Math.abs(highlight.start - seg.start) < 0.05 &&
          Math.abs(highlight.span - seg.span) < 0.05;
        return (
          <li key={i}>
            <button
              type="button"
              className={`segment-chip${active ? ' is-active' : ''}`}
              aria-pressed={active}
              onClick={() => onHighlight(active ? null : seg)}
            >
              <span className="segment-dot" aria-hidden />
              <span className="segment-range">
                {fmtDeg(seg.start)} – {fmtDeg(arcEnd(seg))}
              </span>
              <span className="segment-span">{fmtSpan(seg.span)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
