// 解析 Chrome trace, 把主线程各渲染阶段的耗时归因到放大镜交互事件
// 事件名约定见 version-*/app.js: performance.mark(`lens:${type}#${id}`)

const PHASES = {
  UpdateLayoutTree: "recalc-style",
  Layout: "layout",
  "LocalFrameView::performLayout": "layout",
  PrePaint: "prepaint",
  Layerize: "layerize",
  Paint: "paint",
  PaintImage: "paint-image",
  UpdateLayer: "update-layer",
  // 新版 Chrome(M135+) 已无 CompositeLayers:
  //  - 合成耗时取合成线程上的 Commit 完整事件(ph=X, 带 dur)
  //  - 合成次数数 BeginCommitCompositorFrame 瞬时事件(ph=I), 见下方单独统计
  // 光栅/GPU 在独立工作线程, 单列, 不并入主线程 renderTotal
  RasterTask: "raster",
  Commit: "composite",
  GPUTask: "gpu",
  ParseHTML: "parse-html",
  EventDispatch: "event-dispatch",
  TimerFire: "timer",
  FireAnimationFrame: "raf-callback",
  RequestMainThreadFrame: "main-frame-request",
};

const PHASE_KEYS = [...new Set([...Object.values(PHASES), "composite"])];

// 不参与"主线程渲染总耗时"的阶段(非渲染 / 非主线程)
const NON_RENDER_KEYS = new Set([
  "event-dispatch",
  "timer",
  "raf-callback",
  "main-frame-request",
  "raster",
  "composite",
  "gpu",
]);

function phaseOf(name) {
  return PHASES[name] || null;
}

export function parseTrace(traceJson) {
  const events = traceJson.traceEvents || traceJson;
  const marks = events
    .filter((e) => (e.cat || "").includes("blink.user_timing") && e.name && e.name.startsWith("lens:"))
    .map((e) => {
      const m = e.name.match(/^lens:(.+)#(\d+)$/);
      return m ? { ts: e.ts, type: m[1], id: Number(m[2]) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.ts - b.ts);

  const firstMarkTs = marks.length ? marks[0].ts : Number.POSITIVE_INFINITY;

  // trace 时钟(微秒)下的事件边界, 用于把渲染阶段切片归因
  const boundaries = marks.map((m) => m.ts);
  function ownerEvent(ts) {
    let lo = 0;
    let hi = boundaries.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (boundaries[mid] <= ts) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans >= 0 ? marks[ans] : null;
  }

  const perEvent = new Map(); // eventId -> { type, phases: {key: ms}, count }
  for (const m of marks) {
    perEvent.set(m.id, { id: m.id, type: m.type, ts: m.ts, phases: {}, phaseCount: {} });
  }
  const totals = Object.fromEntries(PHASE_KEYS.map((k) => [k, 0]));
  const counts = Object.fromEntries(PHASE_KEYS.map((k) => [k, 0]));
  let renderTotal = 0;

  // 汇总口径: 只统计首个 lens 埋点之后的渲染工作, 页面初始加载成本不计入交互对比
  function accumulate(ts, durUs, key) {
    if (ts < firstMarkTs) return false;
    const durMs = durUs / 1000;
    totals[key] += durMs;
    counts[key]++;
    if (!NON_RENDER_KEYS.has(key)) renderTotal += durMs;
    const owner = ownerEvent(ts);
    if (owner) {
      const bucket = perEvent.get(owner.id);
      bucket.phases[key] = (bucket.phases[key] || 0) + durMs;
      bucket.phaseCount[key] = (bucket.phaseCount[key] || 0) + 1;
    }
    return true;
  }

  for (const ev of events) {
    if (ev.ph !== "X" || typeof ev.dur !== "number") continue;
    const key = phaseOf(ev.name);
    if (!key) continue;
    accumulate(ev.ts, ev.dur, key);
  }
  // 合成帧数: BeginCommitCompositorFrame 为瞬时事件, 仅计数(耗时看 Commit 完整事件)
  for (const ev of events) {
    if (ev.name === "BeginCommitCompositorFrame" && ev.ts >= firstMarkTs) {
      counts.composite++;
    }
  }

  // trace 内 LayoutShift(disabled-by-default-blink.debug.layout)
  const traceShifts = events
    .filter((e) => e.name === "LayoutShift" && e.args && e.args.score)
    .map((e) => ({ ts: e.ts, score: e.args.score, hadRecentInput: Boolean(e.args.had_recent_input) }));

  return {
    marks,
    perEvent: [...perEvent.values()].sort((a, b) => a.id - b.id),
    totals,
    counts,
    renderTotal,
    traceShifts,
    span: marks.length ? { start: marks[0].ts, end: marks[marks.length - 1].ts } : null,
  };
}

export const RENDER_PHASE_KEYS = PHASE_KEYS;
