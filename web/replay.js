// Loaded on demand the first time the user opens the replay drawer.
// Drives the fixed track through the same paint path the live ruler uses.

import { GESTURE_TRACK, REPLAY_FPS } from './workload.js';

const FRAME_MS = 1000 / REPLAY_FPS;
const lerp = (a, b, t) => a + (b - a) * t;

/** Interpolate the fixed track at frame i of `total` frames. */
export function frameAt(i, total) {
  const span = GESTURE_TRACK.length - 1;
  const u = Math.min(span, Math.max(0, (i / Math.max(1, total - 1)) * span));
  const a = GESTURE_TRACK[Math.floor(u)];
  const b = GESTURE_TRACK[Math.min(span, Math.floor(u) + 1)];
  const t = u - Math.floor(u);
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    mm: lerp(a.mm, b.mm, t),
    unit: t < 1 ? a.unit : b.unit,
  };
}

/** Resolve track fractions against the captured stage so readings are width-independent. */
export function layoutFrames(geometry, total) {
  const travelX = Math.max(0, geometry.stage.w - geometry.paper.w);
  const travelY = Math.max(0, geometry.stage.h - geometry.paper.h);
  const frames = [];
  for (let i = 0; i < total; i++) {
    const f = frameAt(i, total);
    frames.push({ x: f.x * travelX, y: f.y * travelY, mm: f.mm, unit: f.unit });
  }
  return frames;
}

/** Play the fixed track; resolves with timing, dropped frames and checkpoints. */
export function playReplay(ruler, { total = 220, onFrame, signal } = {}) {
  // A layout-free read settles any pending paint, so the measured read below is
  // the only one that can trigger a layout (and it measures the geometry once).
  void ruler.settle();
  const geometry = ruler.geometry('回放开始');
  const frames = layoutFrames(geometry, total);
  const checkpoints = {};
  let start = 0;
  let i = 0;
  let dropped = 0;
  let prevUnit = null;

  return new Promise((resolve) => {
    function step(ts) {
      if (signal && signal.aborted) return resolve({ aborted: true, geometry, total });
      if (!start) start = ts;
      const target = Math.min(frames.length - 1, Math.floor((ts - start) / FRAME_MS));
      if (target > i + 1) dropped += target - i - 1;   // frames coalesced into this tick
      for (; i <= target; i++) {
        const f = frames[i];
        if (f.unit !== prevUnit) {
          ruler.replayUnit(f.unit);
          prevUnit = f.unit;
        }
        ruler.playFrame(f);
        if (onFrame) onFrame(f, i);
        checkpoints[Math.round((i / (frames.length - 1)) * 100)] = ruler.reading().text;
      }
      if (i >= frames.length) {
        const elapsed = performance.now() - start;
        resolve({ geometry, total, dropped, elapsed, fps: total / (elapsed / 1000), checkpoints });
        return;
      }
      requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  });
}

/** Deterministic, timer-free playback used by the pixel comparison. */
export function stepReplay(ruler, total = 220) {
  const geometry = ruler.geometry('逐步回放');
  const frames = layoutFrames(geometry, total);
  const checkpoints = {};
  let prevUnit = null;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (f.unit !== prevUnit) { ruler.replayUnit(f.unit); prevUnit = f.unit; }
    ruler.playFrame(f);
    if (i % 20 === 0) checkpoints[i] = ruler.reading().text;
  }
  return { geometry, total, checkpoints, final: ruler.reading() };
}

export { GESTURE_TRACK, FRAME_MS };
