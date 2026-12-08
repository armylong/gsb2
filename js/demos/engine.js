// demos/engine.js —— 两个示范共用的承压动画引擎
// 连续模式：rAF 驱动，progress 0→1 模拟逐级加砝码；可暂停/继续/复位
// 减弱动态效果：不跑连续动画，改为四个关键阶段定格，可逐阶段切换
import { createFrameSampler, logEvent } from '../telemetry.js';
import { getSnapshot } from '../settings.js';

const DURATION_MS = 6000; // 完整加荷过程时长

export function createEngine(canvas, demoDef, { onStageChange, onFrameStats } = {}) {
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = 800, H = 360;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  canvas.setAttribute('aria-label', demoDef.ariaLabel);

  let progress = 0;          // 0..1
  let playing = false;
  let rafId = null;
  let lastTs = 0;
  const sampler = createFrameSampler(demoDef.id);
  const reduced = () => getSnapshot().reducedMotion;

  function stageIndex() {
    const caps = demoDef.stages.length;
    return Math.min(caps - 1, Math.floor(progress * caps + 1e-9));
  }
  let lastStage = -1;

  function emitStage() {
    const idx = stageIndex();
    if (idx !== lastStage) {
      lastStage = idx;
      onStageChange && onStageChange(demoDef.stages[idx], idx);
      logEvent('demo:stage', { id: demoDef.id, index: idx, name: demoDef.stages[idx].name });
    }
  }

  function draw() {
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, W, H);
    demoDef.draw(ctx, { W, H, progress, reduced: reduced() });
    ctx.restore();
  }

  function loop(ts) {
    if (!playing) return;
    if (!lastTs) lastTs = ts;
    progress += (ts - lastTs) / DURATION_MS;
    lastTs = ts;
    if (progress >= 1) {
      progress = 1;
      playing = false;
      sampler.stop();
      onFrameStats && onFrameStats(sampler.stats());
      logEvent('demo:finished', { id: demoDef.id });
    }
    // 每帧工作计时：结构计算 + 绘制，CPU 降速时 workMs 会显著上升
    const workStart = performance.now();
    if (demoDef.computeWork) demoDef.computeWork(progress);
    draw();
    sampler.recordWork(performance.now() - workStart);
    emitStage();
    if (playing) rafId = requestAnimationFrame(loop);
  }

  return {
    id: demoDef.id,
    isReduced: reduced,
    stages: demoDef.stages,

    play() {
      if (playing || reduced()) return;
      if (progress >= 1) progress = 0;
      playing = true;
      lastTs = 0;
      sampler.start();
      rafId = requestAnimationFrame(loop);
      logEvent('demo:play', { id: demoDef.id, progress });
    },

    pause() {
      if (!playing) return;
      playing = false;
      cancelAnimationFrame(rafId);
      sampler.stop();
      onFrameStats && onFrameStats(sampler.stats());
      logEvent('demo:pause', { id: demoDef.id, progress });
    },

    reset() {
      playing = false;
      if (rafId) cancelAnimationFrame(rafId);
      sampler.stop();
      progress = 0;
      lastStage = -1;
      draw();
      emitStage();
      onFrameStats && onFrameStats(sampler.stats());
      logEvent('demo:reset', { id: demoDef.id });
    },

    // 减弱动效模式：直接定格到某个关键阶段
    gotoStage(index) {
      const caps = demoDef.stages.length;
      const idx = Math.max(0, Math.min(caps - 1, index));
      progress = (idx + 0.5) / caps; // 落在该阶段区间中部
      playing = false;
      if (rafId) cancelAnimationFrame(rafId);
      draw();
      emitStage();
      logEvent('demo:goto-stage', { id: demoDef.id, index: idx });
    },

    snapshot() {
      return {
        progress,
        playing,
        reducedMotion: reduced(),
        stage: stageIndex(),
        frames: sampler.stats(),
      };
    },

    destroy() {
      playing = false;
      if (rafId) cancelAnimationFrame(rafId);
      sampler.stop();
      logEvent('demo:destroy', { id: demoDef.id });
    },
  };
}
