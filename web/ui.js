// Always-loaded UI: drag a paper ruler, switch units, type or key in a value.
// Geometry is read once per gesture (pointerdown / replay start); moves are math +
// transform paints, so no frame does read→write→read against unflushed layout.

import {
  PX_PER_MM, SCALE_MM, PAD, RULER_W, RULER_H,
  UNIT_CYCLE, UNIT_NAME, toUnit, fromUnit, formatValue, formatReading, formatLabel, clampMm,
} from './ruler.js';

const LABEL_SNAP = { mm: 10, cm: 10, in: 12.7 }; // 12.7mm = 0.5in
const LABEL_MAX = 25;           // enough slots for 10mm spacing over 0..120mm
const r2 = (v) => Math.round(v * 100) / 100;

export function mountRuler(root, { onReading, onGesture, log, variant = 'clean' } = {}) {
  root.innerHTML = `
    <div class="wrap">
      <div class="stage" id="stage">
        <div class="stage-hint" id="stageHint">悬停读刻度 · 按住拖动纸尺 · 方向键微调 · ⌘U 切单位</div>
        <div class="paper" id="paper" tabindex="0" role="slider"
             aria-valuemin="0" aria-valuemax="120" aria-valuenow="0"
             aria-label="可拖动的纸尺">
          <div class="ticks" id="ticks" aria-hidden="true"></div>
          <div class="reader" id="reader" aria-hidden="true">
            <div class="needle" id="needle">
              <div class="badge"><span id="value">--</span><span class="unit" id="unitTag"></span></div>
            </div>
          </div>
          <div class="paper-foot" aria-hidden="true">120 mm · SCALE</div>
        </div>
      </div>
      <div class="toolbar">
        <div class="chips" id="units" role="group" aria-label="单位"></div>
        <div class="entry">
          <input id="input" type="number" inputmode="decimal" step="any" autocomplete="off"
                 aria-label="输入读数">
          <button id="apply" type="button">定位</button>
        </div>
      </div>
      <div class="statusbar">
        <span>读数 <b id="posTag">0.0</b></span>
        <span id="srcTag">初始</span>
      </div>
    </div>
  `;

  const stage = root.querySelector('#stage');
  const paper = root.querySelector('#paper');
  const ticks = root.querySelector('#ticks');
  const needle = root.querySelector('#needle');
  const valueEl = root.querySelector('#value');
  const unitTag = root.querySelector('#unitTag');
  const units = root.querySelector('#units');
  const input = root.querySelector('#input');
  const apply = root.querySelector('#apply');
  const posTag = root.querySelector('#posTag');
  const srcTag = root.querySelector('#srcTag');

  paper.style.width = RULER_W + 'px';
  paper.style.height = RULER_H + 'px';

  for (let i = 0; i <= SCALE_MM; i++) {
    const t = document.createElement('i');
    t.className = 'tick' + (i % 10 === 0 ? ' major' : i % 5 === 0 ? ' mid' : '');
    t.style.left = (PAD + i * PX_PER_MM) + 'px';
    ticks.appendChild(t);
  }

  const labelNodes = [];
  for (let k = 0; k < LABEL_MAX; k++) {
    const l = document.createElement('b');
    l.className = 'label';
    l.style.display = 'none';
    ticks.appendChild(l);
    labelNodes.push(l);
  }

  // ---- state -------------------------------------------------------------
  let unit = 'mm';
  let mm = 0;
  let offset = { x: 0, y: 0 };
  let origin = '初始';
  let drag = null;
  let rafPending = false;
  const last = Object.create(null); // last painted values, to skip no-op writes
  // Geometry is captured by a layout-free query when the layout changes and when
  // the caller asks (replay start). No gesture ever needs a layout-sensitive read.
  const geo = { ready: false };

  // ---- geometry ----------------------------------------------------------
  // One instrumented read of every layout-sensitive property the gesture needs.
  function measureBox() {
    const value = {
      stageW: stage.clientWidth,
      stageH: stage.clientHeight,
      paperW: paper.offsetWidth,
      paperH: paper.offsetHeight,
      paperLeft: paper.getBoundingClientRect().left,
      paperTop: paper.getBoundingClientRect().top,
    };
    Object.assign(geo, value, { ready: true });
    return value;
  }

  /** Snap to a fresh layout without reading: needed before a live 'resize' measurement. */
  function syncGeometry(reason = 'resize') {
    if (log) log.read('clientWidth/getBoundingClientRect', reason, measureBox);
    else measureBox();
  }

  function clampOffset(next, b) {
    const g = b || (geo.ready ? geo : measureBox());
    return {
      x: Math.min(Math.max(0, g.stageW - g.paperW), Math.max(0, next.x)),
      y: Math.min(Math.max(0, g.stageH - g.paperH), Math.max(0, next.y)),
    };
  }

  // ---- painting ----------------------------------------------------------
  function setText(node, key, value) {
    if (last[key] === value) { if (log) log.skip('textContent', key, value); return; }
    last[key] = value;
    if (log) log.write('textContent', key, () => { node.textContent = value; }, value);
    else node.textContent = value;
  }

  function setTransform(node, key, value) {
    if (last[key] === value) { if (log) log.skip('transform', key, value); return; }
    last[key] = value;
    if (log) log.write('transform', key, () => { node.style.transform = value; }, value);
    else node.style.transform = value;
  }

  function paint() {
    setTransform(paper, 'paper', `translate3d(${r2(offset.x)}px,${r2(offset.y)}px,0)`);
    setTransform(needle, 'needle', `translateX(${r2(PAD + mm * PX_PER_MM)}px)`);
    const v = formatValue(mm, unit);
    setText(valueEl, 'value', v);
    setText(unitTag, 'unit', unit);
    setText(posTag, 'pos', v + ' ' + unit);
    setText(srcTag, 'src', origin);
    const aria = String(Math.round(mm));
    if (last.aria !== aria) {
      last.aria = aria;
      if (log) log.write('setAttribute', 'aria-valuenow', () => paper.setAttribute('aria-valuenow', aria), aria);
      else paper.setAttribute('aria-valuenow', aria);
    }
  }

  // Fixed label set: reposition in place. One write per visible label, no reads.
  function paintLabels() {
    const snap = LABEL_SNAP[unit];
    for (let k = 0; k < LABEL_MAX; k++) {
      const at = k * snap;
      const node = labelNodes[k];
      if (at > SCALE_MM + 0.01) {
        if (node.style.display !== 'none') node.style.display = 'none';
        continue;
      }
      if (node.style.display === 'none') node.style.display = '';
      node.style.left = (PAD + at * PX_PER_MM) + 'px';
      node.textContent = formatLabel(at, unit);
    }
  }

  // The old approach, kept only for the comparison build: rebuild every label on
  // each unit change, measuring each new node right after writing it. The read is
  // forced by the preceding writes, so every label costs a full re-layout.
  function paintLabelsChurn() {
    const snap = LABEL_SNAP[unit];
    while (ticks.querySelector('.label')) ticks.querySelector('.label').remove();
    for (let k = 0; k * snap <= SCALE_MM + 0.01; k++) {
      const at = k * snap;
      const node = document.createElement('b');
      node.className = 'label';
      node.style.left = (PAD + at * PX_PER_MM) + 'px';
      node.textContent = formatLabel(at, unit);
      if (log) log.write('appendChild/style.left', `标签 ${k}`, () => ticks.appendChild(node), at);
      else ticks.appendChild(node);
      const rect = node.getBoundingClientRect();
      if (log) log.read('getBoundingClientRect', `标签 ${k} 居中校准`, () => rect.width);
    }
  }

  function commit() {
    paint();
    // The comparison build "verifies" the painted position the old way: a read
    // immediately after the writes, which forces a synchronous layout every frame.
    if (variant === 'churn') verifyAfterWrite();
    if (onReading) onReading(reading());
  }

  function verifyAfterWrite() {
    const rect = paper.getBoundingClientRect();
    const width = paper.offsetWidth;
    if (log) log.read('getBoundingClientRect/offsetWidth', '校验纸尺位置', () => ({ left: rect.left, width }));
    return rect;
  }

  function scheduleCommit() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; commit(); });
  }

  function reading() {
    return {
      mm, unit, value: toUnit(mm, unit),
      text: formatReading(mm, unit), origin, offset: { ...offset },
    };
  }

  // ---- pointer -----------------------------------------------------------
  // Hovering reads the tick under the pointer. Pressing and moving translates the
  // paper; the reading stays on the tick where you pressed.
  function onPointerMove(e) {
    if (drag && e.pointerId === drag.id) return;
    if (e.pointerType === 'mouse' && e.target === paper) {
      mm = clampMm((e.clientX - geo.paperLeft - offset.x - PAD) / PX_PER_MM);
      origin = '悬停';
      scheduleCommit();
    }
  }

  function onPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    if (drag) return;
    drag = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      base: { x: offset.x, y: offset.y },
    };
    try { paper.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    if (onGesture) onGesture('start');
    paper.classList.add('dragging');
    stage.classList.add('hinted');
    origin = '拖动';
    commit();
    e.preventDefault();
  }

  function onDragMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    offset = clampOffset({ x: drag.base.x + e.clientX - drag.startX, y: drag.base.y + e.clientY - drag.startY });
    origin = '拖动';
    scheduleCommit();
  }

  function onPointerUp(e) {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    paper.classList.remove('dragging');
    commit();
    if (onGesture) onGesture('end');
  }

  // ---- keyboard ----------------------------------------------------------
  function keyStep() {
    return unit === 'in' ? 0.1 : unit === 'cm' ? 0.1 : 1;
  }

  function nudge(dir) {
    mm = clampMm(fromUnit(toUnit(mm, unit) + dir * keyStep(), unit));
    origin = '键盘';
    commit();
  }

  function onKeyDown(e) {
    switch (e.key) {
      case 'ArrowLeft': case 'ArrowDown': nudge(-1); break;
      case 'ArrowRight': case 'ArrowUp': nudge(1); break;
      case 'Home': mm = 0; origin = '键盘'; commit(); break;
      case 'End': mm = SCALE_MM; origin = '键盘'; commit(); break;
      default: return;
    }
    e.preventDefault();
  }

  // ---- typed value -------------------------------------------------------
  function applyInput() {
    const raw = input.value.trim();
    if (raw === '') return;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    mm = clampMm(fromUnit(parsed, unit));
    origin = '输入';
    commit();
  }

  // ---- units -------------------------------------------------------------
  function setUnit(next) {
    unit = next;
    paintUnit();
  }

  function paintUnit() {
    for (const btn of units.children) btn.classList.toggle('on', btn.dataset.unit === unit);
    if (variant === 'churn') paintLabelsChurn();
    else paintLabels();
    commit();
  }

  function cycleUnit() {
    setUnit(UNIT_CYCLE[(UNIT_CYCLE.indexOf(unit) + 1) % UNIT_CYCLE.length]);
  }

  UNIT_CYCLE.forEach((u) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.dataset.unit = u;
    b.textContent = `${u} · ${UNIT_NAME[u]}`;
    b.addEventListener('click', () => setUnit(u));
    units.appendChild(b);
  });

  paper.addEventListener('pointerdown', onPointerDown);
  paper.addEventListener('pointermove', (e) => { if (drag) onDragMove(e); else onPointerMove(e); });
  paper.addEventListener('pointerup', onPointerUp);
  paper.addEventListener('pointercancel', onPointerUp);
  paper.addEventListener('keydown', onKeyDown);
  apply.addEventListener('click', applyInput);
  input.addEventListener('change', applyInput);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') applyInput(); });
  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'u') { e.preventDefault(); cycleUnit(); }
  });

  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => syncGeometry('尺寸变化')).observe(stage);
  } else {
    window.addEventListener('resize', () => syncGeometry('窗口变化'));
  }
  measureBox();

  setUnit('mm');

  const api = {
    get variant() { return variant; },
    get state() { return { mm, unit, offset: { ...offset }, origin }; },
    reading,
    setMm(v, src = 'api') { mm = clampMm(v); origin = src; commit(); },
    setUnit,
    cycleUnit,
    setOffset(x, y) { offset = clampOffset({ x, y }); commit(); },
    reset() {
      drag = null; rafPending = false;
      mm = 0; offset = { x: 0, y: 0 }; unit = 'mm'; origin = '初始';
      input.value = '';
      stage.classList.remove('hinted');
      paper.classList.remove('dragging');
      last.unit = null; last.aria = null;
      paintLabels();
      for (const btn of units.children) btn.classList.toggle('on', btn.dataset.unit === unit);
      commit();
    },
    /** One instrumented read; the replay resolves its frames against this. */
    geometry(target = '回放') {
      const b = measureBox();
      if (log) log.read('clientWidth/getBoundingClientRect', target, () => b);
      return {
        paper: { x: b.paperLeft, y: b.paperTop, w: b.paperW, h: b.paperH },
        stage: { w: b.stageW, h: b.stageH },
        pad: PAD, pxPerMm: PX_PER_MM,
      };
    },
    flush() { commit(); },
    /** Flush pending paint before replay measures geometry. */
    settle() { commit(); },
    log,
    /** Replay paints a frame with the same transform path as live interaction. */
    playFrame(frame) {
      if (frame.x != null || frame.y != null) {
        offset = clampOffset({
          x: frame.x == null ? offset.x : frame.x,
          y: frame.y == null ? offset.y : frame.y,
        });
      }
      if (frame.mm != null) mm = clampMm(frame.mm);
      origin = '回放';
      commit();
    },
    /** Unit changes inside replay use the same label path as live use. */
    replayUnit(nextUnit) { setUnit(nextUnit); },
    el: { stage, paper, ticks, needle, valueEl, unitTag, input, units, posTag, srcTag },
  };
  return api;
}
