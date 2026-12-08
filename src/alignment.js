// AlignmentStage：姿势对齐的唯一显示与分析循环。
// 同一个实例、同一块 overlay canvas 同时服务摄像头流与本地样片；
// 来源切换只换 <video> 的输入，不重建引导层、不重启循环。
import { FrameAnalyzer, GUIDE_BOX, HEAD_CENTER_Y, HEAD_RADIUS } from './pose.js';
import { mark, registry } from './telemetry.js';

const CANVAS_W = 480;
const CANVAS_H = 640;
const ANALYZE_INTERVAL_MS = 70;
const UI_INTERVAL_MS = 150;
const TICK_EVENT_INTERVAL_MS = 500;

const STATUS_COLOR = {
  aligned: '#34d399',
  adjust: '#fbbf24',
  'too-far': '#fbbf24',
  'too-near': '#fb7185',
  offset: '#fbbf24',
  'no-person': '#94a3b8',
};

export class AlignmentStage {
  constructor({ video, canvas, onMetrics } = {}) {
    this.video = video;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    canvas.width = CANVAS_W;
    canvas.height = CANVAS_H;
    this.analyzer = new FrameAnalyzer();
    this.onMetrics = onMetrics || null;

    this.uid = `stage-${Math.random().toString(36).slice(2, 8)}-${Date.now().toString(36)}`;
    canvas.dataset.stageUid = this.uid;
    registry.stageUid = this.uid;
    registry.stageCreations += 1;
    registry.stagesAlive += 1;

    this.running = false;
    this.rafId = 0;
    this.metrics = null;
    this.sourceKind = null;
    this.lastAnalyzeAt = 0;
    this.lastUiAt = 0;
    this.lastTickEventAt = 0;
    this._waiters = new Set();

    mark('alignment:stage-created', { uid: this.uid });
  }

  start() {
    if (this.running) return;
    this.running = true;
    registry.rafLoops += 1;
    registry.rafLoopStarts += 1;
    mark('alignment:loop-start', { uid: this.uid });
    const loop = (now) => {
      if (!this.running) return;
      this.rafId = requestAnimationFrame(loop);
      this._frame(now);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop(reason = 'unmount') {
    if (!this.running) return;
    this.running = false;
    cancelAnimationFrame(this.rafId);
    registry.rafLoops = Math.max(0, registry.rafLoops - 1);
    registry.rafLoopStops += 1;
    registry.stagesAlive = Math.max(0, registry.stagesAlive - 1);
    for (const resolve of this._waiters) resolve({ how: 'stage-stopped' });
    this._waiters.clear();
    try {
      this.ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
    } catch {
      /* ignore */
    }
    mark('alignment:loop-stop', { uid: this.uid, reason });
  }

  setSourceKind(kind) {
    this.sourceKind = kind;
    registry.source = kind;
    this.metrics = null;
    this.analyzer.reset();
    try {
      this.ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
    } catch {
      /* ignore */
    }
  }

  // 等待当前输入真正呈现出第一帧（rVFC 优先，loadeddata/轮询兜底）。
  waitForFirstFrame(timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let pollId = 0;
      let timerId = 0;
      const finish = (how) => {
        if (settled) return;
        settled = true;
        clearInterval(pollId);
        clearTimeout(timerId);
        this.video.removeEventListener('loadeddata', onLoaded);
        this._waiters.delete(onStopped);
        resolve({ how, t: performance.now() });
      };
      const onStopped = () => finish('stage-stopped');
      this._waiters.add(onStopped);

      const onLoaded = () => finish('loadeddata');
      this.video.addEventListener('loadeddata', onLoaded);

      if (typeof this.video.requestVideoFrameCallback === 'function') {
        try {
          this.video.requestVideoFrameCallback(() => finish('rvfc'));
        } catch {
          /* 落到轮询 */
        }
      }

      pollId = setInterval(() => {
        if (this.video.readyState >= 2 && this.video.videoWidth > 0) {
          finish('poll');
        }
      }, 80);

      timerId = setTimeout(() => {
        if (this.video.readyState >= 2 && this.video.videoWidth > 0) finish('poll-timeout');
        else reject(new Error('等待视频首帧超时'));
      }, timeoutMs);
    });
  }

  _frame(now) {
    const video = this.video;
    if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      if (now - this.lastAnalyzeAt >= ANALYZE_INTERVAL_MS) {
        this.lastAnalyzeAt = now;
        try {
          const m = this.analyzer.analyze(video);
          if (m) this._publish(m, now);
        } catch (err) {
          mark('alignment:analyze-error', { message: err?.message || String(err) });
        }
      }
      this._render(now);
    }
  }

  _publish(m, now) {
    this.metrics = m;
    registry.alignmentTicks += 1;
    registry.lastAlignment = m;
    registry.alignmentHistory.push({ t: Date.now(), ...m });
    if (registry.alignmentHistory.length > 120) registry.alignmentHistory.shift();

    if (now - this.lastUiAt >= UI_INTERVAL_MS) {
      this.lastUiAt = now;
      if (typeof this.onMetrics === 'function') {
        try {
          this.onMetrics(m);
        } catch {
          /* UI 回调异常不影响循环 */
        }
      }
    }
    if (now - this.lastTickEventAt >= TICK_EVENT_INTERVAL_MS) {
      this.lastTickEventAt = now;
      mark('alignment:tick', {
        source: this.sourceKind,
        status: m.status,
        score: m.score,
        coverage: m.coverage,
        cx: m.cx,
        top: m.top,
        bottom: m.bottom,
      });
    }
  }

  _render(now) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

    const gx = GUIDE_BOX.x * CANVAS_W;
    const gy = GUIDE_BOX.y * CANVAS_H;
    const gw = GUIDE_BOX.w * CANVAS_W;
    const gh = GUIDE_BOX.h * CANVAS_H;
    const color = STATUS_COLOR[this.metrics?.status] || 'rgba(255,255,255,0.85)';

    // 中心竖线与头部参考圆
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 10]);
    ctx.beginPath();
    ctx.moveTo(CANVAS_W / 2, gy);
    ctx.lineTo(CANVAS_W / 2, gy + gh);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(CANVAS_W / 2, HEAD_CENTER_Y * CANVAS_H, HEAD_RADIUS * CANVAS_H, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // 引导框四角括号
    const bracket = 26;
    const lw = 4;
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    const corners = [
      [gx, gy, 1, 1],
      [gx + gw, gy, -1, 1],
      [gx, gy + gh, 1, -1],
      [gx + gw, gy + gh, -1, -1],
    ];
    for (const [x, y, dx, dy] of corners) {
      ctx.beginPath();
      ctx.moveTo(x + dx * bracket, y);
      ctx.lineTo(x, y);
      ctx.lineTo(x, y + dy * bracket);
      ctx.stroke();
    }

    // 检测到的人物包围盒
    if (this.metrics?.bbox) {
      const b = this.metrics.bbox;
      const bx = b.x * CANVAS_W;
      const by = b.y * CANVAS_H;
      const bw = b.w * CANVAS_W;
      const bh = b.h * CANVAS_H;
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 3;
      ctx.shadowColor = 'rgba(34,211,238,0.6)';
      ctx.shadowBlur = 12;
      ctx.strokeRect(bx, by, bw, bh);
      ctx.shadowBlur = 0;

      const label = `人物 ${this.metrics.score}分`;
      ctx.font = '600 20px "PingFang SC", "Microsoft YaHei", sans-serif';
      const tw = ctx.measureText(label).width;
      const pillW = tw + 18;
      // 标签贴包围盒右上角；包围盒贴近上沿时放到框内，避免与左上阶段药丸重叠
      const insideTop = by < 46;
      const rectY = insideTop ? by + 8 : by - 30;
      const rectX = Math.max(6, Math.min(CANVAS_W - pillW - 6, bx + bw - pillW));
      ctx.fillStyle = 'rgba(8,20,32,0.78)';
      roundRect(ctx, rectX, rectY, pillW, 30, 8);
      ctx.fill();
      ctx.fillStyle = '#a5f3fc';
      ctx.fillText(label, rectX + 9, rectY + 21);
    }

    // 缓慢扫描线，提示对齐分析正在运行
    const scanY = ((now / 14) % (CANVAS_H + 120)) - 60;
    const grad = ctx.createLinearGradient(0, scanY - 30, 0, scanY + 30);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.5, 'rgba(255,255,255,0.10)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, scanY - 30, CANVAS_W, 60);
    ctx.restore();
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
