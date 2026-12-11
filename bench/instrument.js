// In-page instrumentation for the latency bench. Injected after the page's
// own modules run, so it observes them without changing app behavior.
//
// Records, per keystroke (matched by character):
//   arrivalAt  when the keydown reached the page (capture phase)
//   echoAt     first moment the character was visible in the input field
//              (input event + an 8 ms poll, so a handler that clears the field
//              cannot hide a paint)
// and, for context, every long task / long-animation-frame / event-timing
// interval, plus the map status timeline.
//
// Send time is not recorded here: Chrome rewrites event.timeStamp to the
// delivery time while the renderer is blocked. The bench supplies the Node
// clock's send time and converts it into the page clock with a single offset
// (performance.timeOrigin + sampled performance.now()).

export const INSTRUMENT = `
(() => {
  const B = (window.__checkinBench = window.__checkinBench || {});
  // Idempotent: re-injecting must not start a second set of observers/polls
  // (duplicates would double-count, and a second poll interval would leak).
  if (B.__instrumented) { B.resetKeys && B.resetKeys(); return; }
  B.__instrumented = true;
  B.longTasks = [];
  B.eventTimings = [];
  B.loaf = [];
  B.keyEvents = [];
  B.echoes = [];

  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) B.longTasks.push({ start: e.startTime, duration: e.duration });
    }).observe({ type: "longtask", buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        B.eventTimings.push({
          name: e.name, start: e.startTime,
          processingStart: e.processingStart, processingEnd: e.processingEnd,
          duration: e.duration, interactionId: e.interactionId || 0,
        });
      }
    }).observe({ type: "event", durationThreshold: 16, buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        B.loaf.push({
          start: e.startTime, duration: e.duration, blockingDuration: e.blockingDuration,
          renderStart: e.renderStart, styleAndLayoutStart: e.styleAndLayoutStart,
          firstRenderTime: e.firstRenderTime,
          invokers: (e.scripts || []).map((s) => s.invoker),
        });
      }
    }).observe({ type: "long-animation-frame", buffered: true });
  } catch {}

  const input = document.getElementById("seat-input");

  addEventListener("keydown", (e) => {
    B.keyEvents.push({ key: e.key, arrivalAt: performance.now(), via: "keydown" });
  }, true);

  const seen = new Map(); // key -> echoAt
  function checkValue() {
    const value = input ? input.value : "";
    for (let i = 0; i < B.keyEvents.length; i++) {
      const ev = B.keyEvents[i];
      if (!seen.has(ev.key) && value.includes(ev.key)) {
        const t = performance.now();
        seen.set(ev.key, t);
        B.echoes.push({ key: ev.key, echoAt: t, valueAtEcho: value });
      }
    }
  }
  if (input) input.addEventListener("input", checkValue, true);
  const poll = setInterval(checkValue, 8);
  B.stopPoll = () => clearInterval(poll);

  // Heartbeat: a 4 ms timer that records its own lateness. During a long task
  // the timer cannot fire, so consecutive heartbeat timestamps reveal the exact
  // blocked window — including browser-side style/layout/paint that Performance
  // APIs report incompletely (longtask/LoAF can miss a one-shot insertion's
  // paint even though the page is visibly stalled).
  B.heartbeat = [];
  const hbTick = () => {
    B.heartbeat.push(performance.now());
    setTimeout(hbTick, 4);
  };
  setTimeout(hbTick, 4);

  // Blocked intervals: heartbeat gaps over a threshold. The gap runs from the
  // last tick that fired to the tick that finally fired.
  B.blockedIntervals = (thresholdMs = 30) => {
    const out = [];
    const hb = B.heartbeat;
    for (let i = 1; i < hb.length; i++) {
      const gap = hb[i] - hb[i - 1];
      if (gap >= thresholdMs) out.push({ start: hb[i - 1], end: hb[i], gapMs: gap });
    }
    return out;
  };

  B.snapshot = () => ({
    heartbeat: B.heartbeat.slice(),
    keyEvents: B.keyEvents.slice(),
    echoes: B.echoes.slice(),
    // The app's ordered check-in records, so the report can prove that
    // submissions made during a block keep their input order.
    records: window.__checkinBench.store
      ? window.__checkinBench.store.state().records.map((r) => ({
          seq: r.seq,
          code: r.code,
          action: r.action,
          ok: r.ok,
          applies: r.applies,
        }))
      : [],
    longTasks: B.longTasks.slice(),
    eventTimings: B.eventTimings.slice(),
    loaf: B.loaf.slice(),
    status: B.status.slice(),
    marks: B.marks.slice(),
    now: performance.now(),
    origin: performance.timeOrigin,
  });

  B.resetKeys = () => {
    B.keyEvents = [];
    B.echoes = [];
    seen.clear();
    if (input) input.value = "";
  };
})();
`;

// Samples page performance.now() and timeOrigin and returns them to Node, so
// the bench can convert Node send times into page-clock times exactly once.
export const SAMPLE_CLOCK = `(async () => ({ origin: performance.timeOrigin, now: performance.now(), wall: Date.now() }))()`;

// Resolves when the map (or its failure placeholder) finished. Overlapping
// long tasks can make a single poll look stale, so this always waits.
export const WAIT_MAP = `(async () => {
  const deadline = performance.now() + 9000;
  while (performance.now() < deadline) {
    if (window.__checkinBench.ready) return "ready";
    const phases = window.__checkinBench.status.map((s) => s.phase);
    if (phases.some((p) => p.endsWith(":failed") || p === "geometry:empty")) return "failed";
    await new Promise((r) => setTimeout(r, 50));
  }
  return "timeout";
})()`;
