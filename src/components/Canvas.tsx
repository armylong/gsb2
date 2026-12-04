// 带刻度的正视图 SVG 画布：画框、背面接线点、墙面支点、重心、挂线与受力方向。
// 所有坐标直接使用世界坐标（练习单位 u），viewBox = 0 0 160 120。
import { useRef } from 'react';
import {
  comWorld,
  frameCorners,
  lerp,
  snap,
  worldToFrameLocal,
} from '../physics/geometry';
import type {
  Analysis,
  CaseState,
  GhostPose,
  LegId,
  PivotKey,
  Vec,
} from '../physics/types';
import { COLORS } from './controls';

const VB_W = 160;
const VB_H = 120;

interface DragState {
  kind: 'pivot' | 'com' | 'frame' | 'rotate';
  key?: PivotKey;
  pointerId: number;
  start?: Vec;
  startCenter?: Vec;
  startPolar?: number;
  startAngle?: number;
}

function DirectionArrow(props: { x: number; y: number; angleDeg: number; color: string; size?: number }) {
  const { x, y, angleDeg, color, size = 2.7 } = props;
  const a = (angleDeg * Math.PI) / 180;
  const dx = Math.cos(a);
  const dy = Math.sin(a);
  const tip = { x: x + dx * size * 0.95, y: y + dy * size * 0.95 };
  const back = { x: x - dx * size * 0.75, y: y - dy * size * 0.75 };
  const px = -dy;
  const py = dx;
  const w = size * 0.52;
  return (
    <polygon
      points={`${tip.x},${tip.y} ${back.x + px * w},${back.y + py * w} ${back.x - px * w},${back.y - py * w}`}
      fill={color}
    />
  );
}

function haloText(props: {
  x: number;
  y: number;
  text: string;
  size?: number;
  fill?: string;
  anchor?: 'start' | 'middle' | 'end';
  weight?: number | string;
}) {
  const { x, y, text, size = 2.8, fill = COLORS.ink, anchor = 'middle', weight = 700 } = props;
  return (
    <text
      x={x}
      y={y}
      fontSize={size}
      fontWeight={weight}
      fill={fill}
      textAnchor={anchor}
      dominantBaseline="central"
      style={{ paintOrder: 'stroke' }}
      stroke={COLORS.surface}
      strokeWidth={1.05}
      strokeLinejoin="round"
    >
      {text}
    </text>
  );
}

const VERDICT_META: Record<Analysis['verdict'], { text: string; cls: string }> = {
  balanced: { text: '框能停在当前角度', cls: 'balanced' },
  marginal: { text: '接近平衡（可找平）', cls: 'marginal' },
  unbalanced: { text: '框不能停在当前角度', cls: 'unbalanced' },
  invalid: { text: '配置无效 · 平衡读数失效', cls: 'invalid' },
};

export interface CanvasProps {
  state: CaseState;
  analysis: Analysis;
  ghost: GhostPose | null;
  selectedLeg: LegId | null;
  onSelectLeg: (id: LegId | null) => void;
  onMovePivot: (key: PivotKey, p: Vec) => void;
  onMoveCom: (local: Vec) => void;
  onMoveFrame: (center: Vec) => void;
  onSetAngle: (deg: number) => void;
}

export default function Canvas(props: CanvasProps) {
  const { state, analysis, ghost, selectedLeg } = props;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const f = state.frame;

  const toWorld = (e: React.PointerEvent): Vec | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    return { x: pt.x, y: pt.y };
  };

  const beginDrag = (d: Omit<DragState, 'pointerId'>) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const w = toWorld(e);
    if (!w) return;
    const drag: DragState = { ...d, pointerId: e.pointerId, start: w };
    if (d.kind === 'frame') drag.startCenter = { ...f.center };
    if (d.kind === 'rotate') {
      drag.startPolar = (Math.atan2(w.y - f.center.y, w.x - f.center.x) * 180) / Math.PI;
      drag.startAngle = f.angleDeg;
    }
    dragRef.current = drag;
    try {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
    } catch {
      /* 某些环境不支持捕获，窗口事件仍可兜底 */
    }
  };

  const handleMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const w = toWorld(e);
    if (!w) return;
    const stepSnap = !e.shiftKey;
    if (d.kind === 'pivot' && d.key) {
      props.onMovePivot(d.key, {
        x: snap(w.x, 0.5, stepSnap),
        y: snap(w.y, 0.5, stepSnap),
      });
    } else if (d.kind === 'com') {
      const local = worldToFrameLocal(f, w);
      props.onMoveCom({ x: snap(local.x, 0.5, stepSnap), y: snap(local.y, 0.5, stepSnap) });
    } else if (d.kind === 'frame' && d.start && d.startCenter) {
      props.onMoveFrame({
        x: snap(d.startCenter.x + w.x - d.start.x, 0.5, stepSnap),
        y: snap(d.startCenter.y + w.y - d.start.y, 0.5, stepSnap),
      });
    } else if (d.kind === 'rotate' && d.startPolar !== undefined && d.startAngle !== undefined) {
      const polar = (Math.atan2(w.y - f.center.y, w.x - f.center.x) * 180) / Math.PI;
      let delta = polar - d.startPolar;
      while (delta > 180) delta -= 360;
      while (delta < -180) delta += 360;
      props.onSetAngle(snap(d.startAngle + delta, 0.5, stepSnap));
    }
  };

  const endDrag = () => {
    dragRef.current = null;
  };

  const verdict = VERDICT_META[analysis.verdict];
  const angleLabel = `θ=${f.angleDeg >= 0 ? '+' : ''}${f.angleDeg.toFixed(1)}°`;
  const suggestLabel =
    analysis.suggestedAngleDeg !== null &&
    (analysis.verdict === 'unbalanced' || analysis.verdict === 'marginal')
      ? ` 找平≈${analysis.suggestedAngleDeg >= 0 ? '+' : ''}${analysis.suggestedAngleDeg.toFixed(1)}°`
      : '';

  // 残影几何
  const ghostFrame = ghost
    ? { ...f, center: ghost.center, angleDeg: ghost.angleDeg, comOffset: ghost.comOffset }
    : null;
  const ghostCorners = ghostFrame ? frameCorners(ghostFrame) : [];
  const ghostCom = ghostFrame ? comWorld(ghostFrame) : null;

  const legColor = (id: LegId) => (id === 'L' ? COLORS.legL : COLORS.legR);
  const legName = (id: LegId) => (id === 'L' ? '左' : '右');

  const xTicks = Array.from({ length: VB_W / 2 + 1 }, (_, i) => i * 2);
  const yTicks = Array.from({ length: VB_H / 2 + 1 }, (_, i) => i * 2);
  const xMajors = Array.from({ length: VB_W / 10 + 1 }, (_, i) => i * 10);
  const yMajors = Array.from({ length: VB_H / 10 + 1 }, (_, i) => i * 10);

  return (
    <div className="canvas-stage">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${VB_W} ${VB_H}`}
        role="img"
        aria-label="挂框正视图：带刻度坐标、画框、接线点、支点、重心与挂线"
        onPointerMove={handleMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClick={() => props.onSelectLeg(null)}
      >
        <defs>
          <linearGradient id="artSky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#cfe3ff" />
            <stop offset="100%" stopColor="#fdf3d8" />
          </linearGradient>
          <clipPath id="artClip">
            <rect x={-f.width / 2 + 6} y={-f.height / 2 + 6} width={f.width - 12} height={f.height - 12} />
          </clipPath>
        </defs>

        {/* 纸面 + 刻度网格 */}
        <rect x={0} y={0} width={VB_W} height={VB_H} fill={COLORS.surface} />
        {xTicks.map((x) => (
          <line key={`gx${x}`} x1={x} y1={0} x2={x} y2={VB_H} stroke={x % 10 === 0 ? COLORS.grid : COLORS.gridMinor} strokeWidth={x % 10 === 0 ? 0.22 : 0.11} />
        ))}
        {yTicks.map((y) => (
          <line key={`gy${y}`} x1={0} y1={y} x2={VB_W} y2={y} stroke={y % 10 === 0 ? COLORS.grid : COLORS.gridMinor} strokeWidth={y % 10 === 0 ? 0.22 : 0.11} />
        ))}

        {/* 顶部 / 左侧刻度尺 */}
        {xMajors.map((x) => {
          const edge = x === VB_W;
          return (
            <g key={`rx${x}`}>
              <line x1={x} y1={0} x2={x} y2={2} stroke="#a8a29e" strokeWidth={0.3} />
              {haloText({ x: edge ? VB_W - 1.4 : x, y: 4.6, text: String(x), size: 2.7, fill: '#8a8578', weight: 500, anchor: edge ? 'end' : 'middle' })}
            </g>
          );
        })}
        {yMajors.filter((y) => y > 0 && y < VB_H).map((y) => (
          <g key={`ry${y}`}>
            <line x1={0} y1={y} x2={2} y2={y} stroke="#a8a29e" strokeWidth={0.3} />
            {haloText({ x: 3.4, y, text: String(y), size: 2.7, fill: '#8a8578', weight: 500, anchor: 'start' })}
          </g>
        ))}
        {haloText({ x: VB_W - 2, y: VB_H - 2.4, text: 'x / 练习单位 u →', size: 2.6, fill: '#a39c8c', weight: 500, anchor: 'end' })}
        {haloText({ x: 3.2, y: VB_H - 3.2, text: 'y ↓ u', size: 2.6, fill: '#a39c8c', weight: 500, anchor: 'start' })}
        <rect x={0.25} y={0.25} width={VB_W - 0.5} height={VB_H - 0.5} fill="none" stroke="#d6d0c2" strokeWidth={0.5} />

        {/* 支点水平有效范围 */}
        {analysis.rangeMaxX - analysis.rangeMinX > 0.01 ? (
          <rect
            x={analysis.rangeMinX}
            y={0}
            width={analysis.rangeMaxX - analysis.rangeMinX}
            height={VB_H}
            fill={analysis.comInRange ? '#1baf7a' : '#e34948'}
            opacity={0.07}
          />
        ) : (
          <line
            x1={analysis.rangeMinX}
            y1={0}
            x2={analysis.rangeMinX}
            y2={VB_H}
            stroke={analysis.comInRange ? '#1baf7a' : '#e34948'}
            strokeWidth={0.3}
            strokeDasharray="2 1.6"
            opacity={0.55}
          />
        )}
        <line x1={analysis.rangeMinX} y1={0} x2={analysis.rangeMinX} y2={VB_H} stroke={analysis.comInRange ? '#1baf7a' : '#e34948'} strokeWidth={0.25} strokeDasharray="1.6 1.2" opacity={0.5} />
        {analysis.rangeMaxX !== analysis.rangeMinX && (
          <line x1={analysis.rangeMaxX} y1={0} x2={analysis.rangeMaxX} y2={VB_H} stroke={analysis.comInRange ? '#1baf7a' : '#e34948'} strokeWidth={0.25} strokeDasharray="1.6 1.2" opacity={0.5} />
        )}
        {haloText({
          x: (analysis.rangeMinX + analysis.rangeMaxX) / 2,
          y: 10.6,
          text: analysis.mode === 'single'
            ? `支点有效范围：P.x=${analysis.rangeMinX.toFixed(1)}`
            : `支点有效范围 [${analysis.rangeMinX.toFixed(0)}, ${analysis.rangeMaxX.toFixed(0)}]`,
          size: 2.7,
          fill: analysis.comInRange ? COLORS.good : COLORS.bad,
        })}

        {/* 调整前残影 */}
        {ghostFrame && ghostCom && (
          <g>
            <polygon
              points={ghostCorners.map((p) => `${p.x},${p.y}`).join(' ')}
              fill={COLORS.ghost}
              fillOpacity={0.07}
              stroke={COLORS.ghost}
              strokeWidth={0.45}
              strokeDasharray="1.8 1.2"
            />
            <g transform={`translate(${ghostCom.x} ${ghostCom.y})`}>
              <polygon points="0,-2.4 2.4,0 0,2.4 -2.4,0" fill="none" stroke={COLORS.ghost} strokeWidth={0.6} strokeDasharray="1 0.8" />
            </g>
          </g>
        )}

        {/* 画框（框体局部坐标） */}
        <g
          transform={`translate(${f.center.x} ${f.center.y}) rotate(${f.angleDeg})`}
          onPointerDown={beginDrag({ kind: 'frame' })}
          style={{ cursor: 'grab' }}
        >
          <rect x={-f.width / 2} y={-f.height / 2} width={f.width} height={f.height} rx={1.4} fill={COLORS.frameWood} stroke={COLORS.frameStroke} strokeWidth={1.3} />
          <rect x={-f.width / 2 + 1.7} y={-f.height / 2 + 1.7} width={f.width - 3.4} height={f.height - 3.4} rx={0.8} fill="none" stroke="#c2a878" strokeWidth={0.5} />
          <rect x={-f.width / 2 + 3.6} y={-f.height / 2 + 3.6} width={f.width - 7.2} height={f.height - 7.2} fill={COLORS.mat} stroke="#d8c9a8" strokeWidth={0.35} />
          <rect x={-f.width / 2 + 6} y={-f.height / 2 + 6} width={f.width - 12} height={f.height - 12} fill="url(#artSky)" stroke="#b9a678" strokeWidth={0.3} />
          <g clipPath="url(#artClip)">
            <circle cx={f.width * 0.16} cy={-f.height * 0.12} r={4.4} fill="#f59e0b" opacity={0.85} />
            <polygon
              points={`${-f.width / 2 + 6},${f.height / 2 - 6} ${-f.width * 0.12},${-f.height * 0.02} ${f.width * 0.22},${f.height / 2 - 6}`}
              fill="#8aa6c0"
            />
            <polygon
              points={`${-f.width / 2 + 6},${f.height / 2 - 6} ${-f.width * 0.3},${f.height * 0.12} ${f.width * 0.05},${f.height / 2 - 6}`}
              fill="#5f7f9e"
            />
            <polygon
              points={`${-f.width * 0.05},${f.height / 2 - 6} ${f.width * 0.3},${f.height * 0.05} ${f.width / 2 - 6},${f.height / 2 - 6}`}
              fill="#47647f"
            />
          </g>

          {/* 背面两个接线点 A / B（透视标出） */}
          {(['L', 'R'] as LegId[]).map((id) => {
            const local = id === 'L'
              ? { x: -f.width / 2 + f.anchorInsetX, y: -f.height / 2 + f.anchorInsetTop }
              : { x: f.width / 2 - f.anchorInsetX, y: -f.height / 2 + f.anchorInsetTop };
            return (
              <g key={`anchor-${id}`} transform={`translate(${local.x} ${local.y})`} pointerEvents="none">
                <circle r={1.75} fill="#ffffff" stroke="#1e40af" strokeWidth={0.7} />
                <circle r={0.55} fill="#1e40af" />
                {haloText({ x: 0, y: -3.1, text: id === 'L' ? 'A' : 'B', size: 3.1, fill: '#1e3a8a' })}
              </g>
            );
          })}

          {/* 重心 G（可拖） */}
          <g
            transform={`translate(${f.comOffset.x} ${f.comOffset.y})`}
            onPointerDown={beginDrag({ kind: 'com' })}
            style={{ cursor: 'move' }}
          >
            <circle r={5.2} fill="transparent" />
            <circle r={2.2} fill="none" stroke={COLORS.com} strokeWidth={0.7} />
            <line x1={-3.1} y1={0} x2={3.1} y2={0} stroke={COLORS.com} strokeWidth={0.6} />
            <line x1={0} y1={-3.1} x2={0} y2={3.1} stroke={COLORS.com} strokeWidth={0.6} />
            <circle r={0.55} fill={COLORS.com} />
            {haloText({ x: 3.4, y: -2.6, text: '重心 G', size: 3, fill: COLORS.com, anchor: 'start' })}
          </g>

          {/* 转角手柄 */}
          <g
            transform={`translate(0 ${-f.height / 2 - 7.6})`}
            onPointerDown={beginDrag({ kind: 'rotate' })}
            style={{ cursor: 'grab' }}
          >
            <line x1={0} y1={7.6} x2={0} y2={2.8} stroke="#94a3b8" strokeWidth={0.35} />
            <circle r={4.4} fill="transparent" />
            <circle r={2.35} fill="#ffffff" stroke="#475569" strokeWidth={0.7} />
            {haloText({ x: 0, y: 0.1, text: '↻', size: 3.6, fill: '#475569', weight: 700 })}
          </g>
        </g>

        {/* 挂线层 */}
        {(['L', 'R'] as LegId[]).map((id) => {
          const leg = analysis.legs[id];
          const color = legColor(id);
          const selected = selectedLeg === id;
          const dirAngle = (Math.atan2(leg.dir.y, leg.dir.x) * 180) / Math.PI;
          const mid = lerp(leg.anchor, leg.support, 0.5);
          const perp = { x: -leg.dir.y, y: leg.dir.x };
          const labelPos = { x: mid.x + perp.x * 3.4, y: mid.y + perp.y * 3.4 };
          const chipText =
            leg.engaged && leg.tension !== null && analysis.readingsValid
              ? `T${id} = ${leg.tension.toFixed(2)}`
              : leg.reach === 'short'
                ? `${legName(id)}段未绷`
                : `${legName(id)}段`;
          return (
            <g
              key={`wire-${id}`}
              onClick={(e) => {
                e.stopPropagation();
                props.onSelectLeg(selected ? null : id);
              }}
              style={{ cursor: 'pointer' }}
            >
              {/* 加宽的透明命中区（整条锚点-支点弦，含缺口） */}
              <line x1={leg.anchor.x} y1={leg.anchor.y} x2={leg.support.x} y2={leg.support.y} stroke="transparent" strokeWidth={5} />
              {leg.reach === 'taut' ? (
                <>
                  {selected && (
                    <line x1={leg.anchor.x} y1={leg.anchor.y} x2={leg.support.x} y2={leg.support.y} stroke={color} strokeWidth={1.9} opacity={0.18} strokeLinecap="round" />
                  )}
                  <line
                    x1={leg.anchor.x}
                    y1={leg.anchor.y}
                    x2={leg.support.x}
                    y2={leg.support.y}
                    stroke={color}
                    strokeWidth={selected ? 0.95 : 0.6}
                    strokeLinecap="round"
                  />
                  <DirectionArrow x={mid.x} y={mid.y} angleDeg={dirAngle} color={color} size={2.8} />
                  {haloText({ x: labelPos.x, y: labelPos.y, text: chipText, size: 2.8, fill: COLORS.ink })}
                </>
              ) : (
                <>
                  <line
                    x1={leg.anchor.x}
                    y1={leg.anchor.y}
                    x2={leg.stubEnd.x}
                    y2={leg.stubEnd.y}
                    stroke={color}
                    strokeWidth={0.6}
                    strokeLinecap="round"
                  />
                  <circle cx={leg.stubEnd.x} cy={leg.stubEnd.y} r={0.75} fill={color} />
                  <DirectionArrow x={lerp(leg.anchor, leg.stubEnd, 0.62).x} y={lerp(leg.anchor, leg.stubEnd, 0.62).y} angleDeg={dirAngle} color={color} size={2.2} />
                  <line
                    x1={leg.stubEnd.x}
                    y1={leg.stubEnd.y}
                    x2={leg.support.x}
                    y2={leg.support.y}
                    stroke={COLORS.bad}
                    strokeWidth={0.38}
                    strokeDasharray="1.3 1.1"
                  />
                  {haloText({
                    x: lerp(leg.stubEnd, leg.support, 0.5).x + perp.x * 1.6,
                    y: lerp(leg.stubEnd, leg.support, 0.5).y + perp.y * 1.6,
                    text: `缺 ${leg.gap.toFixed(1)}u`,
                    size: 2.6,
                    fill: COLORS.bad,
                  })}
                  {haloText({ x: labelPos.x, y: labelPos.y, text: chipText, size: 2.7, fill: COLORS.bad })}
                </>
              )}
            </g>
          );
        })}

        {/* 交叉标记 */}
        {analysis.crossPoint && (
          <g transform={`translate(${analysis.crossPoint.x} ${analysis.crossPoint.y})`} pointerEvents="none">
            <circle r={2.8} fill="none" stroke={COLORS.bad} strokeWidth={0.4} strokeDasharray="1 0.9" />
            <line x1={-1.7} y1={-1.7} x2={1.7} y2={1.7} stroke={COLORS.bad} strokeWidth={0.65} />
            <line x1={-1.7} y1={1.7} x2={1.7} y2={-1.7} stroke={COLORS.bad} strokeWidth={0.65} />
            {haloText({ x: 0, y: -4.4, text: '挂线交叉', size: 2.8, fill: COLORS.bad })}
          </g>
        )}

        {/* 墙面支点（可拖 / 可输坐标） */}
        {analysis.pivots.map((p) => {
          const key: PivotKey = p.key;
          const label = p.key === 'single' ? 'P' : p.key === 'left' ? 'P₁' : 'P₂';
          return (
            <g
              key={`pivot-${p.key}`}
              transform={`translate(${p.pos.x} ${p.pos.y})`}
              onPointerDown={beginDrag({ kind: 'pivot', key })}
              style={{ cursor: 'grab' }}
            >
              <circle r={5.2} fill="transparent" />
              <circle r={2.9} fill="#ffffff" stroke={COLORS.pivot} strokeWidth={0.85} />
              <circle r={1.15} fill={COLORS.pivot} />
              <line x1={-3.6} y1={-3.2} x2={-2.4} y2={-4.4} stroke={COLORS.pivot} strokeWidth={0.35} />
              <line x1={0} y1={-3.9} x2={0} y2={-5.1} stroke={COLORS.pivot} strokeWidth={0.35} />
              <line x1={3.6} y1={-3.2} x2={2.4} y2={-4.4} stroke={COLORS.pivot} strokeWidth={0.35} />
              {haloText({ x: 0, y: -6.4, text: label, size: 3.2, fill: '#111827' })}
            </g>
          );
        })}

        {/* 调整前对照标签（最上层，保证不被线 / 框遮住） */}
        {ghostFrame && ghostCom && ghostCorners.length === 4 && (
          <g
            transform={`translate(${(Math.min(...ghostCorners.map((p) => p.x)) + Math.max(...ghostCorners.map((p) => p.x))) / 2} ${Math.max(...ghostCorners.map((p) => p.y)) + 4.8})`}
            pointerEvents="none"
          >
            {(() => {
              const tag = '调整前位置（虚线框）';
              const w = tag.length * 2.5 + 3.4;
              return (
                <>
                  <rect x={-w / 2} y={-2.4} width={w} height={4.8} rx={2.4} fill="#f1f5f9" stroke={COLORS.ghost} strokeWidth={0.4} />
                  <text x={0} y={0.15} fontSize={2.6} fontWeight={700} fill="#64748b" textAnchor="middle" dominantBaseline="central">
                    {tag}
                  </text>
                </>
              );
            })()}
          </g>
        )}
      </svg>

      {/* 状态徽标 */}
      <div className={`canvas-overlay verdict-badge ${verdict.cls}`}>
        <span className="dot" />
        <span>{verdict.text}</span>
        <span className="sub">
          {angleLabel}
          {suggestLabel}
        </span>
      </div>

      {/* 图例 */}
      <div className="canvas-overlay legend">
        <span className="item"><span className="swatch" style={{ background: COLORS.legL }} />左挂线 L（A→支点）</span>
        <span className="item"><span className="swatch" style={{ background: COLORS.legR }} />右挂线 R（B→支点）</span>
        <span className="item"><span className="swatch marker" style={{ color: COLORS.pivot }} />墙面支点（可拖）</span>
        <span className="item"><span className="swatch marker" style={{ borderColor: COLORS.com, color: COLORS.com }} />重心 G（可拖）</span>
        <span className="item"><span className="swatch" style={{ background: 'repeating-linear-gradient(90deg,#94a3b8 0 4px,transparent 4px 7px)' }} />调整前残影</span>
        <span className="item"><span className="swatch" style={{ background: 'repeating-linear-gradient(90deg,#c62828 0 3px,transparent 3px 6px)' }} />未绷缺口</span>
      </div>
    </div>
  );
}
