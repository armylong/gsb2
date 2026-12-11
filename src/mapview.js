// Lazy map orchestration. Imported dynamically by app.js the first time the
// user opens the map, so neither this file nor map.js nor map-core.js is
// requested at page load.
//
// Guarantees:
//  - geometry is fetched only while the map is open;
//  - heavy processing runs in a worker by default (main thread stays free);
//    `mode: "sync"` runs the identical pipeline on the main thread and is the
//    control build for the latency experiment;
//  - every failure/empty path leaves check-in untouched and offers a retry;
//  - reopening (or retrying) paints the *current* check-in state.

// This module is itself dynamically imported by app.js, so importing map.js
// statically here is still lazy relative to page load.
import {
  SeatChart,
  bandForScale,
  buildWholeScene,
  seatChunk,
} from "./map.js";

// Render slicing. Measured in this fixture (~64k seats): one 3,000-seat
// insertion is a few ms of string/DOM work, but the browser's style/layout/
// paint of the growing SVG costs roughly 0.1–0.3 ms per already-inserted seat,
// so each frame's commit grows as the chart fills. Smaller slices mean more
// frames (more total time) but a lower per-frame ceiling; 3,000 is a tradeoff
// point. The control build inserts the whole scene at once for contrast.
const CHUNK_SEATS = 3000;

// `submitSeat(action, code)` is supplied by app.js so the map never needs the
// seat-code parser; it routes map clicks through the exact same check-in path.
export function createMapController({ root, store, venue, status = () => {}, submitSeat }) {
  let chart = null;
  let controller = new AbortController();
  let unsubscribe = null;
  let model = null;

  const setStatus = (phase, detail = {}) => {
    try {
      status({ phase, ...detail });
    } catch {
      /* status reporting must never break the map */
    }
  };

  function placeholder(message, retry) {
    const box = document.createElement("div");
    box.className = "map-placeholder";
    const p = document.createElement("p");
    p.textContent = message;
    box.appendChild(p);
    if (retry) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "重新加载排座图";
      btn.addEventListener("click", () => open());
      box.appendChild(btn);
    }
    root.replaceChildren(box);
  }

  function teardown() {
    controller.abort();
    controller = new AbortController();
    if (unsubscribe) unsubscribe();
    unsubscribe = null;
    if (chart) chart.dispose();
    chart = null;
  }

  // ---- open -------------------------------------------------------------
  async function open(options = {}) {
    teardown();
    const signal = controller.signal;
    const mode = options.mode === "sync" ? "sync" : "worker";
    const simulation = options.simulation || "none";
    setStatus("open", { mode, simulation });

    // 1. geometry (requirement 3: requested only now)
    setStatus("geometry:request");
    let geometry;
    try {
      geometry = await fetchGeometry(signal, simulation, setStatus);
    } catch (err) {
      if (isAbort(err) || signal.aborted) return null;
      setStatus("geometry:failed", { message: errText(err) });
      placeholder("排座图资源暂时加载失败。签到不受影响，可重新加载排座图。", true);
      return null;
    }
    if (signal.aborted) return null;
    if (geometry.empty) {
      setStatus("geometry:empty");
      placeholder("排座图为空。签到不受影响，可重新加载排座图。", true);
      return null;
    }
    setStatus("geometry:downloaded", { bytes: geometry.bytes });
    if (geometry.parseMs != null) setStatus("geometry:parsed", { parseMs: geometry.parseMs });

    // 2. processing
    setStatus("build:start", { mode });
    const buildStart = performance.now();
    let built;
    try {
      // Worker mode sends raw text so JSON.parse happens on the worker. Sync
      // mode parses here on purpose: it is the control build.
      built =
        mode === "sync"
          ? await runSync(geometry, venue, setStatus)
          : await runInWorker(geometry.text, signal, setStatus);
    } catch (err) {
      if (isAbort(err) || signal.aborted) return null;
      setStatus("build:failed", { message: errText(err) });
      placeholder("排座图处理失败。签到不受影响，可重新加载排座图。", true);
      return null;
    }
    if (signal.aborted) return null;
    model = built;
    setStatus("build:done", {
      ms: Math.round(performance.now() - buildStart),
      seats: built.n,
      labels: built.labelTotal,
      phases: built.timings,
      workerMs: built.workerTotalMs,
    });

    // 3. render
    setStatus("render:start");
    const renderStart = performance.now();
    const band = bandForScale(1);
    try {
      if (options.oneShot) {
        // Control render: one unyielding insertion, deliberately naive.
        const whole = buildWholeScene(built, venue, band);
        root.replaceChildren();
        const holder = document.createElement("div");
        holder.className = "map-scene";
        root.appendChild(holder);
        holder.insertAdjacentHTML("beforeend", whole);
        chart = SeatChart.adopt({ root, model: built, venue, signal });
      } else {
        // Shipped render: sizes each slice by a wall-clock budget, so no
        // single insertion becomes a long task regardless of zoom/label band.
        // A fixed seat count would still block once labels inflate the markup.
        chart = new SeatChart({ root, model: built, venue, signal }).mount();
        for (let start = 0; start < built.n; start += CHUNK_SEATS) {
          if (signal.aborted) return null;
          chart.appendChunk(
            seatChunk(built, venue, band, start, Math.min(start + CHUNK_SEATS, built.n)),
            start,
          );
          // A frame boundary lets queued input events run between slices.
          await macrotask();
        }
        chart.finish();
      }
    } catch (err) {
      if (isAbort(err) || signal.aborted) return null;
      setStatus("render:failed", { message: errText(err) });
      placeholder("排座图绘制失败。签到不受影响，可重新加载排座图。", true);
      return null;
    }
    if (signal.aborted) return null;
    setStatus("render:done", { ms: Math.round(performance.now() - renderStart), oneShot: Boolean(options.oneShot) });

    // 4. paint check-ins + wire events
    unsubscribe = paintAndSubscribe();
    chart.on("hover", (index) => {
      setStatus("map:hover", { code: index == null ? null : chart.codeAt(index) });
    });
    chart.on("activate", (index) => {
      const code = chart.codeAt(index);
      if (!code) return;
      // A seat click toggles check-in through the same store the form uses,
      // so the map and the records never disagree.
      const action = store.state().checkedInSet.has(code) ? "undo" : "checkin";
      const record = submitSeat ? submitSeat(action, code) : null;
      setStatus("map:activate", { code, action, ok: record ? record.ok : false });
    });
    setStatus("ready", { mode, seats: built.n, painted: store.state().count });
    return chart;
  }

  function paintAndSubscribe() {
    if (!chart) return null;
    const { checkedInSet } = store.state();
    chart.applyAll(checkedInSet);
    return store.subscribe((state, record) => {
      if (!chart) return;
      // Fast path: a single applied check-in/undo carries its canonical index,
      // so the map repaints one seat without scanning 64k nodes.
      if (record && record.ok && record.applies && Number.isInteger(record.index) && record.index >= 0) {
        chart.applyOne(record.index, record.action === "checkin");
        return;
      }
      // Non-applied idempotent repeats change nothing, so skip them too.
      if (record && record.ok && !record.applies) return;
      // Reset or an unexpected state change: full repaint.
      if (record) chart.applyAll(state.checkedInSet);
    });
  }

  // Requirement 2: re-render an open map against the live store (used after a
  // resource recovers, or when the map is reopened without re-fetching).
  async function refresh() {
    if (!model) return open();
    const signal = controller.signal;
    teardown();
    const band = bandForScale(1);
    chart = new SeatChart({ root, model, venue, signal }).mount();
    for (let start = 0; start < model.n; start += CHUNK_SEATS) {
      if (signal.aborted) return null;
      chart.appendChunk(seatChunk(model, venue, band, start, Math.min(start + CHUNK_SEATS, model.n)), start);
      await macrotask();
    }
    chart.finish();
    unsubscribe = paintAndSubscribe();
    setStatus("refresh:done", { painted: store.state().count });
    return chart;
  }

  function close() {
    teardown();
    root.replaceChildren();
    setStatus("closed");
  }

  function dispose() {
    teardown();
    model = null;
    root.replaceChildren();
  }

  return {
    open,
    close,
    refresh,
    dispose,
    get chart() {
      return chart;
    },
  };
}

// ---- processing paths ---------------------------------------------------

async function runInWorker(text, signal, setStatus) {
  let worker;
  try {
    worker = new Worker(new URL("./layout-worker.js", import.meta.url), {
      type: "module",
      name: "seat-layout",
    });
  } catch (err) {
    // Environments without module workers: fail the map, keep check-in.
    throw new Error("无法启动排座图处理线程：" + errText(err));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      worker.terminate();
      reject(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    worker.addEventListener("message", (event) => {
      const data = event.data;
      if (!data || data.kind !== "done") return;
      signal.removeEventListener("abort", onAbort);
      worker.terminate();
      if (data.error) reject(new Error(data.error));
      else resolve(data.model);
    });
    worker.addEventListener("error", (event) => {
      signal.removeEventListener("abort", onAbort);
      worker.terminate();
      reject(new Error(event.message || "layout worker failed"));
    });
    // Passing the raw text keeps JSON.parse on the worker thread.
    worker.postMessage({ kind: "process", text });
  });
}

async function runSync(geometry, venue, setStatus) {
  const { processModel } = await import("./map.js");
  // In sync mode the geometry arrives as raw text (fetchGeometry skips parsing
  // for this mode), so the control pays the JSON.parse cost on the main thread
  // exactly as an unparked synchronous implementation would.
  const parseStart = performance.now();
  const json = geometry.json || JSON.parse(geometry.text);
  const parseMs = Math.round((performance.now() - parseStart) * 10) / 10;
  const t0 = performance.now();
  const model = processModel(json, venue);
  const t1 = performance.now();
  setStatus("build:sync", {
    ms: Math.round(t1 - t0),
    parseMs,
    phases: model.timings,
  });
  return model;
}

// ---- geometry -----------------------------------------------------------

async function fetchGeometry(signal, simulation, setStatus) {
  if (simulation === "empty") {
    return { empty: true };
  }
  if (simulation === "fail") {
    throw new Error("模拟的排座图资源失败");
  }
  const res = await fetch(new URL("../fixtures/seat-geometry.json", import.meta.url), {
    signal,
    credentials: "same-origin",
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`座位数据请求失败（HTTP ${res.status}）`);
  const text = await res.text();
  // Worker mode returns raw text: the worker parses it, so the main thread
  // never pays JSON.parse. runSync() parses it here for the sync control.
  return { text, bytes: text.length, parseMs: null };
}

// ---- helpers ------------------------------------------------------------

function macrotask() {
  // `setTimeout(0)` is clamped to ~4 ms after a few nested levels, which for
  // ~160 slices adds seconds. requestAnimationFrame runs once per frame and —
  // importantly — Chrome dispatches queued input events before rAF callbacks,
  // so keystrokes still get handled between render slices.
  //
  // `__labConfig.inputYield` (bench-only) adds a deliberate busy delay so the
  // experiment can hold the thread busy while keys arrive, as a slow product
  // task would.
  const extra = Number((window.__labConfig && window.__labConfig.inputYield) || 0);
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      if (extra > 0) {
        const t = performance.now();
        while (performance.now() - t < extra) {
          /* busy */
        }
      }
      resolve();
    });
  });
}

function isAbort(err) {
  return err && (err.name === "AbortError" || err.code === 20);
}

function abortError() {
  return new DOMException("Aborted", "AbortError");
}

function errText(err) {
  return String(err && err.message ? err.message : err);
}
