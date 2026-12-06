import { useMemo, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import {
  BASE_STROKES,
  GEARS,
  SAMPLES,
  TABLE_VIEWBOX,
  TEMPLATE_PAPER,
  boundsOf,
  fmt,
  gearPaper,
  measureSamplePair,
  mid,
  mul,
  solveConfig,
  viewBoxOf,
  type BoundaryMark,
  type Bounds,
  type Branch,
  type Config,
  type Draft,
  type GearId,
  type Pt,
  type Stroke,
} from '../pantograph/model';
import type { LayerState, ViewMode } from '../pantograph/ui-types';

interface StageProps {
  view: ViewMode;
  gearId: GearId;
  config: Config;
  branch: Branch;
  penDown: boolean;
  dragging: boolean;
  layers: LayerState;
  currentStrokes: Stroke[];
  oldDraft: Draft | null;
  outputTarget: 'current' | 'old';
  selectedSampleIds: string[];
  boundaryMarks: BoundaryMark[];
  shiftPrevId: GearId | null;
  onSampleClick: (id: string) => void;
  onDragStart: (p: Pt) => void;
  onDragMove: (p: Pt) => void;
  onDragEnd: () => void;
}

const TABLE_BOUNDS: Bounds = { minX: -350, minY: -330, maxX: 350, maxY: 330, w: 700, h: 660 };

function pathD(points: Pt[]): string {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ');
}

/** 一段落笔线：多点画 path；只点了一下时画圆点（保证“每段和画面一致”） */
function StrokeShape({ stroke, space, color, width, dash, opacity }: {
  stroke: Stroke; space: 't' | 'q'; color: string; width: number; dash?: string; opacity?: number;
}) {
  const pts = stroke.points.map((p) => (space === 't' ? p.t : p.q));
  if (pts.length === 1) {
    return <circle cx={pts[0].x} cy={pts[0].y} r={width * 1.7} fill={color} opacity={opacity ?? 1} />;
  }
  return (
    <path d={pathD(pts)} fill="none" stroke={color} strokeWidth={width}
      strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dash} opacity={opacity} />
  );
}

function parseViewBox(vb: string): Bounds {
  const [minX, minY, w, h] = vb.split(' ').map(Number);
  return { minX, minY, w, h, maxX: minX + w, maxY: minY + h };
}

/* ---------------- 网格 ---------------- */

function Grid({ b, labels = false }: { b: Bounds; labels?: boolean }) {
  const minor = 10;
  const majorEvery = 5; // 每 5 个 minor = 50mm
  const lines: ReactNode[] = [];
  const i0 = Math.ceil(b.minX / minor);
  const i1 = Math.floor(b.maxX / minor);
  for (let i = i0; i <= i1; i++) {
    const x = i * minor;
    const major = i % majorEvery === 0;
    lines.push(
      <line key={`gx${i}`} x1={x} y1={b.minY} x2={x} y2={b.maxY}
        stroke={major ? '#ddd5c2' : '#efe9da'} strokeWidth={major ? 0.9 : 0.5} />,
    );
    if (labels && major && Math.abs(x % 100) < 1e-6) {
      lines.push(
        <text key={`lx${i}`} x={x + 3} y={b.minY + 12} fontSize={8.5} fill="#aaa18f" fontFamily="monospace">
          {x}
        </text>,
      );
    }
  }
  const j0 = Math.ceil(b.minY / minor);
  const j1 = Math.floor(b.maxY / minor);
  for (let j = j0; j <= j1; j++) {
    const y = j * minor;
    const major = j % majorEvery === 0;
    lines.push(
      <line key={`gy${j}`} x1={b.minX} y1={y} x2={b.maxX} y2={y}
        stroke={major ? '#ddd5c2' : '#efe9da'} strokeWidth={major ? 0.9 : 0.5} />,
    );
    if (labels && major && Math.abs(y % 100) < 1e-6) {
      lines.push(
        <text key={`ly${j}`} x={b.minX + 4} y={y - 3} fontSize={8.5} fill="#aaa18f" fontFamily="monospace">
          {y}
        </text>,
      );
    }
  }
  return <g>{lines}</g>;
}

/* ---------------- 纸张 ---------------- */

function Paper({ b, fill, stroke, dash, label, labelColor }: {
  b: Bounds; fill: string; stroke: string; dash?: string; label?: string; labelColor?: string;
}) {
  return (
    <g>
      <rect x={b.minX} y={b.minY} width={b.w} height={b.h} rx={4}
        fill={fill} stroke={stroke} strokeWidth={1.2} strokeDasharray={dash} />
      {label && (
        <text x={b.minX + 8} y={b.minY + 15} fontSize={11.5} fontWeight={700}
          fill={labelColor ?? '#78716c'} stroke="#ffffff" strokeWidth={3.5} paintOrder="stroke">
          {label}
        </text>
      )}
    </g>
  );
}

/* ---------------- 尺寸标注 ---------------- */

function DimensionLine({ a, b, text, color, offset = 17 }: {
  a: Pt; b: Pt; text: string; color: string; offset?: number;
}) {
  const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const ux = (b.x - a.x) / d;
  const uy = (b.y - a.y) / d;
  const nx = -uy;
  const ny = ux;
  const o = { x: nx * offset, y: ny * offset };
  const p1 = { x: a.x + o.x, y: a.y + o.y };
  const p2 = { x: b.x + o.x, y: b.y + o.y };
  const extA = { x: a.x + nx * (offset + 6), y: a.y + ny * (offset + 6) };
  const extB = { x: b.x + nx * (offset + 6), y: b.y + ny * (offset + 6) };
  const m = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  const tick = 4.5;
  return (
    <g>
      <line x1={a.x} y1={a.y} x2={extA.x} y2={extA.y} stroke={color} strokeWidth={0.9} opacity={0.7} />
      <line x1={b.x} y1={b.y} x2={extB.x} y2={extB.y} stroke={color} strokeWidth={0.9} opacity={0.7} />
      <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke={color} strokeWidth={1.6} />
      <line x1={p1.x - nx * tick} y1={p1.y - ny * tick} x2={p1.x + nx * tick} y2={p1.y + ny * tick}
        stroke={color} strokeWidth={1.6} />
      <line x1={p2.x - nx * tick} y1={p2.y - ny * tick} x2={p2.x + nx * tick} y2={p2.y + ny * tick}
        stroke={color} strokeWidth={1.6} />
      <text x={m.x} y={m.y - 5} textAnchor="middle" fontSize={11.5} fontWeight={800} fill={color}
        stroke="#ffffff" strokeWidth={4} paintOrder="stroke">
        {text}
      </text>
    </g>
  );
}

/** 粗估文本宽度（CJK 约 1em，拉丁/数字约 0.56em），用于标签胶囊底色 */
function estTextWidth(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) {
    w += /[一-鿿　-〿＀-￯]/.test(ch) ? fontSize : fontSize * 0.56;
  }
  return w;
}

/** 杆长小胶囊标签 */
function RodTag({ p, text }: { p: Pt; text: string }) {
  const fs = 9.5;
  const w = estTextWidth(text, fs) + 12;
  return (
    <g pointerEvents="none" transform={`translate(${p.x.toFixed(1)} ${(p.y - 13).toFixed(1)})`}>
      <rect x={-w / 2} y={-9.5} width={w} height={19} rx={9.5}
        fill="#fff8ec" stroke="#e2d2ae" strokeWidth={0.9} opacity={0.96} />
      <text y={1.2} textAnchor="middle" fontSize={fs} fontWeight={800} fill="#5b3a17">{text}</text>
    </g>
  );
}

/** 纸面短标签胶囊（统一在最上层绘制，避免被后画的纸盖住） */
function PaperTag({ at, text, color }: { at: Pt; text: string; color: string }) {
  const fs = 10.5;
  const w = estTextWidth(text, fs) + 16;
  return (
    <g pointerEvents="none">
      <rect x={at.x - w / 2} y={at.y - 11.5} width={w} height={18} rx={9}
        fill="rgba(255,255,255,0.94)" stroke={color} strokeWidth={1.1} />
      <text x={at.x} y={at.y + 2.2} textAnchor="middle" fontSize={fs} fontWeight={800} fill={color}>{text}</text>
    </g>
  );
}

/* ---------------- 采样点 ---------------- */

function SampleMarkers({ selectedIds, showLabels, k, space = 't', counterparts = true, labelMode = 'all' }: {
  selectedIds: string[]; showLabels: boolean; k: number; space?: 't' | 'q'; counterparts?: boolean;
  /** all=每个点都标 id；selected=只标选中点（缩小档输出视图避免标签堆叠） */
  labelMode?: 'all' | 'selected';
}) {
  const posOf = (s: (typeof SAMPLES)[number]): Pt => (space === 'q' ? mul(s.p, k) : s.p);
  const selectedColor = space === 'q' ? '#dc2626' : '#0f766e';
  const baseColor = space === 'q' ? '#b91c1c' : '#334155';
  return (
    <g>
      {SAMPLES.map((s) => {
        const selected = selectedIds.includes(s.id);
        const p = posOf(s);
        const q = mul(s.p, k);
        const showText = showLabels && (labelMode === 'all' || selected);
        return (
          <g key={s.id} data-sample-id={s.id} style={{ cursor: 'pointer' }}>
            <title>{`${s.label}｜输入 (${fmt(s.p.x)}, ${fmt(s.p.y)}) → 输出 (${fmt(q.x)}, ${fmt(q.y)})`}</title>
            <circle cx={p.x} cy={p.y} r={12} fill="#ffffff" fillOpacity={0} pointerEvents="all" />
            {selected && <circle cx={p.x} cy={p.y} r={9.5} fill="none" stroke={selectedColor} strokeWidth={2.4} />}
            {s.corner ? (
              <rect x={p.x - 4.8} y={p.y - 4.8} width={9.6} height={9.6} rx={1.6}
                fill={selected ? selectedColor : baseColor} stroke="#ffffff" strokeWidth={1.4} />
            ) : (
              <circle cx={p.x} cy={p.y} r={4.8}
                fill={selected ? selectedColor : '#ffffff'} stroke={baseColor} strokeWidth={2} />
            )}
            {showText && (
              <text x={p.x + 8} y={p.y - 8} fontSize={space === 'q' ? 9.5 : 10} fontWeight={800}
                fill={space === 'q' ? '#991b1b' : '#334155'}
                stroke="#ffffff" strokeWidth={3} paintOrder="stroke" pointerEvents="none">
                {s.id}{space === 'q' ? '′' : ''}
              </text>
            )}
          </g>
        );
      })}
      {/* 输入空间视图中，选中采样点对应的出图点（红色） */}
      {space === 't' && counterparts && selectedIds.map((id) => {
        const s = SAMPLES.find((x) => x.id === id);
        if (!s) return null;
        const q = mul(s.p, k);
        return (
          <g key={`q-${id}`} pointerEvents="none">
            <circle cx={q.x} cy={q.y} r={11} fill="#dc2626" opacity={0.14} />
            <circle cx={q.x} cy={q.y} r={6.5} fill="#ffffff" stroke="#dc2626" strokeWidth={2.4} />
            <circle cx={q.x} cy={q.y} r={2.2} fill="#dc2626" />
            <text x={q.x + 9} y={q.y - 8} fontSize={10.5} fontWeight={800} fill="#b91c1c"
              stroke="#ffffff" strokeWidth={3.5} paintOrder="stroke">
              {s.id}′ 出图点
            </text>
          </g>
        );
      })}
    </g>
  );
}

/* ---------------- 主舞台 ---------------- */

export default function Stage(props: StageProps) {
  const {
    view, gearId, config, branch, penDown, dragging, layers,
    currentStrokes, oldDraft, outputTarget, selectedSampleIds,
    boundaryMarks, shiftPrevId, onSampleClick, onDragStart, onDragMove, onDragEnd,
  } = props;

  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<{ x: number; y: number; moved: boolean; sampleId: string | null; pid: number } | null>(null);

  const gear = GEARS[gearId];
  const prevGear = shiftPrevId ? GEARS[shiftPrevId] : null;
  const shiftPrevConfig = useMemo(
    () => (prevGear ? solveConfig(prevGear, config.raw, branch) : null),
    [prevGear, config.raw, branch],
  );
  const altConfig = useMemo(
    () => (layers.ghostBranch ? solveConfig(gear, config.raw, (branch * -1) as Branch) : null),
    [layers.ghostBranch, gear, config.raw, branch],
  );

  /* 各视图 viewBox */
  const viewVB = useMemo(() => {
    if (view === 'table') return TABLE_VIEWBOX;
    if (view === 'input') {
      const pts: Pt[] = [...BASE_STROKES.flatMap((s) => s.points)];
      currentStrokes.forEach((s) => s.points.forEach((p) => pts.push(p.t)));
      oldDraft?.strokes.forEach((s) => s.points.forEach((p) => pts.push(p.t)));
      return viewBoxOf(boundsOf(pts, 30) ?? { minX: 40, minY: -60, maxX: 160, maxY: 60, w: 200, h: 120 }, 470);
    }
    const targetStrokes = outputTarget === 'current' ? currentStrokes : oldDraft?.strokes ?? [];
    const k = outputTarget === 'current' ? gear.k : oldDraft?.k ?? gear.k;
    const pts: Pt[] = targetStrokes.flatMap((s) => s.points.map((p) => p.q));
    SAMPLES.forEach((s) => pts.push({ x: s.p.x * k, y: s.p.y * k }));
    return viewBoxOf(boundsOf(pts, 30) ?? { minX: 0, minY: -100, maxX: 300, maxY: 100, w: 400, h: 200 }, 490);
  }, [view, currentStrokes, oldDraft, outputTarget, gear.k]);

  const vbBounds = useMemo(() => parseViewBox(viewVB), [viewVB]);
  const focusK = view === 'output'
    ? (outputTarget === 'current' ? gear.k : oldDraft?.k ?? gear.k)
    : gear.k;

  const oldPaperBounds = useMemo<Bounds | null>(() => {
    if (!oldDraft) return null;
    const qs = oldDraft.strokes.flatMap((s) => s.points.map((p) => p.q));
    return boundsOf(qs, 12);
  }, [oldDraft]);

  const toWorld = (e: ReactPointerEvent<SVGSVGElement>): Pt => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  };

  const hitSample = (target: EventTarget | null): string | null => {
    const el = target as Element | null;
    const g = el?.closest?.('[data-sample-id]');
    return g?.getAttribute('data-sample-id') ?? null;
  };

  const handlePointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const world = toWorld(e);
    const sampleId = hitSample(e.target);
    dragRef.current = { x: e.clientX, y: e.clientY, moved: false, sampleId, pid: e.pointerId };
    try { svgRef.current?.setPointerCapture(e.pointerId); } catch { /* noop */ }
    if (view === 'table') onDragStart(world);
  };

  const handlePointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const dr = dragRef.current;
    const world = toWorld(e);
    if (dr) {
      if (Math.hypot(e.clientX - dr.x, e.clientY - dr.y) > 6) dr.moved = true;
      if (view === 'table') onDragMove(world);
    }
  };

  const finishPointer = () => {
    const dr = dragRef.current;
    if (dr) {
      if (!dr.moved && dr.sampleId) onSampleClick(dr.sampleId);
      if (view === 'table') onDragEnd();
      try { svgRef.current?.releasePointerCapture(dr.pid); } catch { /* noop */ }
    }
    dragRef.current = null;
  };

  /* ---------- 机构几何 ---------- */
  const { O, A, B, C, Q, T } = config;
  const rodColor = '#8a5a2b';
  const rodLight = '#d2a06a';

  const rod = (x1: number, y1: number, x2: number, y2: number, key: string) => (
    <g key={key}>
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#6f451d" strokeWidth={10.5} strokeLinecap="round" />
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={rodColor} strokeWidth={7.6} strokeLinecap="round" />
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={rodLight} strokeWidth={2.2} strokeLinecap="round" opacity={0.75} />
    </g>
  );

  /* ---------- 测量标注（当前选中的两个采样点） ---------- */
  const selectedPairMeasure = selectedSampleIds.length === 2
    ? measureSamplePair(selectedSampleIds[0], selectedSampleIds[1], focusK)
    : null;

  const showTable = view === 'table';

  return (
    <div className="stage-shell">
      <svg
        ref={svgRef}
        className="stage-svg"
        viewBox={viewVB}
        preserveAspectRatio="xMidYMid meet"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        role="img"
        aria-label="四杆缩放描图架台面示意"
      >
        <defs>
          <marker id="arrow-amber" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 L10 5 L0 10 z" fill="#b45309" />
          </marker>
          <filter id="paper-shadow" x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="2" stdDeviation="2.4" floodColor="#000000" floodOpacity="0.18" />
          </filter>
        </defs>

        {showTable ? (
          <>
            <rect x={TABLE_BOUNDS.minX} y={TABLE_BOUNDS.minY} width={TABLE_BOUNDS.w} height={TABLE_BOUNDS.h} fill="#f6f1e4" />
            <Grid b={TABLE_BOUNDS} labels />

            {/* 纸张（标签统一在最上层 PaperTag 绘制） */}
            <g filter="url(#paper-shadow)">
              <Paper b={TEMPLATE_PAPER} fill="#fffdf6" stroke="#d8d0bd" />
              {layers.oldDraft && oldDraft && (
                <Paper b={oldPaperBounds ?? gearPaper(GEARS[oldDraft.gearId])}
                  fill="rgba(139,92,246,0.06)" stroke="#8b5cf6" dash="7 5" />
              )}
              <Paper b={gearPaper(gear)} fill={gear.soft} stroke={gear.accent} />
            </g>

            {/* 底图 */}
            {layers.template && (
              <g>
                {BASE_STROKES.map((s) => (
                  <path key={s.id} d={pathD(s.points)} fill="none" stroke="#334155" strokeWidth={1.9}
                    strokeLinecap="round" strokeLinejoin="round" opacity={0.92} />
                ))}
              </g>
            )}

            {/* 旧稿 */}
            {layers.oldDraft && oldDraft && (
              <g>
                {oldDraft.strokes.map((s) => (
                  <StrokeShape key={`old-in-${s.id}`} stroke={s} space="t" color="#94a3b8" width={1.7}
                    dash="5 4" opacity={0.85} />
                ))}
                {oldDraft.strokes.map((s) => (
                  <StrokeShape key={`old-out-${s.id}`} stroke={s} space="q" color="#7c3aed" width={2.3} opacity={0.8} />
                ))}
              </g>
            )}

            {/* 当前原笔迹 */}
            {layers.input && currentStrokes.map((s) => (
              <StrokeShape key={`cur-in-${s.id}`} stroke={s} space="t" color="#2563eb" width={2.1} />
            ))}

            {/* 当前出图笔迹 */}
            {layers.output && currentStrokes.map((s) => (
              <StrokeShape key={`cur-out-${s.id}`} stroke={s} space="q" color="#dc2626" width={2.2} />
            ))}

            {/* 测量标注 */}
            {layers.measure && selectedPairMeasure && (
              <g>
                <DimensionLine a={selectedPairMeasure.a.p} b={selectedPairMeasure.b.p}
                  text={`输入 ${fmt(selectedPairMeasure.dIn)} mm`} color="#0f766e" />
                <DimensionLine a={selectedPairMeasure.qa} b={selectedPairMeasure.qb}
                  text={`输出 ${fmt(selectedPairMeasure.dOut)} mm ｜ 比值 ${selectedPairMeasure.ratio.toFixed(2)}`}
                  color="#dc2626" offset={20} />
              </g>
            )}

            {/* 可达边界环 */}
            {layers.reach && (
              <g pointerEvents="none">
                <circle cx={O.x} cy={O.y} r={config.reach.max} fill="none" stroke="#16a34a"
                  strokeWidth={1.3} strokeDasharray="7 6" opacity={0.55} />
                {config.reach.min > 1 && (
                  <circle cx={O.x} cy={O.y} r={config.reach.min} fill="none" stroke="#ea580c"
                    strokeWidth={1.3} strokeDasharray="3 5" opacity={0.55} />
                )}
                <text x={O.x} y={O.y - config.reach.max - 7} textAnchor="middle" fontSize={10.5}
                  fontWeight={700} fill="#15803d" stroke="#f6f1e4" strokeWidth={3} paintOrder="stroke">
                  可达外边界 R={fmt(config.reach.max, 0)}mm
                </text>
                {config.reach.min > 1 && (
                  <text x={O.x - config.reach.min - 8} y={O.y + 4} textAnchor="end" fontSize={10.5}
                    fontWeight={700} fill="#c2410c" stroke="#f6f1e4" strokeWidth={3} paintOrder="stroke">
                    内边界 R={fmt(config.reach.min, 0)}mm
                  </text>
                )}
              </g>
            )}

            {/* O-T-Q 共线射线 */}
            <line x1={O.x} y1={O.y} x2={Q.x} y2={Q.y} stroke="#a8a29e" strokeWidth={1.1}
              strokeDasharray="3 5" opacity={0.7} pointerEvents="none" />

            {/* 另一姿态虚影 */}
            {altConfig && layers.ghostBranch && (
              <g pointerEvents="none" opacity={0.8}>
                {rod(altConfig.O.x, altConfig.O.y, altConfig.A.x, altConfig.A.y, 'alt-r1')}
                <line x1={altConfig.A.x} y1={altConfig.A.y} x2={altConfig.B.x} y2={altConfig.B.y}
                  stroke="#64748b" strokeWidth={4} strokeDasharray="8 6" strokeLinecap="round" />
                <line x1={altConfig.C.x} y1={altConfig.C.y} x2={altConfig.B.x} y2={altConfig.B.y}
                  stroke="#64748b" strokeWidth={4} strokeDasharray="8 6" strokeLinecap="round" />
                <line x1={altConfig.C.x} y1={altConfig.C.y} x2={altConfig.O.x} y2={altConfig.O.y}
                  stroke="#64748b" strokeWidth={4} strokeDasharray="8 6" strokeLinecap="round" />
                {[altConfig.A, altConfig.B, altConfig.C].map((p, i) => (
                  <circle key={`alt-j${i}`} cx={p.x} cy={p.y} r={5.5} fill="#f8fafc" stroke="#64748b" strokeWidth={2} strokeDasharray="3 2" />
                ))}
                <text x={altConfig.T.x + 10} y={altConfig.T.y + 18} fontSize={10.5} fontWeight={700} fill="#64748b"
                  stroke="#f6f1e4" strokeWidth={3} paintOrder="stroke">另一姿态（虚影）</text>
              </g>
            )}

            {/* 换档瞬间旧接点虚影 */}
            {shiftPrevConfig && prevGear && (
              <g pointerEvents="none">
                {[shiftPrevConfig.A, shiftPrevConfig.B, shiftPrevConfig.C].map((p, i) => (
                  <circle key={`shift-old-j${i}`} cx={p.x} cy={p.y} r={6} fill="#f5f5f4"
                    stroke="#78716c" strokeWidth={2} strokeDasharray="3 3" opacity={0.9} />
                ))}
                <line x1={shiftPrevConfig.C.x} y1={shiftPrevConfig.C.y} x2={C.x} y2={C.y}
                  stroke="#b45309" strokeWidth={2} strokeDasharray="5 4" markerEnd="url(#arrow-amber)" />
                <text x={(shiftPrevConfig.C.x + C.x) / 2} y={(shiftPrevConfig.C.y + C.y) / 2 - 8}
                  textAnchor="middle" fontSize={11} fontWeight={800} fill="#92400e"
                  stroke="#fffbeb" strokeWidth={4} paintOrder="stroke">
                  换挡接点移位：{prevGear.hole} → {gear.hole}
                </text>
                <text x={shiftPrevConfig.C.x - 8} y={shiftPrevConfig.C.y + 20} textAnchor="end"
                  fontSize={10} fontWeight={700} fill="#78716c"
                  stroke="#f6f1e4" strokeWidth={3} paintOrder="stroke">旧孔位</text>
              </g>
            )}

            {/* 四根杆（按本档长度） */}
            {layers.mechanism && (
              <g>
                {rod(O.x, O.y, A.x, A.y, 'rod1')}
                {rod(A.x, A.y, B.x, B.y, 'rod2')}
                {rod(C.x, C.y, B.x, B.y, 'rod3')}
                {rod(C.x, C.y, O.x, O.y, 'rod4')}
                <RodTag p={mid(O, A)} text={`杆1 ${gear.L}`} />
                <RodTag p={mid(A, B)} text={`杆2 ${gear.l}`} />
                <RodTag p={mid(C, B)} text={`杆3 ${gear.L}`} />
                <RodTag p={mid(C, O)} text={`杆4 ${gear.l}`} />
              </g>
            )}

            {/* 边界留下的标记 */}
            <g>
              {boundaryMarks.map((m) => (
                <g key={m.id}>
                  <line x1={m.desired.x} y1={m.desired.y} x2={m.actual.x} y2={m.actual.y}
                    stroke="#f59e0b" strokeWidth={1.2} strokeDasharray="3 3" opacity={0.9} />
                  <circle cx={m.actual.x} cy={m.actual.y} r={4} fill="#f59e0b" stroke="#ffffff" strokeWidth={1.4} />
                  <g transform={`translate(${m.desired.x} ${m.desired.y})`}>
                    <circle r={9} fill="none" stroke="#f59e0b" strokeWidth={1.4} strokeDasharray="2.5 2.5" />
                    <line x1={-6} y1={0} x2={6} y2={0} stroke="#d97706" strokeWidth={2} />
                    <line x1={0} y1={-6} x2={0} y2={6} stroke="#d97706" strokeWidth={2} />
                  </g>
                  <title>{`越界目标 (${fmt(m.desired.x)}, ${fmt(m.desired.y)}) → 实际够到 (${fmt(m.actual.x)}, ${fmt(m.actual.y)})`}</title>
                </g>
              ))}
              {dragging && config.clamped && (
                <g pointerEvents="none">
                  <line x1={config.raw.x} y1={config.raw.y} x2={T.x} y2={T.y}
                    stroke="#f59e0b" strokeWidth={1.6} strokeDasharray="6 4" />
                  <g transform={`translate(${config.raw.x} ${config.raw.y})`}>
                    <circle r={10} fill="#f59e0b" fillOpacity={0.12} stroke="#d97706" strokeWidth={1.8} />
                    <line x1={-7} y1={0} x2={7} y2={0} stroke="#b45309" strokeWidth={2.2} />
                    <line x1={0} y1={-7} x2={0} y2={7} stroke="#b45309" strokeWidth={2.2} />
                  </g>
                  <text x={config.raw.x + 12} y={config.raw.y - 10} fontSize={11} fontWeight={800} fill="#b45309"
                    stroke="#fffbeb" strokeWidth={3.5} paintOrder="stroke">鼠标想去的位置（够不到）</text>
                </g>
              )}
            </g>

            {/* 接点 */}
            {layers.mechanism && (
              <g>
                {/* 固定点 O 底座 */}
                <g transform={`translate(${O.x} ${O.y})`}>
                  <rect x={-16} y={5} width={32} height={9} rx={2.5} fill="#475569" />
                  <line x1={-12} y1={14} x2={-19} y2={21} stroke="#94a3b8" strokeWidth={1.6} />
                  <line x1={-4} y1={14} x2={-11} y2={21} stroke="#94a3b8" strokeWidth={1.6} />
                  <line x1={4} y1={14} x2={-3} y2={21} stroke="#94a3b8" strokeWidth={1.6} />
                  <line x1={12} y1={14} x2={5} y2={21} stroke="#94a3b8" strokeWidth={1.6} />
                  <circle r={7.5} fill="#1f2937" stroke="#0f172a" strokeWidth={2} />
                  <circle r={2.4} fill="#e2e8f0" />
                </g>
                <text x={O.x} y={O.y + 36} textAnchor="middle" fontSize={12} fontWeight={800} fill="#1f2937"
                  stroke="#f6f1e4" strokeWidth={4} paintOrder="stroke">固定点 O</text>

                {([
                  { p: A, name: '接点 A', accent: '#7c2d12' },
                  { p: B, name: '接点 B', accent: '#7c2d12' },
                ]).map((j) => (
                  <g key={j.name}>
                    <circle cx={j.p.x} cy={j.p.y} r={7} fill="#fff7ed" stroke={j.accent} strokeWidth={3} />
                    <circle cx={j.p.x} cy={j.p.y} r={2.6} fill={j.accent} />
                    <text x={j.p.x + (j.p.x >= O.x ? 12 : -12)} y={j.p.y - 10}
                      textAnchor={j.p.x >= O.x ? 'start' : 'end'} fontSize={11.5} fontWeight={800} fill={j.accent}
                      stroke="#f6f1e4" strokeWidth={3.5} paintOrder="stroke">{j.name}</text>
                  </g>
                ))}

                {/* 换挡接点 C */}
                <g>
                  <circle cx={C.x} cy={C.y} r={12} fill={gear.accent} opacity={0.16}>
                    <animate attributeName="r" values="9;16;9" dur="1.8s" repeatCount="indefinite" />
                    <animate attributeName="opacity" values="0.28;0.05;0.28" dur="1.8s" repeatCount="indefinite" />
                  </circle>
                  <circle cx={C.x} cy={C.y} r={7.5} fill="#ffffff" stroke={gear.accent} strokeWidth={3.2} />
                  <circle cx={C.x} cy={C.y} r={2.8} fill={gear.accent} />
                  <text x={C.x + (C.x >= O.x ? 13 : -13)} y={C.y - 12}
                    textAnchor={C.x >= O.x ? 'start' : 'end'} fontSize={12} fontWeight={900} fill={gear.accent}
                    stroke="#f6f1e4" strokeWidth={4} paintOrder="stroke">
                    换挡接点 C · {gear.hole}
                  </text>
                </g>
              </g>
            )}

            {/* 采样点（台面视图也可点选核对） */}
            {layers.template && (
              <SampleMarkers selectedIds={selectedSampleIds} showLabels={false} k={gear.k} />
            )}

            {/* 两支笔 */}
            <g pointerEvents="none">
              <g transform={`translate(${T.x} ${T.y})`}>
                <circle r={13} fill="#2563eb" opacity={0.14} />
                {!penDown && <circle r={15.5} fill="none" stroke="#64748b" strokeWidth={1.6} strokeDasharray="3 3" />}
                <path d="M -2.2 -9 L 2.2 -9 L 0 -15 Z" fill="#1d4ed8" />
                <circle r={7.5} fill="#ffffff" stroke="#2563eb" strokeWidth={2.8} />
                <text y={3.6} textAnchor="middle" fontSize={10} fontWeight={900} fill="#1d4ed8">T</text>
              </g>
              <text x={T.x} y={Math.max(T.y - 22, -316)} textAnchor="middle" fontSize={12} fontWeight={900}
                fill="#1d4ed8" stroke="#f6f1e4" strokeWidth={4} paintOrder="stroke">临摹笔 T{penDown ? '' : '（抬笔）'}</text>

              <g transform={`translate(${Q.x} ${Q.y})`}>
                <circle r={13} fill="#dc2626" opacity={0.14} />
                <path d="M -2.2 -9 L 2.2 -9 L 0 -15 Z" fill="#b91c1c" />
                <circle r={7.5} fill="#ffffff" stroke="#dc2626" strokeWidth={2.8} />
                <text y={3.6} textAnchor="middle" fontSize={10} fontWeight={900} fill="#b91c1c">Q</text>
              </g>
              <text x={Q.x} y={Math.max(Q.y - 22, -316)} textAnchor="middle" fontSize={12} fontWeight={900}
                fill="#b91c1c" stroke="#f6f1e4" strokeWidth={4} paintOrder="stroke">出图笔 Q · ×{gear.k.toFixed(2)}</text>
            </g>

            {/* 纸张标签（最上层胶囊） */}
            <PaperTag at={{ x: TEMPLATE_PAPER.minX + TEMPLATE_PAPER.w / 2, y: TEMPLATE_PAPER.minY - 8 }}
              text="原稿纸" color="#57534e" />
            <PaperTag at={{ x: gearPaper(gear).minX + gearPaper(gear).w / 2, y: gearPaper(gear).minY - 8 }}
              text={`出图纸 ×${gear.k.toFixed(2)}`} color={gear.accent} />
            {layers.oldDraft && oldDraft && oldPaperBounds && (
              <PaperTag at={{ x: oldPaperBounds.minX + oldPaperBounds.w / 2, y: oldPaperBounds.minY - 8 }}
                text={`旧稿纸 ×${oldDraft.k}`} color="#6d28d9" />
            )}

            {/* 台面比例尺（世界坐标 50mm） */}
            <g transform="translate(-330 300)" pointerEvents="none">
              <rect x={-8} y={-20} width={108} height={30} rx={4} fill="#ffffff" opacity={0.82} stroke="#e2e8f0" />
              <line x1={0} y1={0} x2={50} y2={0} stroke="#334155" strokeWidth={2} />
              <line x1={0} y1={-5} x2={0} y2={5} stroke="#334155" strokeWidth={2} />
              <line x1={50} y1={-5} x2={50} y2={5} stroke="#334155" strokeWidth={2} />
              <text x={25} y={-8} textAnchor="middle" fontSize={10} fontWeight={700} fill="#334155">50 mm</text>
              <text x={58} y={3.5} fontSize={9.5} fill="#78716c">台面坐标比例尺</text>
            </g>
          </>
        ) : (
          /* ---------- 聚焦视图：原笔迹 / 出图笔迹 ---------- */
          <>
            <rect x={vbBounds.minX - 40} y={vbBounds.minY - 40} width={vbBounds.w + 80} height={vbBounds.h + 80} fill="#ffffff" />
            <Grid b={vbBounds} labels />
            {view === 'input' ? (
              <>
                {layers.template && BASE_STROKES.map((s) => (
                  <path key={`f-${s.id}`} d={pathD(s.points)} fill="none" stroke="#334155" strokeWidth={2.2}
                    strokeLinecap="round" strokeLinejoin="round" />
                ))}
                {layers.oldDraft && oldDraft && oldDraft.strokes.map((s) => (
                  <StrokeShape key={`f-oldin-${s.id}`} stroke={s} space="t" color="#94a3b8" width={2} dash="6 5" />
                ))}
                {layers.input && currentStrokes.map((s) => (
                  <StrokeShape key={`f-curin-${s.id}`} stroke={s} space="t" color="#2563eb" width={2.6} />
                ))}
                {layers.measure && selectedPairMeasure && (
                  <DimensionLine a={selectedPairMeasure.a.p} b={selectedPairMeasure.b.p}
                    text={`输入 ${fmt(selectedPairMeasure.dIn, 2)} mm`} color="#0f766e" offset={20} />
                )}
                {layers.template && (
                  <SampleMarkers selectedIds={selectedSampleIds} showLabels k={gear.k} space="t" counterparts={false} />
                )}
              </>
            ) : (
              <>
                {outputTarget === 'current'
                  ? currentStrokes.map((s) => (
                    <StrokeShape key={`f-out-${s.id}`} stroke={s} space="q" color="#dc2626" width={2.8} />
                  ))
                  : oldDraft?.strokes.map((s) => (
                    <StrokeShape key={`f-oldout-${s.id}`} stroke={s} space="q" color="#7c3aed" width={2.8} />
                  ))}
                {layers.measure && selectedPairMeasure && (
                  <DimensionLine a={selectedPairMeasure.qa} b={selectedPairMeasure.qb}
                    text={`输出 ${fmt(selectedPairMeasure.dOut, 2)} mm ｜ 比值 ${selectedPairMeasure.ratio.toFixed(3)}`}
                    color="#dc2626" offset={22} />
                )}
                <SampleMarkers selectedIds={selectedSampleIds} showLabels k={focusK} space="q" labelMode="selected" />
              </>
            )}
          </>
        )}
      </svg>

      {/* 视图内浮层提示 */}
      <div className="stage-overlay">
        <div className="overlay-chip">
          {view === 'table' && '台面全景：按住并拖动任意位置移动临摹笔 T'}
          {view === 'input' && '原笔迹视图：点击底图上的采样点（方块为折角顶点）核对对应出图点'}
          {view === 'output' && `出图笔迹视图：正在查看${outputTarget === 'current' ? '当前新稿' : '存档旧稿'}，坐标单位 mm`}
        </div>
        <div className="overlay-legend">
          <span><i className="dot" style={{ background: '#334155' }} />底图</span>
          <span><i className="dot" style={{ background: '#2563eb' }} />原笔迹</span>
          <span><i className="dot" style={{ background: '#dc2626' }} />出图</span>
          {oldDraft && <span><i className="dot" style={{ background: '#7c3aed' }} />旧稿</span>}
          <span><i className="dot" style={{ background: '#f59e0b' }} />越界目标</span>
        </div>
      </div>
    </div>
  );
}
