// Entry for the two comparison pages. Same markup, same CSS, same paint path,
// same scripted gesture. Only the variant flag differs.
//
// clean: no layout-sensitive read during a gesture (geometry is read once up front).
// churn: the old "write then read it back to verify" pattern, one forced layout per
//        frame, plus label rebuilds that measure each node right after writing it.

import { mountRuler } from './ui.js';
import { createLayoutLog } from './measure.js';
import { layoutFrames } from './replay.js';

const variant = location.pathname.includes('churn') ? 'churn' : 'clean';
const root = document.getElementById('app');
const recorder = createLayoutLog();

const ruler = mountRuler(root, {
  variant,
  log: recorder,
  onReading(r) {
    window.__reading = r;
    const out = document.getElementById('live-out');
    if (out) out.textContent = r.text;
  },
});

function playFrames(frames, { checkpoints } = {}) {
  let prevUnit = null;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (f.unit !== prevUnit) { ruler.replayUnit(f.unit); prevUnit = f.unit; }
    ruler.playFrame(f);
    if (checkpoints && i % 20 === 0) checkpoints[i] = ruler.reading().text;
  }
}

window.__ruler = {
  ruler,
  variant,
  state: () => ruler.state,
  reading: () => ruler.reading(),
  reset: () => ruler.reset(),
  setMm: (v, src) => ruler.setMm(v, src),
  setUnit: (u) => ruler.setUnit(u),
  geometry: () => ruler.geometry(),
  flush: () => ruler.flush(),

  /** Drag-only: same positions and readings, unit held at mm. */
  dragOnly(total = 220) {
    ruler.reset();
    const geo = ruler.geometry('一次性读取');
    const frames = layoutFrames(geo, total);
    for (const f of frames) f.unit = 'mm';
    const checkpoints = {};
    recorder.begin();
    playFrames(frames, { checkpoints });
    const stats = recorder.end();
    return { total, stats, final: ruler.reading().text, geo, checkpoints };
  },

  /** Full track, including the two unit switches. */
  scriptedGesture(total = 220) {
    ruler.reset();
    const geo = ruler.geometry('一次性读取');
    const frames = layoutFrames(geo, total);
    const checkpoints = {};
    recorder.begin();
    playFrames(frames, { checkpoints });
    const stats = recorder.end();
    return { total, stats, final: ruler.reading().text, geo, checkpoints };
  },
};

document.documentElement.dataset.ready = '1';
