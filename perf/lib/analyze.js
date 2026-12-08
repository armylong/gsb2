// 合并页面侧埋点(rAF 帧间隔 / CLS / longtask / 交互事件)与 trace 渲染阶段,
// 输出版本级汇总 + 每次交互(事件 id)归因 + 每个开关回合(episode)汇总
import { RENDER_PHASE_KEYS } from "./parse-trace.js";

const JANK_MS = 1000 / 55;   // 低于约 55fps 算掉帧
const SEVERE_MS = 1000 / 30; // 低于 30fps 算严重长帧

const RENDER_KEYS = new Set([
  "recalc-style", "layout", "prepaint", "layerize", "paint", "paint-image",
  "update-layer", "composite", "parse-html",
]);
// 帧归因窗口: 一次交互之后 500ms 内的帧算在它头上, 之后视为空闲帧
const FRAME_WINDOW_MS = 500;

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx];
}

function summarizeDts(frames) {
  const dts = frames.map((f) => f.dt).sort((a, b) => a - b);
  return {
    frames: frames.length,
    jank: frames.filter((f) => f.dt > JANK_MS).length,
    severe: frames.filter((f) => f.dt > SEVERE_MS).length,
    p50: percentile(dts, 0.5),
    p95: percentile(dts, 0.95),
    max: dts.length ? dts[dts.length - 1] : 0,
  };
}

export function analyze(pageData, traceInfo) {
  const events = pageData.events.slice().sort((a, b) => a.id - b.id);
  const eventById = new Map(events.map((e) => [e.id, e]));

  // ---- rAF 掉帧按时间窗归因到最近前置交互(不依赖页面侧 eventId, 关闭后帧算空闲) ----
  const eventTimes = events.map((e) => e.t);
  const framesByEvent = new Map();
  let idleFrames = 0;
  for (const f of pageData.frames) {
    let owner = null;
    for (let i = eventTimes.length - 1; i >= 0; i--) {
      if (eventTimes[i] <= f.t) {
        if (f.t - eventTimes[i] <= FRAME_WINDOW_MS) owner = events[i];
        break;
      }
    }
    if (!owner) {
      idleFrames++;
      continue;
    }
    if (!framesByEvent.has(owner.id)) framesByEvent.set(owner.id, []);
    framesByEvent.get(owner.id).push(f);
  }

  // ---- CLS / longtask 按"最近的前置交互"归因 ----
  function latestEventAt(t) {
    let cur = null;
    for (const e of events) {
      if (e.t <= t) cur = e;
      else break;
    }
    return cur;
  }
  const shiftByEvent = new Map();
  let cls = 0;
  for (const s of pageData.layoutShifts) {
    cls += s.value;
    const owner = latestEventAt(s.startTime);
    if (owner) {
      const arr = shiftByEvent.get(owner.id) || [];
      arr.push(s);
      shiftByEvent.set(owner.id, arr);
    }
  }
  const longByEvent = new Map();
  for (const lt of pageData.longTasks) {
    const owner = latestEventAt(lt.startTime);
    if (owner) {
      const arr = longByEvent.get(owner.id) || [];
      arr.push(lt);
      longByEvent.set(owner.id, arr);
    }
  }

  // ---- trace 渲染阶段按 id 关联 ----
  const traceById = new Map((traceInfo.perEvent || []).map((p) => [p.id, p]));

  // ---- 逐事件行 ----
  const rows = events.map((e) => {
    const frameStats = summarizeDts(framesByEvent.get(e.id) || []);
    const shifts = shiftByEvent.get(e.id) || [];
    const lts = longByEvent.get(e.id) || [];
    const trace = traceById.get(e.id);
    return {
      id: e.id,
      type: e.type,
      t: Number(e.t.toFixed(2)),
      region: e.region || null,
      detail: ["activate", "handoff", "deactivate", "move", "key-move", "zoom", "high-request", "high-ready", "high-late-ignored"].includes(e.type)
        ? { ...e }
        : undefined,
      frames: frameStats,
      cls: Number(shifts.reduce((a, s) => a + s.value, 0).toFixed(5)),
      shiftCount: shifts.length,
      longTasks: lts.length,
      longTaskMs: Number(lts.reduce((a, x) => a + x.duration, 0).toFixed(2)),
      tracePhasesMs: Object.fromEntries(
        RENDER_PHASE_KEYS.map((k) => [k, Number((trace?.phases[k] || 0).toFixed(3))])
      ),
      traceRenderMs: Number(
        RENDER_PHASE_KEYS.filter((k) => RENDER_KEYS.has(k))
          .reduce((a, k) => a + (trace?.phases[k] || 0), 0).toFixed(3)
      ),
    };
  });

  // ---- 回合(episode): activate -> deactivate 之间的整段 ----
  const episodes = [];
  let cur = null;
  for (const e of events) {
    if (e.type === "activate") {
      cur = { region: e.region, mode: e.mode, startId: e.id, startT: e.t, eventIds: [e.id] };
    } else if (cur) {
      cur.eventIds.push(e.id);
      if (e.type === "deactivate") {
        cur.endId = e.id;
        cur.endT = e.t;
        episodes.push(cur);
        cur = null;
      }
    }
  }
  const episodeSummaries = episodes.map((ep) => {
    const epRows = rows.filter((r) => ep.eventIds.includes(r.id));
    const fr = epRows.flatMap((r) => framesByEvent.get(r.id) || []);
    return {
      region: ep.region,
      mode: ep.mode,
      durationMs: Number((ep.endT - ep.startT).toFixed(1)),
      events: ep.eventIds.length,
      frames: summarizeDts(fr),
      cls: Number(epRows.reduce((a, r) => a + r.cls, 0).toFixed(5)),
      layoutMs: Number(epRows.reduce((a, r) => a + r.tracePhasesMs.layout, 0).toFixed(2)),
      paintMs: Number(epRows.reduce((a, r) => a + r.tracePhasesMs.paint, 0).toFixed(2)),
      rasterMs: Number(epRows.reduce((a, r) => a + r.tracePhasesMs.raster, 0).toFixed(2)),
      compositeMs: Number(epRows.reduce((a, r) => a + r.tracePhasesMs.composite, 0).toFixed(2)),
      renderMs: Number(epRows.reduce((a, r) => a + r.traceRenderMs, 0).toFixed(2)),
      longTaskMs: Number(epRows.reduce((a, r) => a + r.longTaskMs, 0).toFixed(2)),
    };
  });

  const allFrameStats = summarizeDts(pageData.frames);
  return {
    version: pageData.version,
    idleFrames,
    summary: {
      events: events.length,
      highRequests: pageData.highRequests,
      clsTotal: Number(cls.toFixed(5)),
      layoutShiftCount: pageData.layoutShifts.length,
      longTaskCount: pageData.longTasks.length,
      longTaskMs: Number(pageData.longTasks.reduce((a, x) => a + x.duration, 0).toFixed(2)),
      frames: allFrameStats,
      idleFrames,
      traceRenderMs: Number(traceInfo.renderTotal.toFixed(2)),
      tracePhaseTotalsMs: Object.fromEntries(
        RENDER_PHASE_KEYS.map((k) => [k, Number((traceInfo.totals[k] || 0).toFixed(2))])
      ),
    },
    episodes: episodeSummaries,
    rows,
  };
}

export { JANK_MS, SEVERE_MS };
