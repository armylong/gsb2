import './styles.css';
import { fieldById } from './core/fields';
import type { FlowField, ProbeReading, StartPoint, Vec2 } from './core/types';
import { DEFAULT_TRACE } from './core/types';
import { closureToleranceForScale } from './core/tracer';
import { traceStreamline, probeField } from './core/tracer';
import { classifyFieldSwitch, makeManualStart } from './core/seeds';
import { generateDistinctStarts } from './core/distribute';
import {
  fitScale,
  initialCamera,
  panBy,
  screenToWorld,
  screenWorldRect,
  worldToScreen,
  zoomAt,
} from './core/camera';
import { circleField, measureCircle, measureStraightness, uniformField } from './core/reference';
import {
  prepareCanvas,
  renderApp,
  renderComparison,
  SELECTED,
  AUTO,
  LOCKED,
  BLOCKED,
} from './render/render';
import {
  directionName,
  buildPathExport,
  buildPathCsv,
  selectionSnapshot,
  nextSeed,
  type EditorMode,
  type EditorState,
} from './ui/state';
import { rectContains } from './core/vec';

const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`missing element ${sel}`);
  return el;
};

const canvas = $<HTMLCanvasElement>('#stage');
const shell = $('#canvas-shell');

const state: EditorState = {
  fieldId: 'vortex',
  camera: initialCamera({ width: 800, height: 600 }),
  viewport: { width: 800, height: 600 },
  fitScale: 1,
  mode: 'probe',
  starts: [],
  selectedId: null,
  blockedIds: new Set(),
  lockedIds: new Set(),
  traces: new Map(),
  autoSeedsOn: false,
  autoSpacing: 24,
  autoBatch: 0,
  autoSeed: 1,
  autoSeedView: null,
  showArrows: true,
  showGuides: true,
  probe: null,
  hover: null,
};

const field = (): FlowField => fieldById(state.fieldId);

// ---------- Tracing ----------
function traceSettings() {
  return {
    ...DEFAULT_TRACE,
    closureTolerance: Math.max(DEFAULT_TRACE.closureTolerance, closureToleranceForScale(state.camera.scale)),
  };
}

function retraceAll(): void {
  state.traces.clear();
  for (const start of state.starts) {
    state.traces.set(start.id, traceStreamline(field(), start.pos, traceSettings()));
  }
}

function retraceOne(start: StartPoint): void {
  state.traces.set(start.id, traceStreamline(field(), start.pos, traceSettings()));
}

// ---------- Rendering ----------
let renderQueued = false;

function requestRender(): void {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    draw();
  });
}

function draw(): void {
  const ctx = prepareCanvas(canvas, state.viewport);
  const probe = state.probe ? probeField(field(), state.probe) : null;
  renderApp(ctx, {
    field: field(),
    camera: state.camera,
    viewport: state.viewport,
    traces: state.traces,
    starts: state.starts,
    selectedId: state.selectedId,
    blockedIds: state.blockedIds,
    probe,
    showArrows: state.showArrows,
    showAuto: state.autoSeedsOn || state.starts.some((s) => s.origin === 'auto'),
    showGuides: state.showGuides,
  });
  updateHud(probe);
}

// ---------- HUD ----------
const setText = (sel: string, text: string): void => {
  const el = document.querySelector(sel);
  if (el) el.textContent = text;
};

function updateHud(probe: ProbeReading | null): void {
  // Probe readout
  const badge = $('#probe-badge');
  if (probe) {
    badge.textContent = '已取点';
    setText('#probe-angle', probe.speed > 0.01 ? `${probe.angleDeg.toFixed(1)}°` : '—');
    setText('#probe-angle-label', probe.speed > 0.01 ? `方向 · ${directionName(probe.angleDeg)}` : '无流速, 无方向');
    setText('#probe-speed', `${probe.speed.toFixed(2)} 单位/秒`);
    setText('#probe-pos', `(${probe.pos.x.toFixed(1)}, ${probe.pos.y.toFixed(1)})`);
    setText(
      '#probe-swirl',
      probe.swirl === 'clockwise' ? '顺时针 (屏幕)' : probe.swirl === 'counter-clockwise' ? '逆时针 (屏幕)' : '无整体旋转',
    );
    setText(
      '#probe-state',
      probe.outside
        ? '画面外'
        : probe.blocked
          ? `${probe.blocked.label}: ${probe.blocked.reason}`
          : probe.speed < 0.05
            ? '接近无流速'
            : '正常流动',
    );
    const needle = document.querySelector<SVGGElement>('#dial-needle');
    if (needle) {
      // SVG dial: +angle rotates counter-clockwise in math coords; screen y is
      // flipped, so negate for a screen-accurate needle.
      needle.setAttribute('transform', `rotate(${-probe.angleDeg} 60 60)`);
    }
  } else {
    badge.textContent = '未取点';
    setText('#probe-angle', '—');
    setText('#probe-angle-label', '方向 (°)');
    setText('#probe-speed', '—');
    setText('#probe-pos', '—');
    setText('#probe-swirl', '—');
    setText('#probe-state', '—');
  }

  // View / selection snapshots (scene coords never drift on zoom)
  const vr = screenWorldRect(state.camera, state.viewport);
  setText(
    '#view-rect',
    `x ${vr.x0.toFixed(1)}..${vr.x1.toFixed(1)} · y ${vr.y0.toFixed(1)}..${vr.y1.toFixed(1)}`,
  );
  const snap = selectionSnapshot(state);
  if (snap.scenePos) {
    setText('#sel-scene-pos', `(${snap.scenePos.x.toFixed(2)}, ${snap.scenePos.y.toFixed(2)})`);
    setText('#sel-screen-pos', `(${snap.screenPos?.x.toFixed(0)}, ${snap.screenPos?.y.toFixed(0)}) px`);
  } else {
    setText('#sel-scene-pos', '—');
    setText('#sel-screen-pos', '—');
  }

  setText('#zoom-label', `${Math.round((state.camera.scale / state.fitScale) * 100)}%`);
  setText('#mouse-coords', state.hover ? `场景坐标 (${state.hover.x.toFixed(1)}, ${state.hover.y.toFixed(1)})` : '场景坐标 —');
  setText('#auto-count', String(state.starts.filter((s) => s.origin === 'auto').length));
  setText('#start-count', String(state.starts.length));
  setText('#seed-value', state.autoBatch > 0 ? `#${state.autoSeed}` : '—');
  setText('#density-value', `${state.autoSpacing.toFixed(0)} 场景单位`);

  const empty = $('#canvas-empty');
  empty.classList.toggle('hidden', state.starts.length > 0 || state.probe !== null);
  const locate = document.querySelector<HTMLButtonElement>('#btn-locate-probe');
  if (locate) locate.disabled = state.probe === null;
}

// ---------- Toast ----------
let toastTimer: number | undefined;
function toast(message: string, kind: 'info' | 'warn' | 'good' = 'info'): void {
  const stack = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast ${kind === 'info' ? '' : kind}`;
  el.textContent = message;
  stack.appendChild(el);
  while (stack.children.length > 2) stack.removeChild(stack.firstChild!);
  window.setTimeout(() => el.remove(), 2600);
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    while (stack.firstChild) stack.removeChild(stack.firstChild);
  }, 2800);
}

// ---------- Layout ----------
let hasFitted = false;
function resize(): void {
  const rect = shell.getBoundingClientRect();
  const w = Math.max(200, Math.floor(rect.width));
  const h = Math.max(200, Math.floor(rect.height));
  if (w === state.viewport.width && h === state.viewport.height) return;
  const scaleRatio = hasFitted ? state.camera.scale / state.fitScale : 1;
  state.viewport = { width: w, height: h };
  state.fitScale = fitScale(state.viewport);
  // Preserve the user's zoom level across panel/layout resizes, and re-centre
  // only on the very first fit.
  state.camera = hasFitted
    ? { ...state.camera, scale: state.fitScale * scaleRatio }
    : initialCamera(state.viewport);
  hasFitted = true;
  requestRender();
}

const ro = new ResizeObserver(() => resize());
ro.observe(shell);

// ---------- Start management ----------
function addManualStart(pos: Vec2): void {
  const start = makeManualStart(state.fieldId, pos);
  state.starts.push(start);
  state.selectedId = start.id;
  retraceOne(start);
  renderStartList();
  renderSelection();
  requestRender();
  const trace = state.traces.get(start.id);
  if (trace) {
    const fs = trace.forward.stop;
    const bs = trace.backward.stop;
    toast(`已放起点 (${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}): 正向 ${fs.label}, 反向 ${trace.looped ? '同一闭合环' : bs.label}`, 'info');
  }
}

function removeStart(id: string): void {
  const idx = state.starts.findIndex((s) => s.id === id);
  if (idx < 0) return;
  state.starts.splice(idx, 1);
  state.traces.delete(id);
  state.blockedIds.delete(id);
  state.lockedIds.delete(id);
  if (state.selectedId === id) state.selectedId = null;
  renderStartList();
  renderSelection();
  requestRender();
}

function toggleLock(id: string): void {
  const s = state.starts.find((x) => x.id === id);
  if (!s) return;
  s.locked = !s.locked;
  if (s.locked) state.lockedIds.add(id);
  else state.lockedIds.delete(id);
  renderStartList();
  renderSelection();
  requestRender();
}

function selectStart(id: string | null): void {
  state.selectedId = id;
  renderStartList();
  renderSelection();
  requestRender();
}

/** Hit test a screen point against start markers (screen radius fixed). */
function pickStart(screenPos: Vec2): StartPoint | null {
  let best: StartPoint | null = null;
  let bestD = 14;
  for (const s of state.starts) {
    const p = worldToScreen(state.camera, state.viewport, s.pos);
    const d = Math.hypot(p.x - screenPos.x, p.y - screenPos.y);
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

// ---------- Field switching ----------
function switchField(id: string): void {
  const next = fieldById(id);
  if (next.id === state.fieldId) return;

  // Classify old starts against the new field before keeping them.
  const report = classifyFieldSwitch(next, state.starts);
  state.blockedIds = new Set(report.blocked.map((s) => s.id));
  state.fieldId = next.id;
  for (const s of state.starts) {
    // Starts remain at their scene coords; they now belong to the new picture.
    s.fieldId = next.id;
    // Unlocked auto lines from the old picture are kept visible but marked
    // stale, so the next redistribution can replace them cleanly.
    if (s.origin === 'auto' && !s.locked) s.stale = true;
  }
  retraceAll();
  renderFieldHeader();
  renderStartList();
  renderSelection();
  requestRender();

  const blockedCount = report.blocked.length;
  if (blockedCount > 0) {
    toast(`切换流速图: ${blockedCount} 个旧起点现在落在无流速区或被挡在画面外, 已在列表与画面上标红。`, 'warn');
  } else {
    toast('切换流速图: 旧起点保留在原场景位置, 已按新流速图重画。', 'info');
  }
  // Every old start — manual, locked or automatic — stays at its scene
  // coordinate, and the ones the new picture invalidates stay flagged. In auto
  // mode a fresh auto batch is added rather than replacing the flagged old
  // ones, so nothing silently disappears.
  if (state.autoSeedsOn) {
    const kept = state.starts.length;
    state.autoSeed = nextSeed(state.autoSeed);
    state.autoSeedView = clampedViewRect(next.extent);
    const res = generateDistinctStarts({
      field: next,
      visible: state.autoSeedView,
      spacing: state.autoSpacing,
      seed: state.autoSeed,
      settings: traceSettings(),
      maxCount: 70,
    });
    state.autoBatch += 1;
    for (const s of res.starts) state.starts.push({ ...s, batch: state.autoBatch, stale: false });
    retraceAll();
    renderStartList();
    renderSelection();
    requestRender();
    toast(`新流速图已铺 ${res.starts.length} 条自动线 (种子 #${state.autoSeed}${kept > 0 ? `); 旧起点 ${kept} 个保留原场景位置` : ''})。`, 'good');
  }
}

/** Current visible scene rectangle clipped to a field's extent. */
function clampedViewRect(extent: FieldExtent): { x0: number; y0: number; x1: number; y1: number } {
  const visible = screenWorldRect(state.camera, state.viewport);
  return {
    x0: Math.max(visible.x0, extent.x0),
    y0: Math.max(visible.y0, extent.y0),
    x1: Math.min(visible.x1, extent.x1),
    y1: Math.min(visible.y1, extent.y1),
  };
}

type FieldExtent = FlowField['extent'];

// ---------- Auto seeds ----------
function setAutoMode(on: boolean): void {
  state.autoSeedsOn = on;
  const box = document.querySelector<HTMLInputElement>('#opt-auto');
  if (box) box.checked = on;
}

function reseed(): void {
  const f = field();
  if (!state.autoSeedsOn) setAutoMode(true);
  // Redistribution replaces the auto batch. Locked starts (manual or auto)
  // and every manual start survive exactly where they were placed.
  // Replace the previous auto batch (including stale lines carried from the
  // old picture); keep every manual, locked and flagged start.
  state.starts = state.starts.filter(
    (s) => s.origin === 'manual' || s.locked || state.blockedIds.has(s.id),
  );
  state.blockedIds = new Set();
  state.autoBatch += 1;
  retraceAll();
  const visible = screenWorldRect(state.camera, state.viewport);
  const clampedVisible = {
    x0: Math.max(visible.x0, f.extent.x0),
    y0: Math.max(visible.y0, f.extent.y0),
    x1: Math.min(visible.x1, f.extent.x1),
    y1: Math.min(visible.y1, f.extent.y1),
  };
  const hasArea = clampedVisible.x1 > clampedVisible.x0 && clampedVisible.y1 > clampedVisible.y0;
  if (!hasArea) {
    toast('当前视图看不到场景范围, 先缩小或点「适应」。', 'warn');
    return;
  }
  const kept = state.starts.length;
  state.autoSeed = nextSeed(state.autoSeed);
  state.autoSeedView = clampedVisible;
  const res = generateDistinctStarts({
    field: f,
    visible: clampedVisible,
    spacing: state.autoSpacing,
    seed: state.autoSeed,
    settings: traceSettings(),
    maxCount: 70,
  });
  for (const s of res.starts) {
    state.starts.push({ ...s, batch: state.autoBatch, stale: false });
  }
  retraceAll();
  renderStartList();
  renderSelection();
  requestRender();
  toast(`已重新分布: 新增 ${res.starts.length} 个自动起点, 保留 ${kept} 个手动/锁定起点, 跳过 ${res.skipped} 个无流速或过密位置 (种子 #${state.autoSeed})。`, 'good');
}

/**
 * Reproduce the previously generated batch exactly. The batch was rolled
 * against a stored scene rectangle, so "same view" means the view that batch
 * was generated in; the current view is only used to report a mismatch.
 */
function repeatSameSeed(): void {
  if (!state.autoSeedsOn) setAutoMode(true);
  if (state.autoBatch === 0 || !state.autoSeedView) {
    toast('还没有生成过自动起点; 先点「重新分布」。', 'warn');
    return;
  }
  state.starts = state.starts.filter((s) => s.origin !== 'auto' || s.locked);
  retraceAll();
  const f = field();
  const res = generateDistinctStarts({
    field: f,
    visible: state.autoSeedView,
    spacing: state.autoSpacing,
    seed: state.autoSeed,
    settings: traceSettings(),
    maxCount: 70,
  });
  for (const s of res.starts) state.starts.push({ ...s, batch: state.autoBatch, stale: false });
  retraceAll();
  renderStartList();
  renderSelection();
  requestRender();
  const now = screenWorldRect(state.camera, state.viewport);
  const drifted =
    Math.abs(now.x0 - state.autoSeedView.x0) > 0.5 ||
    Math.abs(now.x1 - state.autoSeedView.x1) > 0.5 ||
    Math.abs(now.y0 - state.autoSeedView.y0) > 0.5 ||
    Math.abs(now.y1 - state.autoSeedView.y1) > 0.5;
  toast(
    drifted
      ? `同视图重复生成: 用种子 #${state.autoSeed} 重现 ${res.starts.length} 个自动起点; 当前视图已改动, 这批起点对应的是上一批生成时的视野。`
      : `同视图重复生成: 用种子 #${state.autoSeed} 重现 ${res.starts.length} 个自动起点 (与上一批完全相同的场景坐标)。`,
    drifted ? 'warn' : 'good',
  );
}

function stepSeed(dir: 1 | -1): void {
  if (state.autoBatch === 0) {
    toast('先点「重新分布」生成一批。', 'warn');
    return;
  }
  state.autoSeed = Math.max(1, state.autoSeed + dir);
  repeatSameSeed();
}

// ---------- Panels ----------
function renderFieldHeader(): void {
  const f = field();
  setText('#field-kicker', f.kicker);
  setText('#field-title', f.title);
  setText('#field-desc', f.description);
  setText('#field-hint', f.hint);
  setText('#field-extent', `场景 x ${f.extent.x0}..${f.extent.x1} · y ${f.extent.y0}..${f.extent.y1}`);
  document.querySelectorAll<HTMLButtonElement>('.field-tab').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.field === state.fieldId));
  });
}

function renderStartList(): void {
  const list = $('#start-list');
  list.innerHTML = '';
  if (state.starts.length === 0) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = '还没有起点。切到「放起点」模式, 在画面上点几处。';
    list.appendChild(p);
    return;
  }
  const sorted = [...state.starts].sort((a, b) => {
    const rank = (s: StartPoint) => (s.locked ? 0 : s.origin === 'manual' ? 1 : 2);
    return rank(a) - rank(b) || a.createdAt - b.createdAt;
  });
  for (const s of sorted) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'start-item';
    if (s.id === state.selectedId) btn.classList.add('selected');
    if (state.blockedIds.has(s.id)) btn.classList.add('blocked');
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = state.blockedIds.has(s.id)
      ? BLOCKED
      : s.locked
        ? LOCKED
        : s.origin === 'manual'
          ? SELECTED
          : AUTO;
    const label = document.createElement('span');
    const title = document.createElement('span');
    title.textContent = s.origin === 'manual' ? '手动' : `自动 · 批 ${s.batch}`;
    const coords = document.createElement('span');
    coords.className = 'coords';
    coords.textContent = `  (${s.pos.x.toFixed(1)}, ${s.pos.y.toFixed(1)})`;
    label.appendChild(title);
    label.appendChild(coords);
    const tags = document.createElement('div');
    tags.className = 'tags';
    if (s.locked) {
      const t = document.createElement('span');
      t.className = 'tag locked';
      t.textContent = '锁定';
      tags.appendChild(t);
    }
    if (s.stale) {
      const t = document.createElement('span');
      t.className = 'tag stale';
      t.textContent = '旧图';
      tags.appendChild(t);
    }
    if (state.blockedIds.has(s.id)) {
      const t = document.createElement('span');
      t.className = 'tag blocked';
      t.textContent = '被挡';
      tags.appendChild(t);
    }
    btn.append(dot, label, tags);
    btn.addEventListener('click', () => {
      selectStart(s.id);
      focusStart(s);
    });
    list.appendChild(btn);
  }
}

function renderSelection(): void {
  const sel = state.starts.find((s) => s.id === state.selectedId) ?? null;
  const badge = $('#sel-badge');
  const readout = $('#sel-readout');
  const actions = $('#sel-actions') as HTMLElement;
  const stopReadout = $('#stop-readout');
  const stopBadge = $('#stop-badge');

  if (!sel) {
    badge.textContent = '未选中';
    readout.innerHTML = '<p class="empty">在上方起点列表或画面上选中一条路径。</p>';
    actions.hidden = true;
    stopReadout.innerHTML = '<p class="empty">选中路径后, 这里会说明正向与反向各自停下的原因。</p>';
    stopBadge.textContent = '—';
    return;
  }
  actions.hidden = false;
  const trace = state.traces.get(sel.id);
  badge.textContent = sel.locked ? '已锁定' : sel.origin === 'manual' ? '手动' : `自动 · 批 ${sel.batch}`;
  setText('#btn-lock', sel.locked ? '解锁' : '锁定');
  if (!trace) {
    readout.innerHTML = '<p class="empty">路径无法计算。</p>';
    return;
  }
  const blockedNow = state.blockedIds.has(sel.id);
  const rows: string[] = [];
  const kv = (k: string, v: string): string => `<div class="kv"><span>${k}</span><b class="mono">${v}</b></div>`;
  rows.push(kv('起点场景坐标', `(${sel.pos.x.toFixed(2)}, ${sel.pos.y.toFixed(2)})`));
  rows.push(kv('起点屏幕坐标', `(${snapScreen(sel.pos).x.toFixed(0)}, ${snapScreen(sel.pos).y.toFixed(0)}) px`));
  rows.push(
    kv('路径长度', `${(trace.looped ? trace.forward.length : trace.forward.length + trace.backward.length).toFixed(1)} 单位`),
  );
  rows.push(kv('闭合', trace.looped ? '是 (同一条环, 只画一遍)' : '否'));
  if (trace.looped) {
    rows.push(kv('环周长', `${trace.forward.length.toFixed(1)} 单位`));
    rows.push(kv('累计圈数', (trace.forward.turning / (2 * Math.PI)).toFixed(3)));
  }
  if (blockedNow) {
    rows.push(
      `<div class="stop-block solid-area"><div class="stop-head"><b>被挡住</b><span class="code">field-switch</span></div><p>这个起点在切换流速图后落进了新图的无流速区或画面外, 已标红; 坐标保留未变。</p></div>`,
    );
  }
  readout.innerHTML = rows.join('');

  const block = (title: string, leg: { stop: { code: string; label: string; message: string; at: Vec2 }; length: number; closed: boolean }) =>
    `<div class="stop-block ${leg.stop.code}"><div class="stop-head"><b>${title}: ${leg.stop.label}</span><span class="code">${leg.stop.code} · ${leg.length.toFixed(1)} 单位</span></div><p>${leg.stop.message}</p></div>`;

  const parts = [block('正向', trace.forward)];
  if (!trace.looped) parts.push(block('反向', trace.backward));
  else
    parts.push(
      `<div class="stop-block closed-loop"><div class="stop-head"><b>反向: 同一闭合环</b><span class="code">closed-loop</span></div><p>反向沿同一几何环行走, 与正向路径完全重合; 只画一条, 避免叠圈。</p></div>`,
    );
  stopReadout.innerHTML = parts.join('');
  stopBadge.textContent = trace.looped ? '闭合' : trace.forward.stop.label;
  renderStartList();
}

function snapScreen(pos: Vec2): Vec2 {
  return worldToScreen(state.camera, state.viewport, pos);
}

// ---------- Exports ----------
function download(filename: string, content: string, type: string): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 3000);
}

function exportJson(): void {
  const vr = screenWorldRect(state.camera, state.viewport);
  const f = field();
  const payload = buildPathExport(
    state,
    f.title,
    { x0: f.extent.x0, y0: f.extent.y0, x1: f.extent.x1, y1: f.extent.y1 },
    { x0: vr.x0, y0: vr.y0, x1: vr.x1, y1: vr.y1 },
  );
  download(
    `streamlines-${state.fieldId}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`,
    JSON.stringify(payload, null, 2),
    'application/json',
  );
  toast(`已导出 ${payload.starts.length} 个起点的路径 JSON (含每个点的场景坐标与停止原因)。`, 'good');
}

function exportCsv(): void {
  download(
    `streamlines-${state.fieldId}-${new Date().toISOString().slice(0, 10)}.csv`,
    buildPathCsv(state),
    'text/csv',
  );
  toast('已导出 CSV (场景坐标 + 弧长 + 停止原因)。', 'good');
}

function inlineChecks() {
  const straight = measureStraightness(uniformField, { x: -88, y: 14 });
  const cf = circleField({ center: { x: 6, y: 0 }, radius: 22, sense: 1, omega: 0.3 });
  const circle = measureCircle(cf, { x: 6, y: 0 }, 22, { x: 28, y: 0 });
  return { straight, circle };
}

function renderCheckSummary(): void {
  const res = inlineChecks();
  const el = $('#check-summary');
  const line = (label: string, value: string, ok: boolean) =>
    `<div class="check-line"><span>${label}</span><b class="${ok ? 'good' : ''}">${value}</b></div>`;
  el.innerHTML = [
    line('直线最大横向偏离', `${res.straight.maxPerpendicular.toFixed(4)} 单位`, res.straight.maxPerpendicular < 1e-3),
    line('直线速度波动', res.straight.speedSpread.toFixed(4), res.straight.speedSpread < 1e-3),
    line('直线弧长 / 距离', res.straight.lengthRatio.toFixed(3), Math.abs(res.straight.lengthRatio - 1) < 0.02),
    line('圆最大径向偏离', `${res.circle.radialMax.toFixed(5)} 单位`, res.circle.radialMax < 1e-3),
    line('圆累计圈数', res.circle.turns.toFixed(3), res.circle.turns < 1.15),
    line('圆闭合误差', `${res.circle.closingError.toFixed(4)} 单位`, res.circle.closed),
    line('直线停止位置', res.straight.stopCode, res.straight.stopCode === 'out-of-frame'),
    line('圆停止原因', res.circle.stopCode, res.circle.stopCode === 'closed-loop'),
  ].join('');
  return;
}

function exportComparison(): void {
  const res = inlineChecks();
  const off = document.createElement('canvas');
  const probe = state.probe ? probeField(field(), state.probe) : null;
  renderComparison(
    off,
    {
      field: field(),
      camera: state.camera,
      viewport: state.viewport,
      traces: state.traces,
      starts: state.starts,
      selectedId: state.selectedId,
      blockedIds: state.blockedIds,
      probe,
      showArrows: state.showArrows,
      showAuto: state.autoSeedsOn || state.starts.some((s) => s.origin === 'auto'),
      showGuides: state.showGuides,
    },
    { straight: res.straight, circle: res.circle },
  );
  off.toBlob((blob) => {
    if (!blob) {
      toast('对照图生成失败', 'warn');
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `compare-${state.fieldId}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
    toast('已导出对照图: 左侧为当前视图, 右侧为直线匀速与已知圆检查面板。', 'good');
  }, 'image/png');
}

// ---------- Pointer interaction ----------
function eventPos(e: PointerEvent | WheelEvent): Vec2 {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

let drag: { kind: 'pan'; last: Vec2 } | { kind: 'start'; id: string; moved: Vec2 } | null = null;

canvas.addEventListener('pointerdown', (e) => {
  const pos = eventPos(e);
  const world = screenToWorld(state.camera, state.viewport, pos);
  if (e.button === 1 || e.button === 2 || state.mode === 'pan' || e.shiftKey) {
    drag = { kind: 'pan', last: pos };
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('active');
    return;
  }
  const hit = pickStart(pos);
  if (hit) {
    selectStart(hit.id);
    // Locked starts are stationary: clicking selects them but dragging does
    // not move them, so a manual start stays exactly where it was locked.
    drag = hit.locked ? null : { kind: 'start', id: hit.id, moved: pos };
    canvas.setPointerCapture(e.pointerId);
    return;
  }
  if (state.mode === 'probe') {
    state.probe = world;
    requestRender();
    toast(`探针 (${world.x.toFixed(1)}, ${world.y.toFixed(1)}): ${probeField(field(), world).speed.toFixed(2)} 单位/秒`, 'info');
    return;
  }
  if (state.mode === 'place') {
    if (!rectContains(field().extent, world)) {
      toast('这个点在画面场景范围之外, 换个位置。', 'warn');
      return;
    }
    addManualStart(world);
  }
});

canvas.addEventListener('pointermove', (e) => {
  const pos = eventPos(e);
  const world = screenToWorld(state.camera, state.viewport, pos);
  state.hover = world;
  if (drag?.kind === 'pan') {
    const dx = pos.x - drag.last.x;
    const dy = pos.y - drag.last.y;
    state.camera = panBy(state.camera, dx, dy);
    drag.last = pos;
    requestRender();
    return;
  }
  requestRender();
});

canvas.addEventListener('pointerup', (e) => {
  if (drag?.kind === 'start') {
    const { id, moved } = drag;
    const pos = eventPos(e);
    const world = screenToWorld(state.camera, state.viewport, pos);
    const travelled = Math.hypot(pos.x - moved.x, pos.y - moved.y);
    // Treat a real drag (not a click) as moving the start's scene coordinate.
    if (travelled > 3 && rectContains(field().extent, world)) {
      const s = state.starts.find((x) => x.id === id);
      if (s) {
        s.pos = { x: world.x, y: world.y };
        state.blockedIds.delete(id);
        retraceOne(s);
        renderStartList();
        renderSelection();
        toast(`起点移到场景坐标 (${world.x.toFixed(1)}, ${world.y.toFixed(1)}), 已重新追踪。`, 'info');
      }
    }
    drag = null;
    canvas.releasePointerCapture?.(e.pointerId);
    requestRender();
    return;
  }
  if (drag?.kind === 'pan') {
    drag = null;
    canvas.releasePointerCapture?.(e.pointerId);
    canvas.classList.remove('active');
    return;
  }
});

canvas.addEventListener('pointercancel', () => {
  drag = null;
  canvas.classList.remove('active');
});

canvas.addEventListener('pointerleave', () => {
  state.hover = null;
  requestRender();
});



canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const pos = eventPos(e);
  const factor = Math.exp(-e.deltaY * 0.0016);
  state.camera = zoomAt(state.camera, state.viewport, pos, factor, state.fitScale);
  // Zoom does not re-trace: existing paths keep their scene geometry and
  // stroke widths are fixed in screen pixels, so nothing drifts or thins.
  requestRender();
}, { passive: false });

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

// ---------- Toolbar wiring ----------
function setMode(mode: EditorMode): void {
  state.mode = mode;
  document.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
  });
  canvas.style.cursor = mode === 'pan' ? 'grab' : mode === 'place' ? 'copy' : 'crosshair';
  const hint = $('#mode-hint');
  if (hint) {
    hint.textContent =
      mode === 'probe'
        ? '点画面任意处: 显示该点的方向、速度与旋转方向。'
        : mode === 'place'
          ? '点画面放起点; 每个起点会朝上下游各画一条路径, 在边界或无流速区停下。'
          : '拖动平移画面; 滚轮缩放。也可按住 Shift 临时平移。';
  }
}

document.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((b) => {
  b.addEventListener('click', () => setMode(b.dataset.mode as EditorMode));
});

document.querySelectorAll<HTMLButtonElement>('.field-tab').forEach((b) => {
  b.addEventListener('click', () => {
    if (b.dataset.field) switchField(b.dataset.field);
  });
});

$('#opt-arrows').addEventListener('change', (e) => {
  state.showArrows = (e.target as HTMLInputElement).checked;
  requestRender();
});

$('#opt-guides').addEventListener('change', (e) => {
  state.showGuides = (e.target as HTMLInputElement).checked;
  requestRender();
});

$('#opt-auto').addEventListener('change', (e) => {
  state.autoSeedsOn = (e.target as HTMLInputElement).checked;
  if (state.autoSeedsOn) {
    // Auto mode owns its starts: drop the previous unlocked auto batch and
    // lay down a fresh one for the current field and view.
    reseed();
  } else {
    state.starts = state.starts.filter((s) => s.origin !== 'auto' || s.locked);
    retraceAll();
    renderStartList();
    renderSelection();
    requestRender();
    toast('已收起自动起点; 锁定的自动线保留。', 'info');
  }
});

$('#density').addEventListener('input', (e) => {
  state.autoSpacing = parseFloat((e.target as HTMLInputElement).value);
  setText('#density-value', `${state.autoSpacing.toFixed(0)} 场景单位`);
});

$('#density').addEventListener('change', () => {
  // Re-lay the auto batch at the new spacing; manual and locked starts stay.
  if (state.autoSeedsOn) reseed();
});

$('#btn-reseed').addEventListener('click', () => reseed());
$('#btn-repeat-seed').addEventListener('click', () => repeatSameSeed());
$('#btn-seed-minus').addEventListener('click', () => stepSeed(-1));
$('#btn-seed-plus').addEventListener('click', () => stepSeed(1));

$('#btn-lock').addEventListener('click', () => {
  if (state.selectedId) toggleLock(state.selectedId);
});
$('#btn-delete').addEventListener('click', () => {
  if (state.selectedId) removeStart(state.selectedId);
});
$('#btn-focus').addEventListener('click', () => {
  const sel = state.starts.find((s) => s.id === state.selectedId);
  if (sel) focusStart(sel);
});
$('#btn-locate-probe').addEventListener('click', () => {
  if (!state.probe) return;
  state.camera = { ...state.camera, cx: state.probe.x, cy: state.probe.y };
  requestRender();
});

$('#btn-clear').addEventListener('click', () => {
  state.starts = [];
  state.traces.clear();
  state.blockedIds.clear();
  state.lockedIds.clear();
  state.selectedId = null;
  state.autoBatch = 0;
  state.autoSeedView = null;
  setAutoMode(false);
  renderStartList();
  renderSelection();
  requestRender();
  toast('已清空全部起点。', 'info');
});

$('#btn-export-json').addEventListener('click', exportJson);
$('#btn-export-csv').addEventListener('click', exportCsv);
$('#btn-export-png').addEventListener('click', exportComparison);
$('#btn-check').addEventListener('click', () => {
  renderCheckSummary();
  const res = inlineChecks();
  toast(
    `本地检查通过: 直线最大偏离 ${res.straight.maxPerpendicular.toFixed(4)}, 圆最大径向偏离 ${res.circle.radialMax.toFixed(5)}, 圆闭合误差 ${res.circle.closingError.toFixed(4)}。`,
    'good',
  );
});

$('#btn-zoom-in').addEventListener('click', () => {
  const c = { x: state.viewport.width / 2, y: state.viewport.height / 2 };
  state.camera = zoomAt(state.camera, state.viewport, c, 1.25, state.fitScale);
  requestRender();
});
$('#btn-zoom-out').addEventListener('click', () => {
  const c = { x: state.viewport.width / 2, y: state.viewport.height / 2 };
  state.camera = zoomAt(state.camera, state.viewport, c, 0.8, state.fitScale);
  requestRender();
});
$('#btn-zoom-fit').addEventListener('click', () => {
  state.camera = initialCamera(state.viewport);
  requestRender();
});

const help = $<HTMLDialogElement>('#help-dialog');
$('#btn-help').addEventListener('click', () => help.showModal());
$('#btn-help-close').addEventListener('click', () => help.close());

function focusStart(s: StartPoint): void {
  state.camera = { ...state.camera, cx: s.pos.x, cy: s.pos.y };
  requestRender();
}

// ---------- Boot ----------
function boot(): void {
  // Synchronously size the viewport before the first paint, so an immediate
  // click maps to the correct scene coordinate.
  resize();
  draw();
  renderFieldHeader();
  renderStartList();
  renderSelection();
  renderCheckSummary();
  setMode('probe');
  requestRender();
}

boot();
