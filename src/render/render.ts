import type { CameraState, FlowField, PathLine, ProbeReading, StartPoint, TraceResult, Vec2 } from '../core/types';
import type { Rect } from '../core/vec';
import { SceneExtent, MAX_SPEED } from '../core/fields';
import type { Viewport } from '../core/camera';
import { worldToScreen, screenWorldRect } from '../core/camera';
import { distance, length, rectContains } from '../core/vec';

export const PAPER = '#fbf8f1';
export const INK = '#1d232b';
export const INK_SOFT = '#59616c';
export const INK_FAINT = '#98a0aa';
export const RULE = '#d9d3c6';
export const AUTO = '#2a78d6';
export const SELECTED = '#eb6834';
export const LOCKED = '#6250d6';
export const BLOCKED = '#d03b3b';
export const ARROW = '#3c4a57';

export interface RenderModel {
  field: FlowField;
  camera: CameraState;
  viewport: Viewport;
  traces: Map<string, TraceResult>;
  starts: StartPoint[];
  selectedId: string | null;
  blockedIds: Set<string>;
  probe: ProbeReading | null;
  showArrows: boolean;
  showAuto: boolean;
  showGuides: boolean;
}

/** Screen-space line widths: constant in CSS px so zoom never thins them out. */
export const LINE_W = {
  streamline: 1.35,
  autoStreamline: 1.05,
  selected: 2.2,
  arrow: 1.1,
  frame: 1,
};

/** Regular arrow lattice spacing in screen px (requirement: 规则的箭头). */
export function arrowLattice(cam: CameraState, vp: Viewport): { step: number; stepWorld: number } {
  const step = 46;
  return { step, stepWorld: step / cam.scale };
}

export function speedColor(fraction: number): string {
  // One-hue sequential ramp (blue), light -> dark, on the paper surface.
  const t = Math.max(0, Math.min(1, fraction));
  const stops = ['#eef4fb', '#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf', '#184f95'];
  const idx = Math.min(stops.length - 1, Math.floor(t * (stops.length - 1)));
  return stops[idx]!;
}

function ctx2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const c = canvas.getContext('2d');
  if (!c) throw new Error('2d context unavailable');
  return c;
}

/** Prepare backing store for device pixel ratio and return the drawing context. */
export function prepareCanvas(canvas: HTMLCanvasElement, vp: Viewport): CanvasRenderingContext2D {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(vp.width * dpr));
  const h = Math.max(1, Math.round(vp.height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const c = ctx2d(canvas);
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  return c;
}

const drawArrowGlyph = (
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  len: number,
  color: string,
  alpha: number,
  lineWidth: number,
): void => {
  c.save();
  c.translate(x, y);
  c.rotate(angle);
  c.globalAlpha = alpha;
  c.strokeStyle = color;
  c.lineWidth = lineWidth;
  c.lineCap = 'butt';
  c.beginPath();
  c.moveTo(-len * 0.5, 0);
  c.lineTo(len * 0.5, 0);
  c.stroke();
  c.beginPath();
  c.moveTo(len * 0.5, 0);
  c.lineTo(len * 0.5 - 4.2, -2.6);
  c.moveTo(len * 0.5, 0);
  c.lineTo(len * 0.5 - 4.2, 2.6);
  c.stroke();
  c.restore();
  c.globalAlpha = 1;
};

/**
 * Faint speed wash: a smooth one-hue map drawn as a small offscreen raster and
 * upscaled, so no blocky cells show at any zoom. Magnitude is the only thing
 * it encodes; streams stay the dominant marks.
 */
function drawSpeedWash(c: CanvasRenderingContext2D, m: RenderModel): void {
  const { field, camera, viewport } = m;
  const rect = screenWorldRect(camera, viewport);
  const R = 96; // small raster; CSS-scale up for a smooth wash
  const off = document.createElement('canvas');
  off.width = R;
  off.height = R;
  const o = off.getContext('2d')!;
  const img = o.createImageData(R, R);
  for (let j = 0; j < R; j += 1) {
    for (let i = 0; i < R; i += 1) {
      const p = {
        x: rect.x0 + (rect.x1 - rect.x0) * (i / (R - 1)),
        y: rect.y1 + (rect.y0 - rect.y1) * (j / (R - 1)),
      };
      const k = (j * R + i) * 4;
      if (!rectContains(field.extent, p)) {
        img.data[k + 3] = 0;
        continue;
      }
      const v = field.sample(p);
      const f = Math.min(1, length(v) / MAX_SPEED);
      const col = hexToRgb(speedColor(f));
      img.data[k] = col[0];
      img.data[k + 1] = col[1];
      img.data[k + 2] = col[2];
      img.data[k + 3] = Math.round(6 + f * 46);
    }
  }
  o.putImageData(img, 0, 0);
  c.save();
  c.imageSmoothingEnabled = true;
  c.drawImage(off, 0, 0, viewport.width, viewport.height);
  c.restore();
}

const hexToRgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** Quiet 10-unit scene grid, drawn in screen space so hairlines stay hairlines. */
function drawGrid(c: CanvasRenderingContext2D, m: RenderModel): void {
  const { camera, viewport } = m;
  const topLeft = {
    x: camera.cx - viewport.width / (2 * camera.scale),
    y: camera.cy + viewport.height / (2 * camera.scale),
  };
  const w = viewport.width / camera.scale;
  const h = viewport.height / camera.scale;
  const step = camera.scale > 3 ? 5 : 10;
  c.strokeStyle = RULE;
  c.lineWidth = 0.6;
  c.globalAlpha = 0.55;
  c.beginPath();
  const x0 = Math.ceil(topLeft.x / step) * step;
  for (let x = x0; x <= topLeft.x + w; x += step) {
    const s = worldToScreen(camera, viewport, { x, y: 0 });
    c.moveTo(s.x, 0);
    c.lineTo(s.x, viewport.height);
  }
  const y1 = Math.floor(topLeft.y / step) * step;
  for (let y = y1; y >= topLeft.y - h; y -= step) {
    const s = worldToScreen(camera, viewport, { x: 0, y });
    c.moveTo(0, s.y);
    c.lineTo(viewport.width, s.y);
  }
  c.stroke();
  c.globalAlpha = 1;
}

function drawFieldDecor(c: CanvasRenderingContext2D, m: RenderModel): void {
  const { field, camera, viewport } = m;
  const d = field.decor;
  const center = worldToScreen(camera, viewport, d.center);
  const rCore = d.coreRadius * camera.scale;

  if (d.kind === 'vortex') {
    // No-flow eye: a hatched disc so the stop reason is visible at a glance.
    c.save();
    c.beginPath();
    c.arc(center.x, center.y, rCore, 0, Math.PI * 2);
    c.fillStyle = '#efe9dc';
    c.fill();
    c.clip();
    c.strokeStyle = '#c9c1b2';
    c.lineWidth = 0.9;
    for (let i = -Math.ceil(rCore); i <= Math.ceil(rCore); i += 7) {
      c.beginPath();
      c.moveTo(center.x + i - rCore, center.y - rCore);
      c.lineTo(center.x + i + rCore, center.y + rCore);
      c.stroke();
    }
    c.restore();
    c.beginPath();
    c.arc(center.x, center.y, rCore, 0, Math.PI * 2);
    c.strokeStyle = INK_SOFT;
    c.lineWidth = 1;
    c.stroke();
    // Centre cross.
    c.strokeStyle = INK_SOFT;
    c.beginPath();
    c.moveTo(center.x - 5, center.y);
    c.lineTo(center.x + 5, center.y);
    c.moveTo(center.x, center.y - 5);
    c.lineTo(center.x, center.y + 5);
    c.stroke();
    c.font = '11px system-ui, -apple-system, sans-serif';
    c.fillStyle = INK_SOFT;
    c.textAlign = 'center';
    c.fillText('无流速眼', center.x, center.y - rCore - 8);
  } else if (d.kind === 'confluence') {
    c.beginPath();
    c.arc(center.x, center.y, rCore, 0, Math.PI * 2);
    c.fillStyle = 'rgba(201,193,178,0.35)';
    c.fill();
    c.strokeStyle = INK_SOFT;
    c.lineWidth = 1;
    c.stroke();
    c.font = '11px system-ui, -apple-system, sans-serif';
    c.fillStyle = INK_SOFT;
    c.textAlign = 'center';
    c.fillText('静止汇入核心', center.x, center.y - rCore - 8);
    if (d.ports) {
      for (const port of d.ports) {
        const s = worldToScreen(camera, viewport, port);
        c.beginPath();
        c.arc(s.x, s.y, 5, 0, Math.PI * 2);
        c.fillStyle = AUTO;
        c.fill();
        c.strokeStyle = PAPER;
        c.lineWidth = 2;
        c.stroke();
      }
    }
  } else {
    // Solid island with a 2px surface ring, plus upstream indicator.
    c.beginPath();
    c.arc(center.x, center.y, rCore, 0, Math.PI * 2);
    c.fillStyle = '#e7e1d3';
    c.fill();
    c.strokeStyle = INK_SOFT;
    c.lineWidth = 1.2;
    c.stroke();
    c.font = '12px system-ui, -apple-system, sans-serif';
    c.fillStyle = INK_SOFT;
    c.textAlign = 'center';
    c.fillText('静止圆区', center.x, center.y + 4);
    const up = worldToScreen(camera, viewport, {
      x: field.extent.x0 + 14,
      y: field.landmark.center.y,
    });
    c.fillStyle = INK_SOFT;
    c.fillText('来流 →', up.x, up.y - 12);
  }
}

function strokePolyline(
  c: CanvasRenderingContext2D,
  camera: CameraState,
  viewport: Viewport,
  points: Vec2[],
  color: string,
  width: number,
  alpha: number,
): void {
  if (points.length < 2) return;
  c.save();
  c.globalAlpha = alpha;
  c.strokeStyle = color;
  c.lineWidth = width;
  c.lineJoin = 'round';
  c.lineCap = 'round';
  c.beginPath();
  const p0 = worldToScreen(camera, viewport, points[0]!);
  c.moveTo(p0.x, p0.y);
  for (let i = 1; i < points.length; i += 1) {
    const p = worldToScreen(camera, viewport, points[i]!);
    c.lineTo(p.x, p.y);
  }
  c.stroke();
  c.restore();
}

/** Arrows laid on a regular screen lattice, snapped to field direction. */
function drawArrowLattice(c: CanvasRenderingContext2D, m: RenderModel): void {
  const { field, camera, viewport } = m;
  const step = 46;
  const rect = screenWorldRect(camera, viewport);
  const startCol = Math.floor(rect.x0 / (step / camera.scale)) * (step / camera.scale);
  const startRow = Math.floor(rect.y0 / (step / camera.scale)) * (step / camera.scale);
  for (let y = startRow; y <= rect.y1; y += step / camera.scale) {
    for (let x = startCol; x <= rect.x1; x += step / camera.scale) {
      const p: Vec2 = { x, y };
      if (!rectContains(field.extent, p)) continue;
      if (field.block(p)) continue;
      const v = field.sample(p);
      const sp = length(v);
      if (sp < 0.12) continue;
      const s = worldToScreen(camera, viewport, p);
      if (s.x < 10 || s.x > viewport.width - 10 || s.y < 10 || s.y > viewport.height - 10) continue;
      const f = Math.min(1, sp / MAX_SPEED);
      const len = 8 + f * 9;
      drawArrowGlyph(c, s.x, s.y, -Math.atan2(v.y, v.x), len, ARROW, 0.3 + f * 0.45, LINE_W.arrow);
    }
  }
}

function drawStartMarker(
  c: CanvasRenderingContext2D,
  camera: CameraState,
  viewport: Viewport,
  start: StartPoint,
  selected: boolean,
  blocked: boolean,
): void {
  const s = worldToScreen(camera, viewport, start.pos);
  const r = (start.origin === 'auto' && !selected ? 3.2 : 4.2) + (selected ? 1.4 : 0);
  c.save();
  c.beginPath();
  c.arc(s.x, s.y, r, 0, Math.PI * 2);
  c.fillStyle = blocked ? BLOCKED : start.locked ? LOCKED : start.origin === 'manual' ? SELECTED : AUTO;
  c.fill();
  c.lineWidth = 2;
  c.strokeStyle = PAPER;
  c.stroke();
  if (start.locked) {
    c.beginPath();
    c.arc(s.x, s.y, r + 2.5, 0, Math.PI * 2);
    c.strokeStyle = LOCKED;
    c.lineWidth = 1;
    c.stroke();
    // Tiny lock body.
    c.fillStyle = PAPER;
    c.fillRect(s.x - 1.8, s.y - 0.4, 3.6, 2.8);
  }
  if (blocked) {
    // Ring, not a strike-through: readable even over a hatched island.
    c.beginPath();
    c.arc(s.x, s.y, r + 3.5, 0, Math.PI * 2);
    c.strokeStyle = BLOCKED;
    c.lineWidth = 1.6;
    c.setLineDash([3, 2]);
    c.stroke();
    c.setLineDash([]);
    c.beginPath();
    c.moveTo(s.x - 3.5, s.y - 3.5);
    c.lineTo(s.x + 3.5, s.y + 3.5);
    c.moveTo(s.x + 3.5, s.y - 3.5);
    c.lineTo(s.x - 3.5, s.y + 3.5);
    c.strokeStyle = BLOCKED;
    c.lineWidth = 1.3;
    c.stroke();
  }
  if (selected) {
    c.beginPath();
    c.arc(s.x, s.y, r + 5, 0, Math.PI * 2);
    c.strokeStyle = SELECTED;
    c.lineWidth = 1.5;
    c.stroke();
  }
  c.restore();
}

function drawProbe(c: CanvasRenderingContext2D, m: RenderModel): void {
  const { probe, camera, viewport } = m;
  if (!probe) return;
  const s = worldToScreen(camera, viewport, probe.pos);
  c.save();
  c.strokeStyle = INK;
  c.lineWidth = 1;
  c.beginPath();
  c.arc(s.x, s.y, 7, 0, Math.PI * 2);
  c.stroke();
  c.beginPath();
  c.moveTo(s.x - 11, s.y);
  c.lineTo(s.x + 11, s.y);
  c.moveTo(s.x, s.y - 11);
  c.lineTo(s.x, s.y + 11);
  c.stroke();

  if (probe.speed > 0.01) {
    const f = Math.min(1, probe.speed / MAX_SPEED);
    const len = 26 + f * 22;
    const ang = Math.atan2(probe.v.y, probe.v.x);
    const ex = s.x + Math.cos(ang) * len;
    const ey = s.y - Math.sin(ang) * len;
    c.strokeStyle = SELECTED;
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(s.x, s.y);
    c.lineTo(ex, ey);
    c.stroke();
    c.beginPath();
    c.moveTo(ex, ey);
    c.lineTo(ex - Math.cos(ang - 0.42) * 8, ey + Math.sin(ang - 0.42) * 8);
    c.moveTo(ex, ey);
    c.lineTo(ex - Math.cos(ang + 0.42) * 8, ey + Math.sin(ang + 0.42) * 8);
    c.stroke();
  }
  c.restore();
}

export function renderApp(c: CanvasRenderingContext2D, m: RenderModel): void {
  const { viewport, camera, field, traces, starts, selectedId, blockedIds } = m;
  c.save();
  c.clearRect(0, 0, viewport.width, viewport.height);
  c.fillStyle = PAPER;
  c.fillRect(0, 0, viewport.width, viewport.height);

  drawSpeedWash(c, m);
  if (m.showGuides) drawGrid(c, m);

  // Scene frame.
  const tl = worldToScreen(camera, viewport, { x: field.extent.x0, y: field.extent.y1 });
  const br = worldToScreen(camera, viewport, { x: field.extent.x1, y: field.extent.y0 });
  c.strokeStyle = INK_SOFT;
  c.lineWidth = LINE_W.frame;
  c.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);

  drawFieldDecor(c, m);
  if (m.showArrows) drawArrowLattice(c, m);

  // Auto streamlines first (quiet), then manual, then the selected one.
  const ordered = [...starts].sort((a, b) => {
    const rank = (s: StartPoint) => (selectedId === s.id ? 3 : s.origin === 'manual' ? 2 : 1);
    return rank(a) - rank(b);
  });
  for (const start of ordered) {
    const trace = traces.get(start.id);
    if (!trace) continue;
    const selected = start.id === selectedId;
    const blocked = blockedIds.has(start.id);
    if (start.origin === 'auto' && !m.showAuto && !selected) continue;
    const legs: PathLine[] = trace.looped ? [trace.forward] : [trace.backward, trace.forward];
    for (const leg of legs) {
      strokePolyline(
        c,
        camera,
        viewport,
        leg.points,
        selected ? SELECTED : blocked ? BLOCKED : start.origin === 'manual' ? '#20303f' : AUTO,
        selected ? LINE_W.selected : start.origin === 'manual' ? LINE_W.streamline : LINE_W.autoStreamline,
        selected ? 0.95 : blocked ? 0.55 : start.origin === 'manual' ? 0.82 : 0.4,
      );
    }
    if (legs.length === 2) {
      // Mark where each leg stopped.
      for (const leg of legs) {
        if (leg.points.length === 0) continue;
        const end = leg.points[leg.points.length - 1]!;
        const es = worldToScreen(camera, viewport, end);
        c.save();
        c.beginPath();
        c.arc(es.x, es.y, 2.2, 0, Math.PI * 2);
        c.fillStyle = selected ? SELECTED : INK_FAINT;
        c.fill();
        c.restore();
      }
    }
  }

  // Starts on top.
  for (const start of starts) {
    if (start.origin === 'auto' && !m.showAuto && start.id !== selectedId) continue;
    drawStartMarker(c, camera, viewport, start, start.id === selectedId, blockedIds.has(start.id));
  }

  // Current view rectangle helper (for auto-seed preview).
  drawProbe(c, m);
  c.restore();
}


export interface ComparisonChecks {
  straight: {
    points: Vec2[];
    start: Vec2;
    direction: Vec2;
    stopAt: Vec2;
    maxPerpendicular: number;
    meanPerpendicular: number;
    meanSpeed: number;
    speedSpread: number;
    stopCode: string;
    lengthRatio: number;
  };
  circle: {
    points: Vec2[];
    center: Vec2;
    radius: number;
    stopAt: Vec2;
    radialMax: number;
    radialMean: number;
    turns: number;
    closingError: number;
    closed: boolean;
    stopCode: string;
    length: number;
    expectedCircumference: number;
  };
}

/**
 * Exportable comparison sheet:
 *   left  — the live scene exactly as it is, drawn at the same camera
 *   right — the two reference checks plotted with their stop positions,
 *           plus measured deviations
 * Everything on the right is reproducible offline with `npm run verify`.
 */
export function renderComparison(
  canvas: HTMLCanvasElement,
  m: RenderModel,
  checks: ComparisonChecks,
): void {
  const W = 1720;
  const H = 980;
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext('2d')!;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.fillStyle = '#f1ece1';
  c.fillRect(0, 0, W, H);

  c.fillStyle = INK;
  c.font = '600 24px system-ui, -apple-system, sans-serif';
  c.fillText(`${m.field.title} · 路径对照图`, 28, 42);
  c.fillStyle = INK_SOFT;
  c.font = '13px system-ui, -apple-system, sans-serif';
  c.fillText(
    '左: 当前视图与全部路径 (导出 JSON 里是场景坐标). 右: 直线匀速与已知圆两套参照, 标出偏离量与停止位置.',
    28,
    64,
  );

  // ---- Left: live scene, same camera as on screen ----
  const aspect = m.viewport.width / m.viewport.height;
  const leftW = 980;
  const leftH = Math.min(850, Math.round(leftW / aspect));
  const leftX = 28;
  const leftY = 88;
  const off = document.createElement('canvas');
  const offW = Math.round(leftW);
  const offH = Math.round(leftW / aspect);
  off.width = offW;
  off.height = offH;
  const offCtx = off.getContext('2d')!;
  offCtx.fillStyle = PAPER;
  offCtx.fillRect(0, 0, offW, offH);
  renderApp(offCtx, { ...m, viewport: { width: offW, height: offH } });
  c.drawImage(off, leftX, leftY, offW, Math.min(leftH, offH));
  c.strokeStyle = '#c9c1b2';
  c.lineWidth = 1;
  c.strokeRect(leftX, leftY, offW, Math.min(leftH, offH));

  c.fillStyle = INK_SOFT;
  c.font = '12px system-ui, -apple-system, sans-serif';
  c.fillText(
    `场景范围 x ${m.field.extent.x0}..${m.field.extent.x1} · y ${m.field.extent.y0}..${m.field.extent.y1} · 起点 ${m.starts.length} 个 · 每条路径点都带场景坐标与停止原因`,
    leftX,
    leftY + Math.min(leftH, offH) + 22,
  );

  // ---- Right: reference panels ----
  const rx = 1032;
  const panelW = 660;
  drawCheckPanel(c, rx, 88, panelW, 392, '直线匀速参照', '匀直流场: 流线必须是一条直线, 速度恒定。', {
    plotX: rx + 14,
    plotY: 150,
    plotW: 300,
    plotH: 300,
    world: { x0: -120, y0: -70, x1: 120, y1: 70 },
    points: checks.straight.points,
    stopAt: checks.straight.stopAt,
    reference: { kind: 'line', a: checks.straight.start, dir: checks.straight.direction },
    accent: AUTO,
    rows: [
      ['最大横向偏离', `${checks.straight.maxPerpendicular.toFixed(4)} 单位`, checks.straight.maxPerpendicular < 1e-3],
      ['平均速度', `${checks.straight.meanSpeed.toFixed(3)} 单位/秒`, true],
      ['速度波动', `${checks.straight.speedSpread.toFixed(5)}`, checks.straight.speedSpread < 1e-3],
      ['弧长 / 直线距离', checks.straight.lengthRatio.toFixed(3), Math.abs(checks.straight.lengthRatio - 1) < 0.02],
      ['停止位置', `(${checks.straight.stopAt.x.toFixed(1)}, ${checks.straight.stopAt.y.toFixed(1)}) · ${checks.straight.stopCode}`, true],
    ],
  });

  drawCheckPanel(c, rx, 500, panelW, 392, '已知圆参照', '纯切向速度场: 流线必须落在已知半径的圆上。', {
    plotX: rx + 14,
    plotY: 562,
    plotW: 300,
    plotH: 300,
    world: {
      x0: checks.circle.center.x - checks.circle.radius * 1.9,
      y0: checks.circle.center.y - checks.circle.radius * 1.9,
      x1: checks.circle.center.x + checks.circle.radius * 1.9,
      y1: checks.circle.center.y + checks.circle.radius * 1.9,
    },
    points: checks.circle.points,
    stopAt: checks.circle.stopAt,
    reference: { kind: 'circle', center: checks.circle.center, radius: checks.circle.radius },
    accent: LOCKED,
    rows: [
      ['最大径向偏离', `${checks.circle.radialMax.toFixed(5)} 单位`, checks.circle.radialMax < 1e-3],
      ['平均径向偏离', `${checks.circle.radialMean.toFixed(5)} 单位`, checks.circle.radialMean < 1e-3],
      ['累计圈数', checks.circle.turns.toFixed(3), checks.circle.turns < 1.15],
      ['闭合误差', `${checks.circle.closingError.toFixed(4)} 单位`, checks.circle.closed],
      ['停止位置', `(${checks.circle.stopAt.x.toFixed(2)}, ${checks.circle.stopAt.y.toFixed(2)}) · ${checks.circle.stopCode}`, checks.circle.closed],
    ],
  });

  c.fillStyle = INK_SOFT;
  c.font = '11.5px system-ui, -apple-system, sans-serif';
  c.fillText(
    `右侧两套检查在浏览器里即时重跑, 也可离线执行 npm run test / npm run verify 得到同一组数值。导出时间 ${new Date().toLocaleString('zh-CN')}`,
    rx,
    H - 26,
  );
}

type ReferenceGeometry =
  | { kind: 'line'; a: Vec2; dir: Vec2 }
  | { kind: 'circle'; center: Vec2; radius: number };

interface CheckPanelSpec {
  plotX: number;
  plotY: number;
  plotW: number;
  plotH: number;
  world: Rect;
  points: Vec2[];
  stopAt: Vec2;
  reference: ReferenceGeometry;
  accent: string;
  rows: Array<[string, string, boolean]>;
}

function drawCheckPanel(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  title: string,
  subtitle: string,
  spec: CheckPanelSpec,
): void {
  c.fillStyle = PAPER;
  c.fillRect(x, y, w, h);
  c.strokeStyle = '#d9d3c6';
  c.lineWidth = 1;
  c.strokeRect(x, y, w, h);
  c.fillStyle = INK;
  c.font = '600 15px system-ui, -apple-system, sans-serif';
  c.fillText(title, x + 16, y + 26);
  c.fillStyle = INK_SOFT;
  c.font = '11.5px system-ui, -apple-system, sans-serif';
  c.fillText(subtitle, x + 16, y + 45);

  const plot = spec;
  const { plotX: px, plotY: py, plotW: pw, plotH: ph, world } = plot;
  c.fillStyle = '#fdfcf8';
  c.fillRect(px, py, pw, ph);
  c.strokeStyle = '#e1dccf';
  c.strokeRect(px, py, pw, ph);
  const toPx = (p: Vec2): Vec2 => ({
    x: px + ((p.x - world.x0) / (world.x1 - world.x0)) * pw,
    y: py + ph - ((p.y - world.y0) / (world.y1 - world.y0)) * ph,
  });

  c.strokeStyle = '#ebe6da';
  c.lineWidth = 0.7;
  for (let i = 1; i < 4; i += 1) {
    const gx = px + (pw * i) / 4;
    const gy = py + (ph * i) / 4;
    c.beginPath();
    c.moveTo(gx, py);
    c.lineTo(gx, py + ph);
    c.moveTo(px, gy);
    c.lineTo(px + pw, gy);
    c.stroke();
  }

  const ref = plot.reference;
  c.strokeStyle = '#b7b1a4';
  c.lineWidth = 2;
  if (ref.kind === 'line') {
    const a = toPx(ref.a);
    const b = toPx({ x: world.x1, y: ref.a.y });
    c.beginPath();
    c.moveTo(a.x, a.y);
    c.lineTo(b.x, b.y);
    c.stroke();
  } else {
    const cp = toPx(ref.center);
    const rPx = (ref.radius / (world.x1 - world.x0)) * pw;
    c.beginPath();
    c.arc(cp.x, cp.y, rPx, 0, Math.PI * 2);
    c.stroke();
  }

  if (plot.points.length > 1) {
    c.strokeStyle = plot.accent;
    c.lineWidth = 2;
    c.lineJoin = 'round';
    c.beginPath();
    plot.points.forEach((p, i) => {
      const s = toPx(p);
      if (i === 0) c.moveTo(s.x, s.y);
      else c.lineTo(s.x, s.y);
    });
    c.stroke();
    // Start marker.
    const st = toPx(plot.points[0]!);
    c.fillStyle = plot.accent;
    c.beginPath();
    c.arc(st.x, st.y, 4.2, 0, Math.PI * 2);
    c.fill();
  }
  // Stop marker: hollow ring with the 2px surface ring, plus a small label.
  const sp = toPx(plot.stopAt);
  const onEdge = sp.x < px + 2 || sp.x > px + pw - 2 || sp.y < py + 2 || sp.y > py + ph - 2;
  c.fillStyle = PAPER;
  c.beginPath();
  c.arc(sp.x, sp.y, 4.4, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = plot.accent;
  c.lineWidth = 1.8;
  c.stroke();
  c.fillStyle = INK_SOFT;
  c.font = '10.5px system-ui, -apple-system, sans-serif';
  c.textAlign = onEdge ? 'right' : 'left';
  c.fillText(
    `停 (${plot.stopAt.x.toFixed(1)}, ${plot.stopAt.y.toFixed(1)})`,
    onEdge ? sp.x - 8 : sp.x + 8,
    sp.y - 6,
  );
  c.textAlign = 'left';

  // Stat rows.
  const statsX = px + pw + 18;
  const statsW = w - (pw + 18) - 32;
  let ry = py + 14;
  for (const [label, value, ok] of plot.rows) {
    c.fillStyle = INK_SOFT;
    c.font = '11.5px system-ui, -apple-system, sans-serif';
    c.fillText(label, statsX, ry);
    c.fillStyle = ok ? '#0b6b0b' : '#a52d2d';
    c.font = '600 11.5px system-ui, -apple-system, sans-serif';
    c.textAlign = 'right';
    c.fillText(value, statsX + statsW, ry);
    c.textAlign = 'left';
    c.strokeStyle = '#e8e2d6';
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(statsX, ry + 9);
    c.lineTo(statsX + statsW, ry + 9);
    c.stroke();
    ry += 44;
  }
}

export { distance };
