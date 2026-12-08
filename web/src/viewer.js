// 基础彩图浏览层：只负责加载“显示精度”热图、按温标/量程/色带渲染唯一一张彩图，
// 以及色标与坐标换算。它不 import 任何取样代码，也不触碰全精度数值场。
import { PALETTES, buildLut, convertC, unitSuffix } from './palette.js';

const DATA_BASE = new URL('../data/', import.meta.url);

export class ThermalViewer {
  constructor(refs) {
    this.heatCanvas = refs.heatCanvas;
    this.colorbarCanvas = refs.colorbarCanvas;
    this.tickMax = refs.tickMax;
    this.tickMid = refs.tickMid;
    this.tickMin = refs.tickMin;
    this.cbUnit = refs.cbUnit;
    this.status = refs.status;

    this.meta = null;
    this.grid = null; // Int16Array，单位 0.1°C
    this.lut = buildLut(PALETTES.iron.stops);
    this.state = {
      unit: 'C',
      paletteId: 'iron',
      rangeMode: 'auto',   // 'auto' | 'preset' | 'custom'
      rangeMinC: null,     // preset/custom 时的摄氏度下界
      rangeMaxC: null,
      minC: 0,
      maxC: 1,
    };
    this._listeners = new Map();
    this._heatCtx = this.heatCanvas.getContext('2d', { alpha: false });
    this._cbCtx = this.colorbarCanvas.getContext('2d');
    this._image = null;
  }

  on(evt, fn) {
    if (!this._listeners.has(evt)) this._listeners.set(evt, new Set());
    this._listeners.get(evt).add(fn);
    return () => this._listeners.get(evt)?.delete(fn);
  }

  emit(evt, payload) {
    this._listeners.get(evt)?.forEach((fn) => fn(payload));
  }

  async load() {
    this.setStatus('加载热图元数据…');
    const metaResp = await fetch(new URL('thermal-meta.json', DATA_BASE));
    if (!metaResp.ok) throw new Error(`thermal-meta.json HTTP ${metaResp.status}`);
    this.meta = await metaResp.json();

    const binResp = await fetch(new URL(this.meta.display.file, DATA_BASE));
    if (!binResp.ok) throw new Error(`${this.meta.display.file} HTTP ${binResp.status}`);
    const buf = await binResp.arrayBuffer();
    this.grid = new Int16Array(buf);
    if (this.grid.length !== this.meta.width * this.meta.height) {
      throw new Error('显示数据长度与维度不符');
    }

    this.heatCanvas.width = this.meta.width;
    this.heatCanvas.height = this.meta.height;
    this._image = this._heatCtx.createImageData(this.meta.width, this.meta.height);

    this.state.minC = this.meta.rangeC.min;
    this.state.maxC = this.meta.rangeC.max;
    this.applyScale({ silent: true });
    this.setStatus(
      `彩图就绪 ${this.meta.width}×${this.meta.height} · 显示场 ${this.meta.display.bytes} B · 种子 ${this.meta.seed}`,
    );
    return this;
  }

  setStatus(text) {
    if (this.status) this.status.textContent = text;
  }

  formatC(c, digits = 1) {
    return convertC(c, this.state.unit).toFixed(digits);
  }

  setUnit(unit) {
    this.state.unit = unit;
    this.cbUnit.textContent = unitSuffix(unit);
    this.renderColorbarTicks();
    this.emit('unit', { unit });
  }

  setPalette(id) {
    if (!PALETTES[id]) return;
    this.state.paletteId = id;
    this.lut = buildLut(PALETTES[id].stops);
    this.renderHeat();
    this.renderColorbar();
  }

  // preset 形如 { minC, maxC }；auto 传 null
  setRange(mode, bounds) {
    this.state.rangeMode = mode;
    if (mode === 'auto') {
      this.state.rangeMinC = null;
      this.state.rangeMaxC = null;
      this.state.minC = this.meta.rangeC.min;
      this.state.maxC = this.meta.rangeC.max;
    } else {
      this.state.rangeMinC = bounds.minC;
      this.state.rangeMaxC = bounds.maxC;
      this.state.minC = bounds.minC;
      this.state.maxC = bounds.maxC;
    }
    this.applyScale();
  }

  applyScale({ silent = false } = {}) {
    this.renderHeat();
    this.renderColorbar();
    this.renderColorbarTicks();
    if (!silent) this.emit('scale', this.getScaleSnapshot());
  }

  getScaleSnapshot() {
    return {
      unit: this.state.unit,
      paletteId: this.state.paletteId,
      rangeMode: this.state.rangeMode,
      minC: this.state.minC,
      maxC: this.state.maxC,
    };
  }

  // 唯一一张彩图的快速路径：LUT 查表 + putImageData，仅在温标/色带变化时执行。
  renderHeat() {
    if (!this.grid || !this._image) return;
    const { width: W, height: H } = this.meta;
    const data = this._image.data;
    const { minC, maxC } = this.state;
    const span = maxC - minC || 1;
    const lut = this.lut;
    for (let i = 0, p = 0; i < this.grid.length; i++, p += 4) {
      const c = this.grid[i] / 10;
      let n = (c - minC) / span;
      if (n < 0) n = 0; else if (n > 1) n = 1;
      const li = (n * 255) | 0;
      const q = li * 3;
      data[p] = lut[q];
      data[p + 1] = lut[q + 1];
      data[p + 2] = lut[q + 2];
      data[p + 3] = 255;
    }
    this._heatCtx.putImageData(this._image, 0, 0);
  }

  renderColorbar() {
    const cb = this.colorbarCanvas;
    const ctx = this._cbCtx;
    const w = cb.width;
    const h = cb.height;
    const img = ctx.createImageData(w, h);
    const data = img.data;
    for (let y = 0; y < h; y++) {
      // 画布顶部对应最高温
      const n = 1 - y / (h - 1);
      const li = (n * 255) | 0;
      const q = li * 3;
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4;
        data[p] = this.lut[q];
        data[p + 1] = this.lut[q + 1];
        data[p + 2] = this.lut[q + 2];
        data[p + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  renderColorbarTicks() {
    if (!this.meta) return;
    const u = this.state.unit;
    this.tickMax.textContent = `${this.formatC(this.state.maxC, 1)}${unitSuffix(u)}`;
    this.tickMid.textContent = `${this.formatC((this.state.minC + this.state.maxC) / 2, 1)}${unitSuffix(u)}`;
    this.tickMin.textContent = `${this.formatC(this.state.minC, 1)}${unitSuffix(u)}`;
    this.cbUnit.textContent = unitSuffix(u);
  }

  // 客户端坐标 -> 数据像素坐标（与 CSS 缩放、DPR 无关）
  pixelAtClient(clientX, clientY) {
    const rect = this.heatCanvas.getBoundingClientRect();
    const fx = (clientX - rect.left) / rect.width;
    const fy = (clientY - rect.top) / rect.height;
    const W = this.meta.width;
    const H = this.meta.height;
    const ix = Math.max(0, Math.min(W - 1, Math.floor(fx * W)));
    const iy = Math.max(0, Math.min(H - 1, Math.floor(fy * H)));
    return { ix, iy, fx, fy, rect };
  }

  getRect() {
    return this.heatCanvas.getBoundingClientRect();
  }

  displayTempC(ix, iy) {
    return this.grid[iy * this.meta.width + ix] / 10;
  }
}
