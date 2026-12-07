import { useEffect, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react';
import type { ClockDef, LaidCard, LayoutResult, Pt } from '../types';
import { cardInner, bannerLines } from '../layout';
import { textWidth, fontString } from '../text';
import { ArtLayer, PrimitiveView } from './ClockArt';

interface StageProps {
  clock: ClockDef;
  layout: LayoutResult;
  selectedGid: string | null;
  zoom: number;
  onZoomChange: (z: number) => void;
  onSelect: (gid: string | null) => void;
  onGestureBegin: () => void;
  onAnchorMove: (gid: string, local: Pt) => void;
  onCardMove: (gid: string, topY: number) => void;
  scrollRef: RefObject<HTMLDivElement>;
}

interface DragState {
  kind: 'card' | 'anchor';
  gid: string;
  pointerId: number;
  sx: number;
  sy: number;
  grabDy: number;
  started: boolean;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const ACCENT = '#1d4ed8';
const WARN = '#dc2626';
const LEADER = '#8294ab';

export default function Stage(props: StageProps) {
  const {
    clock, layout, selectedGid, zoom, onZoomChange, onSelect,
    onGestureBegin, onAnchorMove, onCardMove, scrollRef,
  } = props;

  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const pushedRef = useRef(false);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  // Ctrl / pinch wheel zooms the preview (layout & export stay at base size).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        onZoomChange(clamp(zoomRef.current * factor, 0.5, 2.6));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [scrollRef, onZoomChange]);

  const toScene = (clientX: number, clientY: number): Pt => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const r = svg.getBoundingClientRect();
    return {
      x: ((clientX - r.left) / r.width) * layout.W,
      y: ((clientY - r.top) / r.height) * layout.H,
    };
  };

  const beginDrag = (e: ReactPointerEvent<SVGGElement>, c: LaidCard, kind: DragState['kind']) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as SVGGElement).setPointerCapture(e.pointerId);
    onSelect(c.gid);
    const p = toScene(e.clientX, e.clientY);
    dragRef.current = {
      kind,
      gid: c.gid,
      pointerId: e.pointerId,
      sx: p.x,
      sy: p.y,
      grabDy: p.y - c.y,
      started: false,
    };
  };

  const handleMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    const p = toScene(e.clientX, e.clientY);
    if (!d.started) {
      if (Math.hypot(p.x - d.sx, p.y - d.sy) < 4) return;
      d.started = true;
    }
    if (!pushedRef.current) {
      pushedRef.current = true;
      onGestureBegin();
    }
    if (d.kind === 'card') {
      const c = layout.cards[d.gid];
      const y = clamp(p.y - d.grabDy, 6, layout.H - c.h - 6);
      onCardMove(d.gid, Math.round(y * 10) / 10);
    } else {
      const ct = layout.clock;
      const lx = (p.x - ct.ox) / ct.scale;
      const ly = (p.y - ct.oy) / ct.scale;
      onAnchorMove(d.gid, {
        x: clamp(lx, -12, clock.cw + 12),
        y: clamp(ly, -12, clock.ch + 12),
      });
    }
  };

  const endDrag = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (d && e.pointerId === d.pointerId) {
      dragRef.current = null;
      pushedRef.current = false;
    }
  };

  const partToGid = new Map<string, string>();
  for (const seed of clock.annotations) partToGid.set(seed.partId, `${clock.id}::${seed.id}`);
  const selectedCard = selectedGid ? layout.cards[selectedGid] : null;
  const selectedPartId = selectedCard?.partId ?? null;

  const ordered = [...layout.sideOrder.left, ...layout.sideOrder.right];

  const bannerLinesOut = bannerLines(layout);
  const bannerFont = fontString(12.5, 600);
  const bannerW = bannerLinesOut.length
    ? Math.min(layout.W - 48, Math.max(...bannerLinesOut.map((l) => textWidth(`⚠ ${l}`, bannerFont))) + 36)
    : 0;
  const bannerH = bannerLinesOut.length ? bannerLinesOut.length * 19 + 18 : 0;
  const bannerX = (layout.W - bannerW) / 2;
  const bannerY = 10;

  return (
    <div className="stage-scroll" ref={scrollRef}>
      <svg
        ref={svgRef}
        className="scene-svg"
        width={Math.round(layout.W * zoom)}
        height={Math.round(layout.H * zoom)}
        viewBox={`0 0 ${layout.W} ${layout.H}`}
        onPointerMove={handleMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        role="img"
        aria-label={`${clock.name}标注图`}
      >
        {/* canvas / background */}
        <rect
          x={0}
          y={0}
          width={layout.W}
          height={layout.H}
          fill="#ffffff"
          onPointerDown={() => onSelect(null)}
        />
        <rect x={0.75} y={0.75} width={layout.W - 1.5} height={layout.H - 1.5} fill="none" stroke="#dde3ec" strokeWidth={1.5} />

        {/* clock line art + interactive part hit areas */}
        <g transform={`translate(${layout.clock.ox} ${layout.clock.oy}) scale(${layout.clock.scale})`}>
          <ArtLayer prims={clock.prims} selectedPartId={selectedPartId} />
          <g className="hit-layer">
            {clock.parts.map((part) => {
              const hits = Array.isArray(part.hit) ? part.hit : [part.hit];
              const gid = partToGid.get(part.id);
              return (
                <g
                  key={part.id}
                  className="part-hit"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    if (gid) onSelect(gid);
                  }}
                >
                  {hits.map((p, i) => (
                    <PrimitiveView key={i} p={p} />
                  ))}
                </g>
              );
            })}
          </g>
        </g>

        {/* leader lines */}
        <g className="leaders">
          {ordered.map((gid) => {
            const c = layout.cards[gid];
            const isSel = gid === selectedGid;
            const isWarn = layout.warningIds.has(gid);
            const elbowX = c.side === 'left' ? layout.elbowL : layout.elbowR;
            const edgeX = c.side === 'left' ? c.x + c.w : c.x;
            const d = `M ${edgeX.toFixed(1)} ${c.cy.toFixed(1)} L ${elbowX} ${c.cy.toFixed(1)} L ${c.anchor.x.toFixed(1)} ${c.anchor.y.toFixed(1)}`;
            const color = isSel ? ACCENT : isWarn ? WARN : LEADER;
            return (
              <g key={`lead-${gid}`}>
                {isSel && <path d={d} fill="none" stroke={ACCENT} strokeWidth={9} strokeLinecap="round" strokeLinejoin="round" opacity={0.16} />}
                <path
                  d={d}
                  fill="none"
                  stroke={color}
                  strokeWidth={isSel ? 2.8 : isWarn ? 2.2 : 1.6}
                  strokeDasharray={isWarn && !isSel ? '7 4' : undefined}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className={isWarn ? 'leader-warn' : undefined}
                />
              </g>
            );
          })}
        </g>

        {/* numbered anchor markers (draggable) */}
        <g className="anchors">
          {ordered.map((gid) => {
            const c = layout.cards[gid];
            const isSel = gid === selectedGid;
            const isWarn = layout.warningIds.has(gid);
            const color = isWarn ? WARN : ACCENT;
            return (
              <g
                key={`anc-${gid}`}
                className="anchor-handle"
                onPointerDown={(e) => beginDrag(e, c, 'anchor')}
                style={{ touchAction: 'none' }}
              >
                <circle cx={c.anchor.x} cy={c.anchor.y} r={20} fill="transparent" />
                {isWarn && <circle className="warn-pulse" cx={c.anchor.x} cy={c.anchor.y} r={15} fill="none" stroke={WARN} strokeWidth={2} />}
                {isSel && <circle cx={c.anchor.x} cy={c.anchor.y} r={16.5} fill="none" stroke={ACCENT} strokeWidth={2.5} opacity={0.9} />}
                <circle cx={c.anchor.x} cy={c.anchor.y} r={12} fill="#ffffff" stroke={color} strokeWidth={2.5} />
                <circle cx={c.anchor.x} cy={c.anchor.y} r={8.5} fill={color} />
                <text x={c.anchor.x} y={c.anchor.y + 3.8} textAnchor="middle" fontSize={11} fontWeight={700} fill="#ffffff" style={{ pointerEvents: 'none' }}>
                  {c.number}
                </text>
              </g>
            );
          })}
        </g>

        {/* annotation cards (draggable = fix this position for the size) */}
        <g className="cards">
          {ordered.map((gid) => {
            const c = layout.cards[gid];
            const inner = cardInner(c.metrics);
            const isSel = gid === selectedGid;
            const isWarn = layout.warningIds.has(gid);
            const accent = isWarn ? WARN : ACCENT;
            return (
              <g
                key={`card-${gid}`}
                className={`ann-card${isSel ? ' selected' : ''}${isWarn ? ' warn' : ''}`}
                onPointerDown={(e) => beginDrag(e, c, 'card')}
                style={{ touchAction: 'none' }}
                role="button"
                aria-label={`注释 ${c.number}`}
              >
                {isSel && (
                  <rect x={c.x - 4} y={c.y - 4} width={c.w + 8} height={c.h + 8} rx={14} fill="none" stroke={ACCENT} strokeWidth={2} opacity={0.45} />
                )}
                {isWarn && (
                  <rect className="warn-pulse" x={c.x - 2} y={c.y - 2} width={c.w + 4} height={c.h + 4} rx={13} fill="none" stroke={WARN} strokeWidth={2} />
                )}
                <rect x={c.x + 2} y={c.y + 3} width={c.w} height={c.h} rx={11} fill="#0f172a" opacity={0.09} />
                <rect
                  className="card-main"
                  x={c.x}
                  y={c.y}
                  width={c.w}
                  height={c.h}
                  rx={11}
                  fill="#ffffff"
                  stroke={isSel ? ACCENT : isWarn ? WARN : '#c7d0dd'}
                  strokeWidth={isSel ? 2.2 : isWarn ? 2 : 1.4}
                />
                {c.fixed && (
                  <g style={{ pointerEvents: 'none' }}>
                    <rect x={c.x + c.w - 44} y={c.y + 8} width={36} height={18} rx={9} fill="#eef2ff" stroke="#c7d2fe" />
                    <text x={c.x + c.w - 26} y={c.y + 21.2} textAnchor="middle" fontSize={10.5} fontWeight={600} fill="#4338ca">
                      固定
                    </text>
                  </g>
                )}
                <circle cx={c.x + inner.badgeCx} cy={c.y + inner.badgeCy} r={11} fill={accent} />
                <text x={c.x + inner.badgeCx} y={c.y + inner.badgeCy + 4} textAnchor="middle" fontSize={12} fontWeight={700} fill="#ffffff" style={{ pointerEvents: 'none' }}>
                  {c.number}
                </text>
                {c.metrics.titleLines.map((line, i) => (
                  <text
                    key={`t${i}`}
                    x={c.x + inner.titleX}
                    y={c.y + inner.titleBase(i)}
                    fontSize={14}
                    fontWeight={600}
                    fill={isSel ? '#1e3a8a' : '#0f172a'}
                    style={{ pointerEvents: 'none' }}
                  >
                    {line}
                  </text>
                ))}
                {c.metrics.bodyLines.map((line, i) => (
                  <text
                    key={`b${i}`}
                    x={c.x + inner.bodyX}
                    y={c.y + inner.bodyBase(i)}
                    fontSize={12.5}
                    fill="#475569"
                    style={{ pointerEvents: 'none' }}
                  >
                    {line}
                  </text>
                ))}
              </g>
            );
          })}
        </g>

        {/* on-diagram warning banner */}
        {bannerLinesOut.length > 0 && (
          <g className="warn-banner" style={{ pointerEvents: 'none' }}>
            <rect x={bannerX} y={bannerY} width={bannerW} height={bannerH} rx={10} fill="#fef2f2" stroke="#fca5a5" strokeWidth={1.5} opacity={0.97} />
            {bannerLinesOut.map((line, i) => (
              <text
                key={i}
                x={bannerX + 18}
                y={bannerY + 25 + i * 19}
                fontSize={12.5}
                fontWeight={600}
                fill="#b91c1c"
              >
                ⚠ {line}
              </text>
            ))}
          </g>
        )}
      </svg>
    </div>
  );
}
