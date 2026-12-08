/**
 * CanvasRenderer —— 回放画布渲染器（回放场景专属模块，由 replay.js 动态 import）。
 *
 * 性能结构：
 *  - 静态层（SVG 底图 + 网格/标签 + 阶段标注 + 完整剖面）绘制到离屏 canvas，
 *    仅在尺寸/数据/底图变化时重建；
 *  - 每帧只做：drawImage 静态层 + 已走过剖面 + 播放头 + 移动小点，
 *    保证恢复后每一帧都是一次完整绘制，不存在待渲染队列。
 */
import { sampleAt } from '../../shared/flight-data.js';

const COLORS = {
  ink: '#0b0b0b',
  ink2: '#52514e',
  muted: '#898781',
  grid: '#e1e0d9',
  axis: '#c3c2b7',
  series1: '#2a78d6',
  series1Weak: 'rgba(42,120,214,0.55)',
  series1Fill: 'rgba(42,120,214,0.13)',
  marker: '#eb6834',
  surface: '#fbfaf6',
};

export class CanvasRenderer {
  constructor(canvas, assetUrl) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.assetUrl = assetUrl;
    this.dataset = null;
    this.assetImg = null;
    this.assetLoaded = false;
    this.assetError = null;

    this.cssW = 0;
    this.cssH = 0;
    this.dpr = 1;
    this.margin = { l: 58, r: 20, t: 26, b: 38 };
    this.plot = { x: 0, y: 0, w: 0, h: 0 };

    this.staticLayer = null;
    this._resizeQueued = false;
    this._ro = new ResizeObserver(() => this._scheduleResize());
    this._ro.observe(canvas);
  }

  /** 加载画布辅助资源（SVG 底图）。失败不致命：退回内置网格底图。 */
  async init() {
    try {
      const img = new Image();
      img.decoding = 'async';
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('画布底图加载超时')), 8000);
        img.onload = () => { clearTimeout(timer); resolve(); };
        img.onerror = () => { clearTimeout(timer); reject(new Error('画布底图加载失败')); };
        img.src = this.assetUrl;
      });
      await img.decode?.().catch(() => {});
      this.assetImg = img;
      this.assetLoaded = true;
    } catch (err) {
      this.assetError = String(err?.message || err);
      this.assetLoaded = false;
      console.warn('[renderer] backdrop asset unavailable, fallback grid:', this.assetError);
    }
    this.resize();
  }

  setDataset(dataset) {
    this.dataset = dataset;
    this.resize();
  }

  _scheduleResize() {
    if (this._resizeQueued) return;
    this._resizeQueued = true;
    requestAnimationFrame(() => {
      this._resizeQueued = false;
      this.resize();
    });
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(280, Math.round(rect.width || this.canvas.clientWidth || 800));
    const h = Math.max(240, Math.round(rect.height || this.canvas.clientHeight || 460));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (w === this.cssW && h === this.cssH && dpr === this.dpr && this.staticLayer) return;
    this.cssW = w;
    this.cssH = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);

    const m = this.margin;
    this.plot = { x: m.l, y: m.t, w: w - m.l - m.r, h: h - m.t - m.b };
    this._buildStaticLayer();
  }

  xOf(t) {
    return this.plot.x + (t / this.dataset.meta.durationSec) * this.plot.w;
  }

  yOfAlt(alt) {
    const aMax = this.dataset.meta.altitudeAxisMaxM;
    return this.plot.y + this.plot.h - (alt / aMax) * this.plot.h;
  }

  /** 重建离屏静态层 */
  _buildStaticLayer() {
    if (!this.dataset || this.plot.w <= 0) return;
    const layer = document.createElement('canvas');
    layer.width = Math.round(this.cssW * this.dpr);
    layer.height = Math.round(this.cssH * this.dpr);
    const ctx = layer.getContext('2d');
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 画布底色
    ctx.fillStyle = COLORS.surface;
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    if (this.assetLoaded && this.assetImg) {
      // SVG 内部坐标系与本映射严格一致（生成器按同一边界写出）
      ctx.drawImage(this.assetImg, this.plot.x, this.plot.y, this.plot.w, this.plot.h);
    } else {
      this._drawFallbackBackdrop(ctx);
    }

    this._drawAxisLabels(ctx);
    this._drawPhaseLabels(ctx);
    this._drawFullProfile(ctx);

    this.staticLayer = layer;
  }

  _drawFallbackBackdrop(ctx) {
    const { x, y, w, h } = this.plot;
    const aMax = this.dataset.meta.altitudeAxisMaxM;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.fillStyle = '#fbfaf6';
    ctx.fillRect(x, y, w, h);
    // 阶段带
    this.dataset.phases.forEach((p, i) => {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(11,11,11,0.035)' : 'rgba(42,120,214,0.045)';
      ctx.fillRect(this.xOf(p.start), y, Math.max(1, this.xOf(p.end) - this.xOf(p.start)), h);
    });
    // 网格
    ctx.lineWidth = 1;
    ctx.font = '11px system-ui, sans-serif';
    for (let a = 0; a <= aMax; a += 150) {
      const yy = this.yOfAlt(a);
      ctx.strokeStyle = a === 0 ? COLORS.axis : COLORS.grid;
      ctx.beginPath(); ctx.moveTo(x, yy); ctx.lineTo(x + w, yy); ctx.stroke();
    }
    for (let t = 0; t <= this.dataset.meta.durationSec; t += 150) {
      const xx = this.xOf(t);
      ctx.strokeStyle = '#eceae2';
      ctx.beginPath(); ctx.moveTo(xx, y); ctx.lineTo(xx, y + h); ctx.stroke();
    }
    ctx.restore();
  }

  _drawAxisLabels(ctx) {
    const { x, y, h } = this.plot;
    const aMax = this.dataset.meta.altitudeAxisMaxM;
    ctx.fillStyle = COLORS.muted;
    ctx.font = '11px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let a = 0; a <= aMax; a += 150) {
      ctx.fillText(String(a), x - 8, this.yOfAlt(a));
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let t = 0; t <= this.dataset.meta.durationSec; t += 300) {
      const mm = String(Math.floor(t / 60)).padStart(2, '0');
      const ss = String(Math.floor(t % 60)).padStart(2, '0');
      ctx.fillText(`${mm}:${ss}`, this.xOf(t), y + h + 8);
    }
    // 轴标题
    ctx.fillStyle = COLORS.ink2;
    ctx.font = '11.5px system-ui, sans-serif';
    ctx.save();
    ctx.translate(15, y + h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('海拔高度 (m)', 0, 0);
    ctx.restore();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('任务时间 (mm:ss)', x + this.plot.w / 2, this.cssH - 4);
  }

  _drawPhaseLabels(ctx) {
    const { y } = this.plot;
    ctx.font = '600 10.5px system-ui, sans-serif';
    ctx.textBaseline = 'top';
    this.dataset.phases.forEach((p) => {
      const x0 = this.xOf(p.start);
      const x1 = this.xOf(p.end);
      const cx = (x0 + x1) / 2;
      const width = x1 - x0;
      if (width < 46) return; // 太窄的阶段不挤标签
      const label = p.label.replace('航线·', '');
      const maxChars = Math.max(2, Math.floor(width / 11));
      const text = label.length > maxChars ? `${label.slice(0, Math.max(1, maxChars - 1))}…` : label;
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = 'rgba(252,252,251,0.82)';
      ctx.fillRect(cx - tw / 2 - 5, y + 5, tw + 10, 17);
      ctx.fillStyle = COLORS.ink2;
      ctx.textAlign = 'center';
      ctx.fillText(text, cx, y + 8);
    });
  }

  _drawFullProfile(ctx) {
    const samples = this.dataset.samples;
    ctx.save();
    ctx.beginPath();
    ctx.rect(this.plot.x, this.plot.y, this.plot.w, this.plot.h);
    ctx.clip();

    // 完整剖面（弱化的未来轨迹）
    ctx.beginPath();
    samples.forEach((s, i) => {
      const px = this.xOf(s[0]);
      const py = this.yOfAlt(s[1]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = COLORS.series1Weak;
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();
  }

  /**
   * 绘制当前帧。
   * @param {number} t 当前逻辑时间（数据秒）
   */
  render(t) {
    if (!this.dataset || !this.staticLayer) return;
    const ctx = this.ctx;
    const samples = this.dataset.samples;
    const state = sampleAt(samples, t) || samples[0];
    const px = this.xOf(t);
    const py = this.yOfAlt(state.alt);
    const baseY = this.plot.y + this.plot.h;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);
    ctx.drawImage(this.staticLayer, 0, 0, this.cssW, this.cssH);

    ctx.save();
    ctx.beginPath();
    ctx.rect(this.plot.x, this.plot.y - 2, this.plot.w, this.plot.h + 4);
    ctx.clip();

    // 已走过剖面：面积 + 线（迭代到当前点，不构造大数组）
    let i = 0;
    while (i < samples.length - 1 && samples[i + 1][0] <= t) i++;

    ctx.beginPath();
    ctx.moveTo(this.xOf(samples[0][0]), this.yOfAlt(samples[0][1]));
    for (let k = 1; k <= i; k++) {
      ctx.lineTo(this.xOf(samples[k][0]), this.yOfAlt(samples[k][1]));
    }
    ctx.lineTo(px, py);

    // 面积填充闭合到基线
    ctx.lineTo(px, baseY);
    ctx.lineTo(this.xOf(samples[0][0]), baseY);
    ctx.closePath();
    ctx.fillStyle = COLORS.series1Fill;
    ctx.fill();

    // 已走线条
    ctx.beginPath();
    ctx.moveTo(this.xOf(samples[0][0]), this.yOfAlt(samples[0][1]));
    for (let k = 1; k <= i; k++) {
      ctx.lineTo(this.xOf(samples[k][0]), this.yOfAlt(samples[k][1]));
    }
    ctx.lineTo(px, py);
    ctx.strokeStyle = COLORS.series1;
    ctx.lineWidth = 2.6;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();

    // 播放头竖线
    ctx.beginPath();
    ctx.moveTo(px, this.plot.y);
    ctx.lineTo(px, baseY);
    ctx.strokeStyle = 'rgba(235,104,52,0.45)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.restore();

    // 移动小点（白色描边环 + 橙色核心 + 光晕）
    ctx.beginPath();
    ctx.arc(px, py, 11, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(235,104,52,0.18)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(px, py, 6.6, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(px, py, 4.4, 0, Math.PI * 2);
    ctx.fillStyle = COLORS.marker;
    ctx.fill();

    return { x: px, y: py, alt: state.alt };
  }
}
