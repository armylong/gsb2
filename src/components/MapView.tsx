import { useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import type {
  ImportedTable,
  LayerVisibility,
  Point,
  RouteModel,
  RouteRecord,
  AdjustmentResult,
} from '../types';
import {
  displacementFromBearing,
  fmt,
  fmtSigned,
  normalizeBearing,
} from '../lib/geometry';

const VB_W = 1040;
const VB_H = 660;
const M = { left: 72, right: 44, top: 50, bottom: 62 };
const PLOT_W = VB_W - M.left - M.right;
const PLOT_H = VB_H - M.top - M.bottom;

interface ScreenPt {
  x: number;
  y: number;
}

interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function niceInterval(target: number): number {
  if (target <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(target));
  for (const m of [1, 2, 5, 10]) {
    if (m * pow >= target) return m * pow;
  }
  return 10 * pow;
}

function tickLabel(v: number, interval: number): string {
  if (interval >= 1) return String(Math.round(v));
  if (interval >= 0.1) return v.toFixed(1);
  return v.toFixed(2);
}

/** 屏幕坐标系下沿 p1→p2、参数 t 处的方向三角形 */
function arrowTriangle(p1: ScreenPt, p2: ScreenPt, t: number, size: number): string {
  const x = p1.x + (p2.x - p1.x) * t;
  const y = p1.y + (p2.y - p1.y) * t;
  const ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
  const ux = Math.cos(ang);
  const uy = Math.sin(ang);
  const nx = -uy;
  const ny = ux;
  const tip = `${x + ux * size * 0.7},${y + uy * size * 0.7}`;
  const b1 = `${x - ux * size * 0.55 + nx * size * 0.6},${y - uy * size * 0.55 + ny * size * 0.6}`;
  const b2 = `${x - ux * size * 0.55 - nx * size * 0.6},${y - uy * size * 0.55 - ny * size * 0.6}`;
  return `${tip} ${b1} ${b2}`;
}

function diamond(c: ScreenPt, r: number): string {
  return `${c.x},${c.y - r} ${c.x + r},${c.y} ${c.x},${c.y + r} ${c.x - r},${c.y}`;
}

interface MapViewProps {
  route: RouteRecord;
  model: RouteModel;
  adjustment: AdjustmentResult;
  imported: ImportedTable | null;
  layers: LayerVisibility;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

interface HoverState {
  segId: string;
  x: number;
  y: number;
}

export default function MapView({
  route,
  model,
  adjustment,
  imported,
  layers,
  selectedId,
  onSelect,
}: MapViewProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<HoverState | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);

  const projection = useMemo(() => {
    const pts: Point[] = [route.origin, route.target];
    for (const v of model.vertices) if (v) pts.push(v);
    if (model.allComplete && layers.adjusted) {
      for (const v of adjustment.vertices) pts.push(v);
    }
    if (layers.imported && imported) {
      let cur = { ...route.origin };
      pts.push(cur);
      for (const r of imported.rows) {
        cur = { x: cur.x + r.dx, y: cur.y + r.dy };
        pts.push(cur);
      }
    }
    if (model.residual && model.endpoint) {
      pts.push({ x: route.target.x, y: model.endpoint.y });
    }
    const incompleteIdx = model.firstIncompleteIndex;
    if (incompleteIdx !== null) {
      const start = model.vertices[incompleteIdx];
      const rs = model.resolved[incompleteIdx];
      if (start && rs?.bearing !== null && rs.bearing !== undefined) {
        pts.push({ ...start, ...displacementFromBearing(rs.bearing, 16) });
      }
    }

    const raw: Bounds = {
      minX: Math.min(...pts.map((p) => p.x)),
      maxX: Math.max(...pts.map((p) => p.x)),
      minY: Math.min(...pts.map((p) => p.y)),
      maxY: Math.max(...pts.map((p) => p.y)),
    };
    const spanX = Math.max(raw.maxX - raw.minX, 6);
    const spanY = Math.max(raw.maxY - raw.minY, 6);
    const pad = 1.6 + Math.max(spanX, spanY) * 0.05;
    const b: Bounds = {
      minX: raw.minX - pad,
      maxX: raw.maxX + pad,
      minY: raw.minY - pad,
      maxY: raw.maxY + pad,
    };
    const scale = Math.min(PLOT_W / (b.maxX - b.minX), PLOT_H / (b.maxY - b.minY));
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const plotCx = M.left + PLOT_W / 2;
    const plotCy = M.top + PLOT_H / 2;

    const project = (p: Point): ScreenPt => ({
      x: plotCx + (p.x - cx) * scale,
      y: plotCy - (p.y - cy) * scale,
    });
    const unproject = (s: ScreenPt): Point => ({
      x: cx + (s.x - plotCx) / scale,
      y: cy - (s.y - plotCy) / scale,
    });
    const interval = niceInterval(78 / scale);
    return { project, unproject, scale, interval, bounds: b, raw };
  }, [route, model, adjustment, imported, layers.adjusted, layers.imported]);

  const { project, unproject, interval, scale, bounds } = projection;

  const gridValsX: number[] = [];
  for (let v = Math.ceil(bounds.minX / interval) * interval; v <= bounds.maxX + 1e-9; v += interval) {
    gridValsX.push(Number(v.toFixed(6)));
  }
  const gridValsY: number[] = [];
  for (let v = Math.ceil(bounds.minY / interval) * interval; v <= bounds.maxY + 1e-9; v += interval) {
    gridValsY.push(Number(v.toFixed(6)));
  }

  const o = project(route.origin);
  const t = project(route.target);
  const e = model.endpoint ? project(model.endpoint) : null;
  const q: ScreenPt | null = model.endpoint ? project({ x: route.target.x, y: model.endpoint.y }) : null;

  // 差值标注的屏幕几何（用于避免小差值时标签叠压）
  const originTargetSame =
    Math.hypot(route.origin.x - route.target.x, route.origin.y - route.target.y) < 1e-6;
  const gapPx = e && t ? Math.hypot(t.x - e.x, t.y - e.y) : 0;
  const dxLegPx = e && q ? Math.hypot(q.x - e.x, q.y - e.y) : 0;
  const dyLegPx = q && t ? Math.hypot(t.x - q.x, t.y - q.y) : 0;
  const gapMid: ScreenPt | null = e && t ? { x: (e.x + t.x) / 2, y: (e.y + t.y) / 2 } : null;
  const gapLabelPos: ScreenPt | null =
    gapMid && gapPx > 1e-6
      ? (() => {
          const ux = (t!.x - e!.x) / gapPx;
          const uy = (t!.y - e!.y) / gapPx;
          // 取箭头法向，把差值文字推到箭头侧上方
          return { x: gapMid.x + -uy * 26, y: gapMid.y + ux * 26 };
        })()
      : null;
  // 闭合点标签靠近右边界时改放到标记左侧，避免被 SVG 视口裁切
  const bLabelOnLeft = t.x > VB_W - 226;

  const handPoints: (ScreenPt | null)[] = model.vertices.map((v) => (v ? project(v) : null));
  const adjPoints: ScreenPt[] = adjustment.vertices.map(project);

  // 读回路径（按表中位移顺序重画）
  const importedPoints: ScreenPt[] | null = useMemo(() => {
    if (!imported || !layers.imported) return null;
    const pts: Point[] = [route.origin];
    let cur = { ...route.origin };
    for (const r of imported.rows) {
      cur = { x: cur.x + r.dx, y: cur.y + r.dy };
      pts.push(cur);
    }
    return pts.map(project);
  }, [imported, layers.imported, route.origin, project]);

  const incompleteIdx = model.firstIncompleteIndex;
  const incompleteSeg = incompleteIdx !== null ? route.segments[incompleteIdx] : null;
  const incompleteRs = incompleteIdx !== null ? model.resolved[incompleteIdx] : null;
  const incompleteStart: ScreenPt | null =
    incompleteIdx !== null && model.vertices[incompleteIdx] ? project(model.vertices[incompleteIdx]!) : null;
  let rayEnd: ScreenPt | null = null;
  if (incompleteIdx !== null && incompleteRs && incompleteStart && incompleteRs.bearing !== null) {
    const p0 = model.vertices[incompleteIdx];
    if (p0) {
      const d = displacementFromBearing(incompleteRs.bearing, 16);
      rayEnd = project({ x: p0.x + d.dx, y: p0.y + d.dy });
    }
  }

  function eventToSvg(e: ReactMouseEvent<SVGSVGElement>): ScreenPt {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  }

  function handleSvgMove(e: ReactMouseEvent<SVGSVGElement>) {
    const s = eventToSvg(e);
    setCursor(unproject(s));
  }

  function handleHitMove(e: ReactMouseEvent, segId: string) {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    setHover({ segId, x: e.clientX - rect.left, y: e.clientY - rect.top });
  }

  const hoverSeg = hover ? route.segments.find((s) => s.id === hover.segId) : null;
  const hoverRs = hover ? model.resolved.find((r) => r.id === hover.segId) : null;
  const hoverAs = hover ? adjustment.segments.find((s) => s.id === hover.segId) : null;

  const scaleBarPx = interval * scale;

  return (
    <div className="map-wrap" ref={wrapRef}>
      <svg
        ref={svgRef}
        className="map-svg"
        viewBox={`0 0 ${VB_W} ${VB_H}`}
        role="img"
        aria-label="步测路径平面图：蓝色实线为手记路径，橙色虚线为试调路径，红色箭头为终点到指定闭合点的差值"
        onMouseMove={handleSvgMove}
        onMouseLeave={() => {
          setCursor(null);
          setHover(null);
        }}
      >
        <defs>
          <marker id="gap-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7.5" markerHeight="7.5" orient="auto">
            <path d="M0,0 L10,5 L0,10 z" fill="var(--red)" />
          </marker>
          <marker id="ray-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0,0 L10,5 L0,10 z" fill="var(--warn)" />
          </marker>
        </defs>

        <rect x={0} y={0} width={VB_W} height={VB_H} fill="var(--map-surface)" rx={10} />

        {/* ---------- 网格与坐标刻度 ---------- */}
        {layers.grid && (
          <g>
            {gridValsX.map((v) => {
              const sx = project({ x: v, y: 0 }).x;
              const isAxis = Math.abs(v) < interval / 2;
              return (
                <g key={`gx-${v}`}>
                  <line
                    x1={sx}
                    y1={M.top}
                    x2={sx}
                    y2={VB_H - M.bottom}
                    className={isAxis ? 'grid-axis' : 'grid-line'}
                  />
                  <text x={sx} y={VB_H - M.bottom + 18} textAnchor="middle" className="tick-text">
                    {tickLabel(v, interval)}
                  </text>
                </g>
              );
            })}
            {gridValsY.map((v) => {
              const sy = project({ x: 0, y: v }).y;
              const isAxis = Math.abs(v) < interval / 2;
              return (
                <g key={`gy-${v}`}>
                  <line
                    x1={M.left}
                    y1={sy}
                    x2={VB_W - M.right}
                    y2={sy}
                    className={isAxis ? 'grid-axis' : 'grid-line'}
                  />
                  <text x={M.left - 9} y={sy + 3.5} textAnchor="end" className="tick-text">
                    {tickLabel(v, interval)}
                  </text>
                </g>
              );
            })}
            <text x={VB_W - M.right} y={VB_H - M.bottom + 34} textAnchor="end" className="tick-text">
              x / 东向 (m)
            </text>
            <text x={16} y={M.top - 18} className="tick-text" transform={`rotate(-90 16 ${M.top - 18})`} textAnchor="end">
              y / 北向 (m)
            </text>
          </g>
        )}

        {/* ---------- 比例尺与指北针（屏幕固定） ---------- */}
        <g aria-hidden="true">
          <line x1={M.left} y1={30} x2={M.left + scaleBarPx} y2={30} stroke="var(--ink-2)" strokeWidth={2} />
          <line x1={M.left} y1={25} x2={M.left} y2={35} stroke="var(--ink-2)" strokeWidth={2} />
          <line x1={M.left + scaleBarPx} y1={25} x2={M.left + scaleBarPx} y2={35} stroke="var(--ink-2)" strokeWidth={2} />
          <text x={M.left + scaleBarPx / 2} y={22} textAnchor="middle" className="tick-text" style={{ fontWeight: 700 }}>
            {tickLabel(interval, interval)} m
          </text>
          <g transform={`translate(${VB_W - 58}, 34)`}>
            <circle r={17} fill="var(--card)" stroke="var(--border-strong)" strokeWidth={1.2} />
            <path d="M0,-11 L5,6 L0,2 L-5,6 Z" fill="var(--ink)" />
            <text x={0} y={-19} textAnchor="middle" className="tick-text" style={{ fontWeight: 800, fill: 'var(--ink)' }}>
              北
            </text>
          </g>
        </g>

        {/* ---------- 读回调整表路径（青色点线） ---------- */}
        {importedPoints && layers.imported && (
          <g>
            <polyline
              points={importedPoints.map((p) => `${p.x},${p.y}`).join(' ')}
              fill="none"
              stroke="var(--aqua)"
              strokeWidth={2.6}
              strokeDasharray="1.5 8"
              strokeLinecap="round"
              opacity={0.95}
            />
            {importedPoints.slice(1, -1).map((p, i) => (
              <circle key={`imp-${i}`} cx={p.x} cy={p.y} r={3} fill="var(--aqua)" stroke="var(--map-surface)" strokeWidth={1.5} />
            ))}
          </g>
        )}

        {/* ---------- 差值分量辅助线（E→Q→T） ---------- */}
        {layers.residual && e && q && model.residual && model.residualMagnitude !== null && model.residualMagnitude > 1e-7 && (
          <g>
            <line x1={e.x} y1={e.y} x2={q.x} y2={q.y} stroke="var(--red)" strokeWidth={1.7} strokeDasharray="6 5" opacity={0.8} />
            <line x1={q.x} y1={q.y} x2={t.x} y2={t.y} stroke="var(--red)" strokeWidth={1.7} strokeDasharray="6 5" opacity={0.8} />
            {/* 直角标记 */}
            {(() => {
              const dxH = q.x - e.x;
              const dyH = q.y - e.y;
              const lenH = Math.hypot(dxH, dyH) || 1;
              const ux = dxH / lenH;
              const uy = dyH / lenH;
              const dxV = t.x - q.x;
              const dyV = t.y - q.y;
              const lenV = Math.hypot(dxV, dyV) || 1;
              const vx = dxV / lenV;
              const vy = dyV / lenV;
              const s = 9;
              return (
                <path
                  d={`M ${q.x + ux * s} ${q.y + uy * s} L ${q.x + ux * s + vx * s} ${q.y + uy * s + vy * s} L ${q.x + vx * s} ${q.y + vy * s}`}
                  fill="none"
                  stroke="var(--red)"
                  strokeWidth={1.3}
                  opacity={0.75}
                />
              );
            })()}
            {/* Δx / Δy 标签：仅完整路线显示；腿太短（主图上只有几像素）时让位给放大图，避免叠压 */}
            {model.allComplete && Math.abs(model.residual.dx) > 1e-7 && dxLegPx > 46 && e && q && t && (
              <text
                x={(e.x + q.x) / 2}
                y={(e.y + q.y) / 2 + (t.y < q.y ? 20 : -10)}
                textAnchor="middle"
                className="svg-label red small"
              >
                Δx = {fmtSigned(model.residual.dx)} m
              </text>
            )}
            {model.allComplete && Math.abs(model.residual.dy) > 1e-7 && dyLegPx > 46 && q && t && e && (
              <text
                x={(q.x + t.x) / 2 + (e.x > q.x ? -12 : 12)}
                y={(q.y + t.y) / 2 + 4}
                textAnchor={e.x > q.x ? 'end' : 'start'}
                className="svg-label red small"
              >
                Δy = {fmtSigned(model.residual.dy)} m
              </text>
            )}
            {/* 闭合差主箭头 E → T（缺录截断时改虚线，表示这不是完整闭合差） */}
            <line
              x1={e.x}
              y1={e.y}
              x2={t.x}
              y2={t.y}
              stroke="var(--red)"
              strokeWidth={2.8}
              strokeDasharray={model.allComplete ? undefined : '8 6'}
              markerEnd="url(#gap-arrow)"
            />
            {gapMid && gapLabelPos && gapPx >= 46 && (
              <>
                <line
                  x1={gapMid.x}
                  y1={gapMid.y}
                  x2={gapLabelPos.x}
                  y2={gapLabelPos.y}
                  stroke="var(--red)"
                  strokeWidth={1.1}
                  opacity={0.55}
                />
                <text
                  x={gapLabelPos.x}
                  y={gapLabelPos.y + 4}
                  textAnchor="middle"
                  className="svg-label red"
                >
                  {model.allComplete
                    ? `闭合差 ${fmt(model.residualMagnitude)} m`
                    : `距基点 ${fmt(model.residualMagnitude)} m（含缺录）`}
                </text>
              </>
            )}
          </g>
        )}

        {/* ---------- 手记路径（蓝色实线） ---------- */}
        {layers.hand && (
          <g>
            {route.segments.map((seg, i) => {
              const p1 = handPoints[i];
              const p2 = handPoints[i + 1];
              if (!p1 || !p2) return null;
              const rs = model.resolved[i];
              const selected = selectedId === seg.id;
              const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
              const ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
              const nx = -Math.sin(ang);
              const ny = Math.cos(ang);
              const labelPos = { x: mid.x + nx * 17, y: mid.y + ny * 17 };
              return (
                <g key={`hand-${seg.id}`}>
                  {selected && (
                    <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="var(--violet)" strokeWidth={12} strokeLinecap="round" opacity={0.28} />
                  )}
                  <line
                    x1={p1.x}
                    y1={p1.y}
                    x2={p2.x}
                    y2={p2.y}
                    stroke="var(--blue)"
                    strokeWidth={selected ? 4.6 : 3.4}
                    strokeLinecap="round"
                    opacity={0.96}
                  />
                  {rs?.complete && (
                    <polygon points={arrowTriangle(p1, p2, 0.66, selected ? 10 : 8.5)} fill="var(--blue)" />
                  )}
                  {layers.labels && rs?.complete && (
                    <text x={labelPos.x} y={labelPos.y} textAnchor="middle" className="svg-label" style={selected ? { fontSize: 13 } : undefined}>
                      <tspan x={labelPos.x} dy={0}>
                        {i + 1} · {fmt(rs.length, 1)}m
                      </tspan>
                      <tspan x={labelPos.x} dy={13} className="small">
                        {rs.wrapTurns !== 0
                          ? `记录累计 ${fmt(rs.cumulativeBearing, 0)}°→归一 ${fmt(rs.bearing, 0)}°`
                          : `方位 ${fmt(rs.bearing, 0)}°`}
                      </tspan>
                    </text>
                  )}
                </g>
              );
            })}
            {/* 顶点 */}
            {handPoints.map((p, i) =>
              p ? (
                <circle
                  key={`hv-${i}`}
                  cx={p.x}
                  cy={p.y}
                  r={i === 0 ? 6 : 4}
                  fill={i === 0 ? 'var(--blue)' : 'var(--card)'}
                  stroke="var(--blue)"
                  strokeWidth={2.4}
                />
              ) : null,
            )}
          </g>
        )}

        {/* ---------- 试调路径（橙色虚线） ---------- */}
        {layers.adjusted && model.allComplete && (
          <g>
            {route.segments.map((seg, i) => {
              const p1 = adjPoints[i];
              const p2 = adjPoints[i + 1];
              if (!p1 || !p2) return null;
              const as = adjustment.segments[i];
              const selected = selectedId === seg.id;
              const changed = as && (Math.abs(as.correction.dx) > 1e-6 || Math.abs(as.correction.dy) > 1e-6);
              // 锁标记放在段中点、且与手记段标签法线方向相反的一侧，避免压住标签
              const lang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
              const labelNx = -Math.sin(lang);
              const labelNy = Math.cos(lang);
              const lockX = (p1.x + p2.x) / 2 - labelNx * 23;
              const lockY = (p1.y + p2.y) / 2 - labelNy * 23;
              return (
                <g key={`adj-${seg.id}`}>
                  {selected && (
                    <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="var(--violet)" strokeWidth={11} strokeLinecap="round" opacity={0.22} />
                  )}
                  <line
                    x1={p1.x}
                    y1={p1.y}
                    x2={p2.x}
                    y2={p2.y}
                    stroke="var(--orange)"
                    strokeWidth={selected ? 4.2 : 3}
                    strokeDasharray="10 6"
                    strokeLinecap="round"
                    opacity={0.95}
                  />
                  {changed && <polygon points={arrowTriangle(p1, p2, 0.4, 8)} fill="var(--orange)" />}
                  {as?.locked && (
                    <g transform={`translate(${lockX},${lockY})`}>
                      <circle r={8.5} fill="var(--card)" stroke="var(--violet)" strokeWidth={1.6} />
                      <path d="M-3.2,-0.5 v-2.2 a3.2,3.2 0 0 1 6.4,0 v2.2 M-4,-0.5 h8 v5 h-8 z" fill="none" stroke="var(--violet)" strokeWidth={1.5} />
                    </g>
                  )}
                </g>
              );
            })}
            {adjPoints.slice(1, -1).map((p, i) => (
              <rect key={`av-${i}`} x={p.x - 3.6} y={p.y - 3.6} width={7.2} height={7.2} transform={`rotate(45 ${p.x} ${p.y})`} fill="var(--card)" stroke="var(--orange)" strokeWidth={2} />
            ))}
          </g>
        )}

        {/* ---------- 缺录段方向提示（琥珀色虚线射线） ---------- */}
        {incompleteSeg && incompleteStart && (
          <g>
            {rayEnd && (
              <line
                x1={incompleteStart.x}
                y1={incompleteStart.y}
                x2={rayEnd.x}
                y2={rayEnd.y}
                stroke="var(--warn)"
                strokeWidth={2.4}
                strokeDasharray="3 7"
                strokeLinecap="round"
                markerEnd="url(#ray-arrow)"
                opacity={0.9}
              />
            )}
            <g transform={`translate(${incompleteStart.x - 6}, ${incompleteStart.y + 30})`}>
              <rect x={0} y={-13} width={346} height={24} rx={12} fill="var(--warn-soft)" stroke="var(--warn)" strokeWidth={1} />
              <text x={12} y={3} className="svg-label warn small" style={{ stroke: 'none', fontSize: 11.5 }}>
                第 {incompleteIdx! + 1} 段「{incompleteSeg.name}」未录全，其后各段不可定位
              </text>
            </g>
          </g>
        )}

        {/* ---------- 起点 / 指定闭合点 / 实际终点 标记 ---------- */}
        <g>
          {originTargetSame ? (
            <>
              {/* 路线一/缺录演示：起点与指定闭合点重合，蓝圈 + 黑菱合并标记、合并标签 */}
              <circle cx={o.x} cy={o.y} r={9} fill="var(--blue)" stroke="var(--card)" strokeWidth={2.5} />
              <polygon points={diamond(o, 6.4)} fill="var(--ink)" stroke="var(--card)" strokeWidth={1.6} />
              <text x={o.x - 15} y={o.y - 26} textAnchor="end" className="svg-label blue">
                <tspan x={o.x - 15} dy={0}>
                  起点 O ＝ 指定闭合点 B
                </tspan>
                <tspan x={o.x - 15} dy={14} className="small">
                  ({fmt(route.origin.x, 1)}, {fmt(route.origin.y, 1)})
                </tspan>
              </text>
            </>
          ) : (
            <>
              {/* 起点（非零坐标路线） */}
              <circle cx={o.x} cy={o.y} r={7.5} fill="var(--blue)" stroke="var(--card)" strokeWidth={2.5} />
              <text x={o.x - 12} y={o.y - 12} textAnchor="end" className="svg-label blue">
                起点 O ({fmt(route.origin.x, 1)}, {fmt(route.origin.y, 1)})
              </text>

              {/* 指定闭合点（靠近右缘时标签放左侧） */}
              <polygon points={diamond(t, 9.5)} fill="var(--ink)" stroke="var(--card)" strokeWidth={2.2} />
              <text
                x={bLabelOnLeft ? t.x - 14 : t.x + 14}
                y={t.y - 14}
                textAnchor={bLabelOnLeft ? 'end' : 'start'}
                className="svg-label"
                style={{ fill: 'var(--ink)' }}
              >
                指定闭合点 B ({fmt(route.target.x, 1)}, {fmt(route.target.y, 1)})
              </text>
            </>
          )}

          {/* 试调终点恰好落在 B 上时的橙色环 */}
          {layers.adjusted && model.allComplete && adjustment.remainingMagnitude < 1e-6 && (
            <circle cx={t.x} cy={t.y} r={12} fill="none" stroke="var(--orange)" strokeWidth={2.4} />
          )}

          {/* 手记实际终点 */}
          {e && model.residualMagnitude !== null && model.residualMagnitude > 1e-7 && (
            <g>
              <circle cx={e.x} cy={e.y} r={6.5} fill="var(--card)" stroke="var(--red)" strokeWidth={3} />
              <text x={e.x - 12} y={e.y + 22} textAnchor="end" className="svg-label red">
                手记终点 E ({fmt(model.endpoint!.x, 2)}, {fmt(model.endpoint!.y, 2)})
              </text>
            </g>
          )}
        </g>

        {/* ---------- 命中层（透明粗线，负责点击/悬停） ---------- */}
        {layers.hand &&
          route.segments.map((seg, i) => {
            const p1 = handPoints[i];
            const p2 = handPoints[i + 1];
            if (!p1 || !p2) return null;
            return (
              <line
                key={`hit-${seg.id}`}
                className="seg-hit"
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                tabIndex={0}
                role="button"
                aria-label={`定位第 ${i + 1} 段 ${seg.name}`}
                onClick={() => onSelect(seg.id)}
                onMouseMove={(ev) => handleHitMove(ev, seg.id)}
                onMouseEnter={(ev) => handleHitMove(ev, seg.id)}
                onMouseLeave={() => setHover(null)}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    onSelect(seg.id);
                  }
                }}
              >
                <title>{`第 ${i + 1} 段 · ${seg.name}`}</title>
              </line>
            );
          })}
      </svg>

      {/* 悬停提示 */}
      {hover && hoverSeg && hoverRs && (
        <div
          className="map-tooltip"
          style={{
            left: Math.min(hover.x + 16, (wrapRef.current?.clientWidth ?? 400) - 258),
            top: Math.max(hover.y - 10, 8),
          }}
        >
          <b>
            第 {hoverRs.index + 1} 段 · {hoverSeg.name}
          </b>
          <br />
          录入：{hoverSeg.angleMode === 'absolute' ? '绝对方位' : '相对转角'}{' '}
          {hoverSeg.angleInput === null ? '角度缺录' : `${fmt(hoverSeg.angleInput, 0)}°`}
          {hoverRs.cumulativeBearing !== null && hoverRs.bearing !== null && (
            <>
              {' '}
              → 累计 {fmt(hoverRs.cumulativeBearing, 1)}° / 归一 {fmt(normalizeBearing(hoverRs.bearing), 1)}°
            </>
          )}
          <br />
          {hoverSeg.steps === null || hoverSeg.pace === null
            ? '步数或步长未录全，位移不可定'
            : `${hoverSeg.steps} 步 × ${fmt(hoverSeg.pace, 3)} m/步 = ${fmt(hoverRs.length, 2)} m`}
          {hoverRs.displacement && (
            <>
              <br />
              位移 Δ=({fmt(hoverRs.displacement.dx, 2)}, {fmt(hoverRs.displacement.dy, 2)}) m
            </>
          )}
          {hoverAs && hoverAs.editable && (
            <>
              <br />
              <span style={{ opacity: 0.85 }}>
                本方案校正 ({fmtSigned(hoverAs.correction.dx, 2)}, {fmtSigned(hoverAs.correction.dy, 2)}) m
              </span>
            </>
          )}
        </div>
      )}

      {/* 光标坐标读数 */}
      <div
        style={{
          position: 'absolute',
          right: 12,
          bottom: 8,
          fontSize: 11.5,
          color: 'var(--ink-3)',
          background: 'var(--card)',
          border: '1px solid var(--border)',
          borderRadius: 8,
          padding: '3px 9px',
          fontVariantNumeric: 'tabular-nums',
          pointerEvents: 'none',
        }}
      >
        {cursor ? `光标 x=${fmt(cursor.x, 2)} m · y=${fmt(cursor.y, 2)} m` : '移动鼠标可读数坐标（x 东 / y 北）'}
      </div>
    </div>
  );
}
