import React from 'react';
import type {
  BlockData,
  ColumnCompare,
  ColumnId,
  ColumnMetrics,
  ColState,
  GridConfig,
  LineMetric,
  BlockMetric,
  Selection,
} from '../types';
import { hitGrid, fmtDelta, statusOf } from '../grid';
import { charOffsetAtPoint, lineIndexAtY } from '../measure';
import { IconLock, IconSnap } from './controls';

const COL_META: Record<ColumnId, { name: string; short: string; accent: string }> = {
  left: { name: '左栏', short: 'A', accent: '#4f46e5' },
  right: { name: '右栏', short: 'B', accent: '#0d9488' },
};

function PlaceholderImage({ block }: { block: BlockData }) {
  const spec = block.image!;
  const h = spec.height;
  return (
    <div className="ph-image" style={{ height: h }}>
      <svg
        className="ph-svg"
        viewBox={`0 0 320 ${h}`}
        preserveAspectRatio="none"
        aria-hidden
      >
        <defs>
          <linearGradient id={`ph-g-${block.id}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={`hsl(${spec.hue} 70% 88%)`} />
            <stop offset="100%" stopColor={`hsl(${(spec.hue + 42) % 360} 62% 74%)`} />
          </linearGradient>
          <pattern id={`ph-p-${block.id}`} width="16" height="8" patternUnits="userSpaceOnUse">
            <path d="M0 7.5 H16" stroke="rgba(255,255,255,0.55)" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width="320" height={h} fill={`url(#ph-g-${block.id})`} />
        <rect width="320" height={h} fill={`url(#ph-p-${block.id})`} />
        <circle cx="252" cy={h * 0.32} r={Math.min(26, h * 0.2)} fill="rgba(255,255,255,0.5)" />
        <polygon points={`0,${h} 96,${h * 0.52} 168,${h * 0.78} 236,${h * 0.44} 320,${h * 0.72} 320,${h}`} fill="rgba(255,255,255,0.42)" />
      </svg>
      <span className="ph-label">{spec.label}</span>
      <span className="ph-tag">占位图</span>
    </div>
  );
}

function TextBlock({
  block,
  colId,
  snapStyle,
  onBlockClick,
}: {
  block: BlockData;
  colId: ColumnId;
  snapStyle?: React.CSSProperties;
  onBlockClick: (e: React.MouseEvent<HTMLElement>, blockId: string) => void;
}) {
  const cls = `blk blk-${block.kind}`;
  const inner = block.segments
    ? block.segments.map((seg, i) =>
        seg.s && seg.s !== 'normal' ? (
          <span key={i} className={`seg seg-${seg.s}`}>
            {seg.t}
          </span>
        ) : (
          <React.Fragment key={i}>{seg.t}</React.Fragment>
        ),
      )
    : block.text;

  const common = {
    'data-block-id': block.id,
    'data-block-kind': block.kind,
    className: cls,
    style: snapStyle,
    onClick: (e: React.MouseEvent<HTMLElement>) => onBlockClick(e, block.id),
  } as const;

  switch (block.kind) {
    case 'kicker':
      return <div {...common}>{inner}</div>;
    case 'title':
      return <h2 {...common}>{inner}</h2>;
    case 'note':
      return <p {...common}>{inner}</p>;
    case 'caption':
      return <p {...common}>{inner}</p>;
    case 'body':
    default:
      return <p {...common}>{inner}</p>;
  }
}

export interface ResolvedSelection {
  line: LineMetric;
  block: BlockMetric;
}

export default function ColumnSheet({
  colId,
  blocks,
  state,
  grid,
  width,
  metrics,
  compare,
  resolved,
  sheetRef,
  onSelect,
  onToggleLock,
  onRunColumnSnap,
  snapBusy,
}: {
  colId: ColumnId;
  blocks: BlockData[];
  state: ColState;
  grid: GridConfig;
  width: number;
  metrics: ColumnMetrics | null;
  compare: ColumnCompare | null;
  resolved: ResolvedSelection | null;
  sheetRef: React.RefObject<HTMLDivElement>;
  onSelect: (sel: Selection) => void;
  onToggleLock: () => void;
  onRunColumnSnap: () => void;
  snapBusy: boolean;
}) {
  const meta = COL_META[colId];
  const origin = grid.origin + state.originShift;

  const handleBlockClick = (e: React.MouseEvent<HTMLElement>, blockId: string) => {
    const sheet = sheetRef.current;
    if (!sheet || !metrics) return;
    const blockEl = sheet.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(blockId)}"]`);
    if (!blockEl) return;
    let offset = charOffsetAtPoint(blockEl, e.clientX, e.clientY);
    if (offset == null) {
      const r = sheet.getBoundingClientRect();
      const yRel = e.clientY - r.top - sheet.clientTop;
      const hit = lineIndexAtY(metrics, yRel);
      if (hit && hit.blockId === blockId) {
        const bm = metrics.blocks.find((b) => b.id === blockId);
        const l = bm?.lines[hit.lineIndex];
        if (l) offset = l.charStart;
      }
    }
    if (offset != null) onSelect({ col: colId, blockId, charOffset: offset });
  };

  const gridBackground: React.CSSProperties | undefined = grid.show
    ? {
        backgroundImage:
          'linear-gradient(to bottom, var(--grid-major) 1px, transparent 1px), linear-gradient(to bottom, var(--grid-minor) 1px, transparent 1px)',
        backgroundSize: `${grid.pitch * 4}px ${grid.pitch * 4}px, ${grid.pitch}px ${grid.pitch}px`,
        backgroundPosition: `0 ${origin}px, 0 ${origin}px`,
      }
    : undefined;

  const statusColor = (d: number) => {
    const s = statusOf({ delta: d, gridY: 0, k: 0, aligned: false });
    return s === 'ok' ? '#059669' : s === 'warn' ? '#d97706' : '#dc2626';
  };

  const markedLines = metrics
    ? metrics.lines.filter((l) => {
        if (grid.markerMode === 'off') return false;
        if (grid.markerMode === 'all') return true;
        return !hitGrid(l.baselineY, grid, state.originShift).aligned;
      })
    : [];

  const firstWorsenKey = compare?.firstWorsen?.key ?? null;

  // 选中行高亮带几何（相邻基线中点）
  let selBand: { top: number; bottom: number } | null = null;
  if (resolved && metrics) {
    const bm = metrics.blocks.find((b) => b.id === resolved.block.id) ?? resolved.block;
    const idx = resolved.line.lineIndex;
    const lines = bm.lines;
    const top =
      idx === 0 ? resolved.line.textTop - 3 : (lines[idx - 1].baselineY + resolved.line.baselineY) / 2;
    const bottom =
      idx === lines.length - 1
        ? resolved.line.textBottom + 3
        : (resolved.line.baselineY + lines[idx + 1].baselineY) / 2;
    selBand = { top, bottom };
  }

  const snapBands =
    grid.showSnapBands && state.snap && metrics
      ? Object.entries(state.snap.overrides)
          .map(([blockId, ov]) => {
            const bm = metrics.blocks.find((b) => b.id === blockId);
            if (!bm || ov.padBeforePx <= 0.05) return null;
            return { blockId, pad: ov.padBeforePx, top: bm.top };
          })
          .filter((x): x is { blockId: string; pad: number; top: number } => x !== null)
      : [];

  const ghostRows =
    grid.showBefore && compare
      ? compare.rows.filter((r) => r.beforeHit && Math.abs(r.beforeHit.delta - r.afterHit.delta) > 0.5)
      : [];

  return (
    <div className={`col-frame col-${colId}`} style={{ ['--col-accent' as string]: meta.accent }}>
      <div className="col-head">
        <div className="col-head-title">
          <span className="col-badge">{meta.short}</span>
          <div>
            <strong>{meta.name}校样</strong>
            <span className="col-head-sub">
              {state.lock ? '已锁定 · 只读' : `栏宽 ${width}px`}
              {state.originShift !== 0 && ` · 起点微调 ${state.originShift > 0 ? '+' : ''}${state.originShift}px`}
            </span>
          </div>
        </div>
        <div className="col-head-actions">
          <button
            type="button"
            className="btn btn-small"
            onClick={onRunColumnSnap}
            disabled={state.lock || snapBusy}
            title="对整栏文本块执行网格试排（只增加流内留白）"
          >
            <IconSnap />
            {snapBusy ? '试排中…' : '整栏试排'}
          </button>
          <button
            type="button"
            className={`btn btn-icon ${state.lock ? 'is-locked' : ''}`}
            onClick={onToggleLock}
            title={state.lock ? '解锁本栏，继续修改' : '锁住本栏（排版参数与试排均不可改）'}
            aria-pressed={state.lock}
          >
            <IconLock locked={state.lock} />
            <span>{state.lock ? '已锁' : '锁定'}</span>
          </button>
        </div>
      </div>

      <div
        className="sheet"
        ref={sheetRef}
        data-col={colId}
        style={
          {
            width,
            ['--body-size' as string]: `${state.typo.bodySize}px`,
            ['--lh' as string]: String(state.typo.lineHeight),
            ['--para-gap' as string]: `${state.typo.paraGap}px`,
            ['--title-size' as string]: `${state.typo.titleSize}px`,
            ['--note-size' as string]: `${state.typo.noteSize}px`,
          } as React.CSSProperties
        }
      >
        {blocks.map((b) => {
          const ov = state.snap?.overrides[b.id];
          const snapStyle = ov
            ? ({
                ['--snap-lh' as string]:
                  ov.pitchRatio != null
                    ? String(ov.pitchRatio)
                    : ov.pitchPx
                      ? `${ov.pitchPx}px`
                      : undefined,
                ['--snap-pad' as string]: `${ov.padBeforePx ?? 0}px`,
              } as React.CSSProperties)
            : undefined;
          if (b.kind === 'image' && b.image) {
            return (
              <div key={b.id} data-block-id={b.id} data-block-kind="image" className="blk blk-image" style={snapStyle}>
                <PlaceholderImage block={b} />
              </div>
            );
          }
          return <TextBlock key={b.id} block={b} colId={colId} snapStyle={snapStyle} onBlockClick={handleBlockClick} />;
        })}

        {/* 网格线：CSS 背景层，坐标原点与测量一致（纸顶 padding 原点） */}
        {grid.show && (
          <div
            className={`grid-layer ${grid.above ? 'is-above' : 'is-below'}`}
            style={gridBackground}
            aria-hidden
          />
        )}

        {/* 试排消耗留白的斜纹带（正常流 padding 区域的可视化） */}
        <div className="overlay-layer snap-layer" aria-hidden>
          {snapBands.map((b) => (
            <div
              key={b.blockId}
              className="snap-band"
              style={{ top: b.top, height: Math.max(6, b.pad) }}
              title={`${b.blockId} 段前补白 +${b.pad.toFixed(1)}px`}
            >
              <span className="snap-band-label">补白 +{b.pad.toFixed(0)}px</span>
            </div>
          ))}
        </div>

        {/* 选中行高亮 + 基线规则 */}
        {selBand && resolved && (
          <div className="overlay-layer sel-layer" aria-hidden>
            <div className="sel-band" style={{ top: selBand.top, bottom: `${metrics!.height - selBand.bottom}px` }} />
            <div className="sel-baseline" style={{ top: resolved.line.baselineY }} />
          </div>
        )}

        {/* 行标记：左侧基线刻度 + 右侧偏移徽章（徽章可点选） */}
        <div className="overlay-layer marker-layer">
          {metrics?.lines.map((l) => {
            const hit = hitGrid(l.baselineY, grid, state.originShift);
            const color = statusColor(hit.delta);
            const isSelected = resolved?.line.key === l.key;
            const isFirst = firstWorsenKey === l.key;
            return (
              <span
                key={`tick-${l.key}`}
                className={`base-tick ${isSelected ? 'is-selected' : ''} ${isFirst ? 'is-first' : ''}`}
                style={{ top: l.baselineY, background: isSelected ? meta.accent : color }}
                aria-hidden
              />
            );
          })}

          {ghostRows.map((r) => (
            <span
              key={`ghost-${r.key}`}
              className="ghost-tick"
              style={{ top: r.before!.baselineY }}
              title={`变动前基线 Δ${fmtDelta(r.beforeHit!.delta)}px（现 Δ${fmtDelta(r.afterHit.delta)}px）`}
              aria-hidden
            />
          ))}

          {markedLines.map((l) => {
            const hit = hitGrid(l.baselineY, grid, state.originShift);
            const s = statusOf(hit);
            const isSelected = resolved?.line.key === l.key;
            const isFirst = firstWorsenKey === l.key;
            return (
              <button
                key={`badge-${l.key}`}
                type="button"
                className={`line-badge status-${s} ${isSelected ? 'is-selected' : ''} ${isFirst ? 'is-first' : ''}`}
                style={{ top: l.baselineY }}
                title={`${l.blockId} · 第 ${l.lineIndex + 1} 行 · 基线偏移 ${fmtDelta(hit.delta)}px（网格 #${hit.k}）`}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect({ col: colId, blockId: l.blockId, charOffset: l.charStart });
                }}
              >
                {isFirst && <span className="first-dot" />}
                {fmtDelta(hit.delta)}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
