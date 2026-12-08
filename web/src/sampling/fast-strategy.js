// 快速采样策略（交付的默认路径）：
//  - pointermove 只记录最新指针位置，一帧最多处理一次（rAF 合并），快速拖动不积压；
//  - 局部极值在 Float32 场上做窗口扫描，O(窗口像素)，通常亚毫秒；
//  - 十字线 / 窗口 / 极值标记全部画在同一张覆盖画布上，彩图层只在温标变化时重绘；
//  - 读数 DOM 每帧最多写一次。所有耗时点打 performance 时间戳供基准采集。
import { unitSuffix } from '../palette.js';

export function computeWindowSample(field, W, H, ix, iy, radius) {
  const x0 = Math.max(0, ix - radius);
  const x1 = Math.min(W - 1, ix + radius);
  const y0 = Math.max(0, iy - radius);
  const y1 = Math.min(H - 1, iy + radius);
  let minC = Infinity, maxC = -Infinity, sum = 0, count = 0;
  let minX = x0, minY = y0, maxX = x0, maxY = y0;
  for (let y = y0; y <= y1; y++) {
    const row = y * W;
    for (let x = x0; x <= x1; x++) {
      const v = field[row + x];
      if (v < minC) { minC = v; minX = x; minY = y; }
      if (v > maxC) { maxC = v; maxX = x; maxY = y; }
      sum += v;
      count++;
    }
  }
  return {
    minC, maxC, avgC: sum / count, count,
    minAt: { x: minX, y: minY },
    maxAt: { x: maxX, y: maxY },
    x0, x1, y0, y1, radius,
  };
}

function withHalo(ctx, draw) {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = 'rgba(0,0,0,0.62)';
  draw();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = 'rgba(255,255,255,0.96)';
  draw();
  ctx.restore();
}

function pill(ctx, text, x, y, { color = '#e8eef6', bg = 'rgba(8,11,16,0.82)', align = 'left', bounds = null } = {}) {
  ctx.save();
  ctx.font = '600 11px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
  const w = ctx.measureText(text).width + 10;
  const h = 17;
  let bx = x;
  if (align === 'center') bx = x - w / 2;
  if (align === 'right') bx = x - w;
  let by = y - h / 2;
  if (bounds) {
    bx = Math.max(2, Math.min(bx, bounds.w - w - 2));
    by = Math.max(2, Math.min(by, bounds.h - h - 2));
  }
  ctx.fillStyle = bg;
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(bx, by, w, h, 5);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, bx + 5, by + h / 2 + 0.5);
  ctx.restore();
  return { w, h, bx, by };
}

export function createFastStrategy({ viewer, overlayCanvas, els, bench, field, radius }) {
  const stage = overlayCanvas.parentElement;
  const ctx = overlayCanvas.getContext('2d');
  const W = viewer.meta.width;
  const H = viewer.meta.height;

  let curRadius = radius;
  let pending = null;
  let rafId = 0;
  let disposed = false;
  let seq = 0;
  let cssW = 1, cssH = 1, dpr = 1;
  let last = null; // { ix, iy, tempC, sample }
  let state = null;
  let ro = null;

  const px = (ix) => ((ix + 0.5) / W) * cssW;
  const py = (iy) => ((iy + 0.5) / H) * cssH;

  function resize() {
    const rect = overlayCanvas.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    cssW = Math.max(1, rect.width);
    cssH = Math.max(1, rect.height);
    overlayCanvas.width = Math.round(cssW * dpr);
    overlayCanvas.height = Math.round(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (last) draw(last.ix, last.iy, last.sample);
  }

  function drawMarker(at, valueC, kind) {
    const x = px(at.x);
    const y = py(at.y);
    const color = kind === 'max' ? '#ff6b5e' : '#4cc2ff';
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.restore();
    const suffix = unitSuffix(viewer.state.unit);
    const label = `${kind === 'max' ? 'MAX' : 'MIN'} ${viewer.formatC(valueC, 1)}${suffix}`;
    // 标签避让：最高值标签放标记左上（右对齐），最低值放右下（左对齐），各带引导线
    const isMax = kind === 'max';
    const lx = isMax ? x - 10 : x + 10;
    const ly = isMax ? y - 16 : y + 18;
    const align = isMax ? 'right' : 'left';
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.75;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(lx, ly);
    ctx.stroke();
    ctx.restore();
    pill(ctx, label, lx, ly, { color, align, bounds: { w: cssW, h: cssH } });
  }

  function draw(ix, iy, sample) {
    ctx.clearRect(0, 0, cssW, cssH);

    // 取样窗口
    const rx = (sample.x0 / W) * cssW;
    const ry = (sample.y0 / H) * cssH;
    const rw = ((sample.x1 - sample.x0 + 1) / W) * cssW;
    const rh = ((sample.y1 - sample.y0 + 1) / H) * cssH;
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    ctx.fillRect(rx, ry, rw, rh);
    withHalo(ctx, () => {
      ctx.beginPath();
      ctx.roundRect(rx, ry, rw, rh, 2);
      ctx.stroke();
    });

    const X = px(ix);
    const Y = py(iy);

    // 十字线
    withHalo(ctx, () => {
      ctx.beginPath();
      ctx.moveTo(X, 0);
      ctx.lineTo(X, cssH);
      ctx.moveTo(0, Y);
      ctx.lineTo(cssW, Y);
      ctx.stroke();
    });
    ctx.save();
    ctx.beginPath();
    ctx.arc(X, Y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffb020';
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    ctx.stroke();
    ctx.restore();

    // 极值标记
    drawMarker(sample.maxAt, sample.maxC, 'max');
    drawMarker(sample.minAt, sample.minC, 'min');

    // 坐标小签
    pill(ctx, `(${ix}, ${iy})`, Math.min(cssW - 52, X + 9), Math.min(cssH - 12, Y + 14), {
      color: '#e8eef6', bounds: { w: cssW, h: cssH },
    });
  }

  function writeDom(ix, iy, tempC, sample) {
    const suffix = unitSuffix(viewer.state.unit);
    els.readoutValue.textContent = viewer.formatC(tempC, 2);
    els.readoutUnit.textContent = suffix;
    els.readoutCoord.textContent = `坐标 X ${ix} · Y ${iy}　|　像素 ${W}×${H}`;
    els.extMaxValue.textContent = viewer.formatC(sample.maxC, 1);
    els.extMaxUnit.textContent = suffix;
    els.extMaxCoord.textContent = `位置 (${sample.maxAt.x}, ${sample.maxAt.y})`;
    els.extMinValue.textContent = viewer.formatC(sample.minC, 1);
    els.extMinUnit.textContent = suffix;
    els.extMinCoord.textContent = `位置 (${sample.minAt.x}, ${sample.minAt.y})`;
    els.extAvgValue.textContent = viewer.formatC(sample.avgC, 1);
    els.extAvgUnit.textContent = suffix;
    els.extAvgCoord.textContent = `窗口 ${sample.x1 - sample.x0 + 1}×${sample.y1 - sample.y0 + 1} 像素 · n=${sample.count}`;
    els.readoutCard.classList.add('is-active');
  }

  function frame(tRaf) {
    rafId = 0;
    if (disposed || !pending) return;
    const p = pending;
    pending = null;
    const t0 = performance.now();

    const { ix, iy } = viewer.pixelAtClient(p.x, p.y);

    const tS0 = performance.now();
    const sample = computeWindowSample(field, W, H, ix, iy, curRadius);
    const tempC = field[iy * W + ix];
    const sampleMs = performance.now() - tS0;

    const tD0 = performance.now();
    draw(ix, iy, sample);
    const drawMs = performance.now() - tD0;

    const tM0 = performance.now();
    writeDom(ix, iy, tempC, sample);
    const domMs = performance.now() - tM0;

    const tDone = performance.now();
    seq += 1;
    last = { ix, iy, tempC, sample };
    state = {
      seq, ix, iy, tempC,
      minC: sample.minC, maxC: sample.maxC, avgC: sample.avgC,
      minAt: sample.minAt, maxAt: sample.maxAt,
      radius: curRadius, count: sample.count,
      unit: viewer.state.unit,
      t: tDone,
    };
    bench.push({
      kind: 'fast-frame',
      seq, ix, iy,
      tEvent: p.tEvent,
      tRaf,
      tStart: t0,
      tDone,
      sampleMs, drawMs, domMs,
      totalMs: tDone - t0,
      tempC, minC: sample.minC,
      maxC: sample.maxC, avgC: sample.avgC,
    });
  }

  function onPointerMove(e) {
    pending = { x: e.clientX, y: e.clientY, tEvent: e.timeStamp };
    if (!rafId) rafId = requestAnimationFrame(frame);
  }

  function onPointerDown(e) {
    try { stage.setPointerCapture(e.pointerId); } catch { /* 合成事件可能无活动指针 */ }
    onPointerMove(e);
  }

  return {
    mount() {
      overlayCanvas.hidden = false;
      ro = new ResizeObserver(resize);
      ro.observe(stage);
      resize();
      stage.addEventListener('pointermove', onPointerMove);
      stage.addEventListener('pointerdown', onPointerDown);
    },
    setRadius(r) { curRadius = r; },
    rerender() {
      if (state) state.unit = viewer.state.unit;
      if (last) {
        draw(last.ix, last.iy, last.sample);
        writeDom(last.ix, last.iy, last.tempC, last.sample);
      }
    },
    getState() { return state; },
    dispose() {
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      ro?.disconnect();
      stage.removeEventListener('pointermove', onPointerMove);
      stage.removeEventListener('pointerdown', onPointerDown);
      ctx.clearRect(0, 0, cssW, cssH);
      overlayCanvas.hidden = true;
      state = null;
      last = null;
    },
  };
}
