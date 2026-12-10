// 光谱颜色条渲染器。
// mode:
//   'incremental'（优化版）：rAF 循环只负责按速度节拍推列；
//       新列用 4px 宽 ImageData 局部 putImageData，旧画面用一次
//       整数像素 drawImage 左移，每帧真正重画的只有新列。
//   'full'（基线对照版）：每个 rAF 都把当前 240 列整幅重建为
//       960×384 ImageData 并 putImageData（典型的“全量重绘”写法）。
// 两种模式共用 SignalModel 与同一套几何/色带，setFrame(n) 到达同一
// 列状态时，颜色画布的字节必须完全相同（对齐脚本用 FNV 哈希核对）。
import {
  SignalModel,
  LUT,
  CANVAS_W,
  CANVAS_H,
  COL_W,
  GRID_COLS,
  GRID_ROWS,
  ROW_H,
  BG_RGB,
  fnv1a,
} from './signal.js';

const COL_INTERVAL_MS = 50; // 1× 速度下每列 50ms（与 COL_PERIOD_S 对应）

export class SpectrogramView {
  constructor(canvas, { mode = 'incremental', speed = 1 } = {}) {
    this.canvas = canvas;
    this.mode = mode;
    this.speed = speed;
    this.ctx = canvas.getContext('2d', { alpha: false });
    if (!this.ctx) throw new Error('Canvas 2D context unavailable');
    canvas.width = CANVAS_W;
    canvas.height = CANVAS_H;
    this.ctx.imageSmoothingEnabled = false;

    this.model = new SignalModel();
    this.columnIndex = 0; // 已产出的列数 n（下一列的全局索引）

    this.running = false;
    this._rafId = 0;
    this._lastTs = 0;
    this._accMs = 0;

    // 统计计数器（供生命周期/性能断言读取）
    this.stats = {
      rafCallbacks: 0,
      frames: 0,
      columnsPushed: 0,
      fullRedraws: 0,
      columnPuts: 0,
      shiftCopies: 0,
    };

    this._colImage = new ImageData(COL_W, CANVAS_H);
    // 每帧渲染工作量环（与 CDP 监测器共用 performance.now() 时钟），
    // 证据脚本据此把长帧归因到整幅重绘或新列增量。
    this.timing = { frameRing: [] };
    this._clear();
    // 启动即预卷一整个窗口的历史列（确定性数据），打开页面时颜色条已是满窗滚动态，
    // 之后从第 GRID_COLS 列继续按节拍推进。
    this.prime(GRID_COLS);
  }

  // 直接把状态定位到第 n 列（不启动循环），构造预卷与对齐钩子共用
  prime(n = GRID_COLS) {
    this.columnIndex = n;
    this._accMs = 0;
    if (this.mode === 'full') {
      this._renderAll(n);
    } else {
      this._clear();
      for (let i = 0; i < n; i++) this._applyIncrementalColumn(i);
    }
    return this.snapshot();
  }

  _clear() {
    this.ctx.fillStyle = `rgb(${BG_RGB[0]},${BG_RGB[1]},${BG_RGB[2]})`;
    this.ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  }

  setSpeed(v) {
    this.speed = Math.max(0.1, Math.min(4, Number(v) || 1));
  }

  start() {
    if (this.running) return;
    this.running = true;
    this._lastTs = 0;
    this._rafId = requestAnimationFrame(this._loop);
  }

  pause() {
    this.running = false;
    if (this._rafId) cancelAnimationFrame(this._rafId);
    this._rafId = 0;
  }

  get isRunning() {
    return this.running;
  }

  _loop = (ts) => {
    if (!this.running) return;
    this.stats.rafCallbacks += 1;
    if (!this._lastTs) this._lastTs = ts;
    let dt = ts - this._lastTs;
    this._lastTs = ts;
    if (dt > 120) dt = 120; // 后台标签页回来时不追帧
    this.stats.frames += 1;

    const workStart = performance.now();
    // 按速度累积列节拍
    this._accMs += dt * this.speed;
    let guard = 0;
    while (this._accMs >= COL_INTERVAL_MS && guard < 8) {
      this._accMs -= COL_INTERVAL_MS;
      this._advanceOneColumn();
      guard += 1;
    }
    if (guard === 8) this._accMs = 0;

    if (this.mode === 'full') {
      // 基线：无论这一帧有没有新列，都整幅重画
      this._renderAll(this.columnIndex);
      this.stats.fullRedraws += 1;
    }
    const workMs = performance.now() - workStart;
    const ring = this.timing.frameRing;
    ring.push({ t: performance.now(), ms: Number(workMs.toFixed(3)) });
    if (ring.length > 900) ring.shift();

    this._rafId = requestAnimationFrame(this._loop);
  };

  // 只推进数据索引；增量模式在 _applyIncrementalColumn 里落像素
  _advanceOneColumn() {
    const i = this.columnIndex;
    this.columnIndex += 1;
    this.stats.columnsPushed += 1;
    if (this.mode === 'incremental') {
      this._applyIncrementalColumn(i);
    }
  }

  _putColumnAt(i, x) {
    this.model.rasterizeColumn(i, this._colImage.data);
    this.ctx.putImageData(this._colImage, x, 0);
    this.stats.columnPuts += 1;
  }

  // 增量滚动：填充期直接放；满屏后先左移一列再在右缘放新列
  _applyIncrementalColumn(i) {
    if (i < GRID_COLS) {
      this._putColumnAt(i, i * COL_W);
    } else {
      this.ctx.drawImage(this.canvas, -COL_W, 0);
      this.stats.shiftCopies += 1;
      this._putColumnAt(i, CANVAS_W - COL_W);
    }
  }

  // 基线全量重建：把窗口内所有列逐像素写进一块新 ImageData
  _renderAll(n) {
    const img = this.ctx.createImageData(CANVAS_W, CANVAS_H);
    const d = img.data;
    for (let p = 0; p < CANVAS_W * CANVAS_H; p++) {
      const o = p * 4;
      d[o] = BG_RGB[0];
      d[o + 1] = BG_RGB[1];
      d[o + 2] = BG_RGB[2];
      d[o + 3] = 255;
    }
    const start = Math.max(0, n - GRID_COLS);
    for (let i = start; i < n; i++) {
      const col = this.model.column(i);
      const x = (i - start) * COL_W;
      for (let b = 0; b < GRID_ROWS; b++) {
        const ci = Math.max(0, Math.min(255, Math.round(col[b] * 255)));
        const rr = LUT[ci * 3];
        const gg = LUT[ci * 3 + 1];
        const bb = LUT[ci * 3 + 2];
        const topRow = GRID_ROWS - 1 - b; // 与增量路径同一方向映射
        for (let yy = 0; yy < ROW_H; yy++) {
          const y = topRow * ROW_H + yy;
          for (let xx = 0; xx < COL_W; xx++) {
            const idx = (y * CANVAS_W + x + xx) * 4;
            d[idx] = rr;
            d[idx + 1] = gg;
            d[idx + 2] = bb;
            d[idx + 3] = 255;
          }
        }
      }
    }
    this.ctx.putImageData(img, 0, 0);
  }

  // 确定性定位到第 n 列状态（对齐验证用）。暂停后调用。
  setFrame(n) {
    const target = Math.max(0, Math.floor(n));
    this.pause();
    this.columnIndex = target;
    this._accMs = 0;
    if (this.mode === 'full') {
      this._renderAll(target);
    } else {
      this._clear();
      // 按真实增量路径逐列重放，保证与 live 增量产物同字节
      for (let i = 0; i < target; i++) this._applyIncrementalColumn(i);
    }
    return this.snapshot();
  }

  // 当前颜色画布的 FNV 哈希（不含 DOM 坐标轴）
  hash() {
    const data = this.ctx.getImageData(0, 0, CANVAS_W, CANVAS_H).data;
    return fnv1a(data);
  }

  snapshot() {
    return {
      mode: this.mode,
      columnIndex: this.columnIndex,
      speed: this.speed,
      running: this.running,
      stats: { ...this.stats },
      hash: this.hash(),
    };
  }
}
