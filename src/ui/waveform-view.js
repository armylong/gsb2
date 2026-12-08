/**
 * 波形 Canvas 视图。
 * 只负责绘制与点按定位，数据（peaks/pauses）由控制器按当前曲目注入；
 * 切换曲目时旧数据立即清空，从源头杜绝「A 的峰值画在 B 上」。
 */
export class WaveformView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.peaks = null;
    this.pauses = [];
    this.durationMs = 0;
    this.progressRatio = 0;
    this._onSeek = null;
    this._bindPointer();
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const rect = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.round(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.width = rect.width;
    this.height = rect.height;
    this.draw();
  }

  setData({ peaks, pauses, durationMs }) {
    this.peaks = peaks;
    this.pauses = pauses || [];
    this.durationMs = durationMs;
    this.progressRatio = 0;
    this.draw();
  }

  clear() {
    this.peaks = null;
    this.pauses = [];
    this.progressRatio = 0;
    this.draw();
  }

  setProgress(ratio) {
    this.progressRatio = Math.min(1, Math.max(0, ratio));
    this.draw();
  }

  draw() {
    const { ctx, width, height } = this;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#fbfdff';
    ctx.fillRect(0, 0, width, height);

    if (!this.peaks) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '13px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('等待波形数据…', width / 2, height / 2);
      return;
    }

    // 停顿底色块（先画，压在柱体下面）；pauses 单位为秒，durationMs 为毫秒
    for (const p of this.pauses) {
      const xs = ((p.start * 1000) / this.durationMs) * width;
      const xe = ((p.end * 1000) / this.durationMs) * width;
      ctx.fillStyle = 'rgba(253, 230, 138, 0.55)';
      ctx.fillRect(xs, 0, Math.max(1, xe - xs), height);
    }

    // 峰值柱
    const mid = height / 2;
    const barW = width / this.peaks.length;
    for (let i = 0; i < this.peaks.length; i++) {
      const h = Math.max(1, this.peaks[i] * (height - 8));
      const x = i * barW;
      const played = i / this.peaks.length <= this.progressRatio;
      ctx.fillStyle = played ? '#2563eb' : '#93b4f5';
      ctx.fillRect(x, mid - h / 2, Math.max(1, barW * 0.8), h);
    }

    // 播放头
    const px = this.progressRatio * width;
    ctx.strokeStyle = '#b91c1c';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, height);
    ctx.stroke();
  }

  _bindPointer() {
    const handler = (ev) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = (ev.touches ? ev.touches[0].clientX : ev.clientX) - rect.left;
      const ratio = Math.min(1, Math.max(0, x / rect.width));
      this._onSeek?.(ratio);
    };
    this.canvas.addEventListener('click', handler);
    this.canvas.addEventListener('touchstart', (ev) => {
      ev.preventDefault();
      handler(ev);
    }, { passive: false });
  }
}
