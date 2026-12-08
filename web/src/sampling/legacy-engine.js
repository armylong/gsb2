// 旧架构复现策略（仅基准对照，URL 带 ?engine=legacy 时由 sampling.js 动态 import）。
// 刻意还原题目描述的典型拖卡结构，便于用同一轨迹量化“取样计算”与“层层重画”各自成本：
//  1. 每个 pointermove 事件都同步跑完整管线，不做 rAF 合并，快速拖动时输入任务排队；
//  2. 每次移动都用“逐像素找色带停靠段”的慢路径重绘整张彩图（LUT 优化被弃用）；
//  3. 彩图之外再叠三层 canvas（网格层 / 窗口层 / 十字与标记层），每层全部 clear+重画；
//  4. 连续写读数 DOM 后立刻读 offsetWidth/offsetHeight，制造强制同步布局；
//  5. 十字线带 shadowBlur 辉光。
// 所有阶段分别计时写入 ledger，供 analyze 做归因。
import { PALETTES, colorAtStops, unitSuffix } from '../palette.js';

function fitLayer(cv) {
  const rect = cv.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.max(1, Math.round(rect.width * dpr));
  cv.height = Math.max(1, Math.round(rect.height * dpr));
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { c, w: rect.width, h: rect.height };
}

function naiveSample(field, W, H, ix, iy, radius) {
  const x0 = Math.max(0, ix - radius);
  const x1 = Math.min(W - 1, ix + radius);
  const y0 = Math.max(0, iy - radius);
  const y1 = Math.min(H - 1, iy + radius);
  // 朴素写法：每个单元格独立比较、额外维护极值坐标，无类型化优化以外的技巧
  let minV = null, maxV = null, sum = 0, n = 0;
  let minX = x0, minY = y0, maxX = x0, maxY = y0;
  for (let yy = y0; yy <= y1; yy++) {
    for (let xx = x0; xx <= x1; xx++) {
      const v = field[yy * W + xx];
      if (minV === null || v < minV) { minV = v; minX = xx; minY = yy; }
      if (maxV === null || v > maxV) { maxV = v; maxX = xx; maxY = yy; }
      sum = sum + v;
      n = n + 1;
    }
  }
  return {
    minC: minV, maxC: maxV, avgC: sum / n, count: n,
    minAt: { x: minX, y: minY }, maxAt: { x: maxX, y: maxY },
    x0, x1, y0, y1, radius,
  };
}

export function createLegacyStrategy({ viewer, overlayCanvas, els, bench, field, radius, skipCompute = false }) {
  const stage = overlayCanvas.parentElement;
  const W = viewer.meta.width;
  const H = viewer.meta.height;
  const stops = PALETTES[viewer.state.paletteId].stops;

  // 共享覆盖层在旧路径里隐藏，改用三个独立堆叠 canvas —— “层层重画”的层
  overlayCanvas.hidden = true;
  const layers = [];
  const makeLayer = (z) => {
    const cv = document.createElement('canvas');
    cv.className = 'legacy-layer';
    cv.style.cssText =
      `position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:${z};`;
    stage.appendChild(cv);
    const view = fitLayer(cv);
    layers.push({ cv, ...view });
    return view;
  };
  const gridL = makeLayer(2);
  const fxL = makeLayer(3);
  const crossL = makeLayer(4);
  const heatCtx = viewer.heatCanvas.getContext('2d', { alpha: false });
  const heatImage = heatCtx.createImageData(W, H);
  const scratch = [0, 0, 0];

  let curRadius = radius;
  let seq = 0;
  let disposed = false;
  let last = null;
  let state = null;

  const PX = (l, ix) => ((ix + 0.5) / W) * l.w;
  const PY = (l, iy) => ((iy + 0.5) / H) * l.h;

  function paintHeatSlow() {
    const data = heatImage.data;
    const { minC, maxC } = viewer.state;
    const span = maxC - minC || 1;
    for (let i = 0, p = 0; i < viewer.grid.length; i++, p += 4) {
      const c = viewer.grid[i] / 10;
      let t = (c - minC) / span;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      colorAtStops(stops, t, scratch); // 每次逐段线性查找，不用 LUT
      data[p] = scratch[0];
      data[p + 1] = scratch[1];
      data[p + 2] = scratch[2];
      data[p + 3] = 255;
    }
    heatCtx.putImageData(heatImage, 0, 0);
  }

  function paintGrid() {
    const { c, w, h } = gridL;
    c.clearRect(0, 0, w, h);
    c.strokeStyle = 'rgba(255,255,255,0.09)';
    c.lineWidth = 1;
    c.beginPath();
    for (let x = 0; x <= W; x += 32) {
      const X = (x / W) * w + 0.5;
      c.moveTo(X, 0); c.lineTo(X, h);
    }
    for (let y = 0; y <= H; y += 32) {
      const Y = (y / H) * h + 0.5;
      c.moveTo(0, Y); c.lineTo(w, Y);
    }
    c.stroke();
  }

  function paintWindow(ix, iy, sample) {
    const { c, w, h } = fxL;
    c.clearRect(0, 0, w, h);
    if (!sample) return;
    const rx = (sample.x0 / W) * w;
    const ry = (sample.y0 / H) * h;
    const rw = ((sample.x1 - sample.x0 + 1) / W) * w;
    const rh = ((sample.y1 - sample.y0 + 1) / H) * h;
    c.fillStyle = 'rgba(255,255,255,0.08)';
    c.fillRect(rx, ry, rw, rh);
    c.lineWidth = 3.5;
    c.strokeStyle = 'rgba(0,0,0,0.6)';
    c.strokeRect(rx, ry, rw, rh);
    c.lineWidth = 1.4;
    c.strokeStyle = 'rgba(255,255,255,0.95)';
    c.strokeRect(rx, ry, rw, rh);
  }

  function labelPill(c, text, x, y, color, align = 'center') {
    c.save();
    c.font = '600 11px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    const tw = c.measureText(text).width + 10;
    const h = 17;
    let bx = x - tw / 2;
    if (align === 'left') bx = x;
    if (align === 'right') bx = x - tw;
    // 边界钳制，避免拖到角落时标签被舞台裁剪
    bx = Math.max(2, Math.min(bx, crossL.w - tw - 2));
    const by = Math.max(2, Math.min(y - h / 2, crossL.h - h - 2));
    c.fillStyle = 'rgba(8,11,16,0.85)';
    c.strokeStyle = 'rgba(255,255,255,0.18)';
    c.lineWidth = 1;
    c.beginPath();
    c.roundRect(bx, by, tw, h, 5);
    c.fill(); c.stroke();
    c.fillStyle = color;
    c.textBaseline = 'middle';
    c.fillText(text, bx + 5, by + h / 2 + 0.5);
    c.restore();
  }

  function paintCross(ix, iy, sample) {
    const { c, w, h } = crossL;
    c.clearRect(0, 0, w, h);
    const X = PX(crossL, ix);
    const Y = PY(crossL, iy);

    // 带辉光的十字线（shadowBlur 是旧实现常见的额外绘制开销）
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.9)';
    c.shadowBlur = 5;
    c.lineWidth = 2;
    c.strokeStyle = 'rgba(255,255,255,0.95)';
    c.beginPath();
    c.moveTo(X, 0); c.lineTo(X, h);
    c.moveTo(0, Y); c.lineTo(w, Y);
    c.stroke();
    c.restore();

    c.beginPath();
    c.arc(X, Y, 4.5, 0, Math.PI * 2);
    c.fillStyle = '#ffb020';
    c.fill();
    c.lineWidth = 1.6;
    c.strokeStyle = 'rgba(0,0,0,0.8)';
    c.stroke();

    if (sample) {
      const suffix = unitSuffix(viewer.state.unit);
      const drawMarker = (at, v, kind, color) => {
        const mx = PX(crossL, at.x);
        const my = PY(crossL, at.y);
        c.beginPath();
        c.arc(mx, my, 6.5, 0, Math.PI * 2);
        c.fillStyle = color; c.fill();
        c.lineWidth = 2; c.strokeStyle = 'rgba(0,0,0,0.7)'; c.stroke();
        const isMax = kind === 'MAX';
        const lx = isMax ? mx - 10 : mx + 10;
        const ly = isMax ? my - 16 : my + 18;
        c.save();
        c.strokeStyle = color; c.globalAlpha = 0.75; c.lineWidth = 1;
        c.beginPath(); c.moveTo(mx, my); c.lineTo(lx, ly); c.stroke();
        c.restore();
        labelPill(c, `${kind} ${viewer.formatC(v, 1)}${suffix}`, lx, ly, color, isMax ? 'right' : 'left');
      };
      drawMarker(sample.maxAt, sample.maxC, 'MAX', '#ff6b5e');
      drawMarker(sample.minAt, sample.minC, 'MIN', '#4cc2ff');
    }
    labelPill(c, `(${ix}, ${iy})`, Math.min(w - 40, X + 30), Math.min(h - 12, Y + 14), '#e8eef6');
  }

  function writeDom(ix, iy, tempC, sample) {
    const suffix = unitSuffix(viewer.state.unit);
    els.readoutValue.textContent = viewer.formatC(tempC, 2);
    els.readoutUnit.textContent = suffix;
    void els.readoutValue.offsetWidth; // 强制同步布局（旧实现的布局抖动）
    els.readoutCoord.textContent = `坐标 X ${ix} · Y ${iy}　|　像素 ${W}×${H}`;
    if (sample) {
      els.extMaxValue.textContent = viewer.formatC(sample.maxC, 1);
      els.extMaxUnit.textContent = suffix;
      els.extMaxCoord.textContent = `位置 (${sample.maxAt.x}, ${sample.maxAt.y})`;
      els.extMinValue.textContent = viewer.formatC(sample.minC, 1);
      els.extMinUnit.textContent = suffix;
      els.extMinCoord.textContent = `位置 (${sample.minAt.x}, ${sample.minAt.y})`;
      els.extAvgValue.textContent = viewer.formatC(sample.avgC, 1);
      els.extAvgUnit.textContent = suffix;
      els.extAvgCoord.textContent = `窗口 ${sample.x1 - sample.x0 + 1}×${sample.y1 - sample.y0 + 1} 像素 · n=${sample.count}`;
    }
    void els.extMaxValue.offsetWidth;
    void els.extMinValue.offsetHeight;
    els.readoutCard.classList.add('is-active');
  }

  function process(e) {
    if (disposed) return;
    const tEvent = e.timeStamp;
    const t0 = performance.now();
    const { ix, iy } = viewer.pixelAtClient(e.clientX, e.clientY);

    let t = performance.now();
    paintHeatSlow();
    const heatMs = performance.now() - t;

    t = performance.now();
    paintGrid();
    const gridMs = performance.now() - t;

    t = performance.now();
    const sample = skipCompute ? null : naiveSample(field, W, H, ix, iy, curRadius);
    const tempC = field[iy * W + ix];
    const sampleMs = performance.now() - t;

    t = performance.now();
    paintWindow(ix, iy, sample);
    const fxMs = performance.now() - t;

    t = performance.now();
    paintCross(ix, iy, sample);
    const crossMs = performance.now() - t;

    t = performance.now();
    writeDom(ix, iy, tempC, sample);
    const domMs = performance.now() - t;

    const tDone = performance.now();
    seq += 1;
    last = { ix, iy, tempC, sample };
    state = {
      seq, ix, iy, tempC,
      ...(sample ? {
        minC: sample.minC, maxC: sample.maxC, avgC: sample.avgC,
        minAt: sample.minAt, maxAt: sample.maxAt, count: sample.count,
      } : {}),
      radius: curRadius, unit: viewer.state.unit, t: tDone,
    };
    bench.push({
      kind: 'legacy-event', seq, ix, iy, tEvent, tStart: t0, tDone,
      heatMs, gridMs, sampleMs, fxMs, crossMs, domMs,
      renderMs: heatMs + gridMs + fxMs + crossMs,
      totalMs: tDone - t0,
      tempC,
      minC: sample?.minC ?? null, maxC: sample?.maxC ?? null, avgC: sample?.avgC ?? null,
    });
  }

  function onMove(e) { process(e); }
  function onDown(e) {
    try { stage.setPointerCapture(e.pointerId); } catch { /* noop */ }
    process(e);
  }
  function onResize() {
    for (const l of layers) Object.assign(l, fitLayer(l.cv));
  }

  return {
    mount() {
      els.stageHint?.classList.add('is-hidden');
      stage.addEventListener('pointermove', onMove);
      stage.addEventListener('pointerdown', onDown);
      window.addEventListener('resize', onResize);
    },
    setRadius(r) { curRadius = r; },
    rerender() {
      if (state) state.unit = viewer.state.unit;
      if (last) {
        paintCross(last.ix, last.iy, last.sample);
        writeDom(last.ix, last.iy, last.tempC, last.sample);
      }
    },
    getState() { return state; },
    dispose() {
      disposed = true;
      stage.removeEventListener('pointermove', onMove);
      stage.removeEventListener('pointerdown', onDown);
      window.removeEventListener('resize', onResize);
      for (const l of layers) l.cv.remove();
      overlayCanvas.hidden = false;
      state = null;
      last = null;
    },
  };
}
