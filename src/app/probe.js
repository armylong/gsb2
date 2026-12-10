// Collection layer. Everything the replay wants to "observe" goes through
// here, and the enabled/disabled switch changes how much work this layer does:
//   on  – requestAnimationFrame sampler + longtask/resource observers + a
//         per-line perf mark
//   off – nothing but a cheap boolean check on the hot path
// The point of the switch is to be able to put a number on what collection
// itself costs, separately from the app's own work.

const FRAME_BUFFER = 2000;

export class Probe {
  constructor({enabled = true, runId = null} = {}) {
    this.enabled = Boolean(enabled);
    this.runId = runId;
    this.frames = [];
    this.longTasks = [];
    this.resources = [];
    this.lines = [];
    this.collectCostMs = 0;
    this.collectCalls = 0;
    this.rafId = 0;
    this.observers = [];
    this.startedAt = perfNow();
    this.lastFrameAt = 0;
    if (this.enabled) this.arm();
  }

  setEnabled(on) {
    const next = Boolean(on);
    if (next === this.enabled) return this.enabled;
    this.enabled = next;
    if (next) this.arm();
    else this.disarm();
    return this.enabled;
  }

  setRun(runId) {
    this.runId = runId;
  }

  arm() {
    if (this.observers.length) return;
    try {
      const long = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          this.longTasks.push({ start: e.startTime, duration: e.duration, name: e.name });
        }
      });
      long.observe({ type: 'longtask', buffered: true });
      this.observers.push(long);
    } catch {
      // longtask unsupported: leave the list empty, verify scripts check for it.
    }
    try {
      const res = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (e.initiatorType === 'fetch' || e.name.includes('/assets/') || e.name.includes('/stall/')) {
            this.resources.push({
              name: e.name,
              duration: Math.round(e.duration),
              initiator: e.initiatorType,
              transferSize: e.transferSize,
              start: e.startTime,
              end: e.responseEnd,
            });
          }
        }
      });
      res.observe({ type: 'resource', buffered: true });
      this.observers.push(res);
    } catch {
      /* ignore */
    }
    this.lastFrameAt = 0;
    const loop = (ts) => {
      if (!this.enabled) return;
      const t0 = perfNow();
      const gap = this.lastFrameAt ? ts - this.lastFrameAt : 0;
      this.lastFrameAt = ts;
      // Frame history is bounded: a long session must not grow without limit.
      if (this.frames.length >= FRAME_BUFFER) this.frames.shift();
      this.frames.push({ t: ts, gap });
      this.collectCostMs += perfNow() - t0;
      this.collectCalls += 1;
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  disarm() {
    for (const o of this.observers) {
      try { o.disconnect(); } catch { /* ignore */ }
    }
    this.observers = [];
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  /** Record one replayed log line. When collection is off this is a no-op. */
  line(event, extra = {}) {
    if (!this.enabled) return;
    const t0 = perfNow();
    this.lines.push({
      id: event.id,
      kind: event.kind,
      occurredAt: event.occurredAt,
      receivedAt: event.receivedAt,
      observedAt: t0,
      runId: this.runId,
      ...extra,
    });
    performance.mark(`line:${event.id}`, {
      detail: { runId: this.runId, kind: event.kind, occurredAt: event.occurredAt, receivedAt: event.receivedAt },
    });
    this.collectCostMs += perfNow() - t0;
  }

  /** Timed span, e.g. a rules chunk download or a synchronous evaluation. */
  span(name, startMs, endMs, detail = {}) {
    if (!this.enabled) return null;
    try {
      performance.measure(name, { start: startMs, end: endMs, detail: { runId: this.runId, ...detail } });
    } catch {
      /* ignore */
    }
    return { name, duration: endMs - startMs, ...detail };
  }

  snapshot() {
    const frames = this.frames;
    const gaps = frames.filter((f) => f.gap > 0).map((f) => f.gap);
    const sorted = [...gaps].sort((a, b) => a - b);
    const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
    const dropped = gaps.filter((g) => g > Math.max(34, median * 2)).length;
    const elapsed = frames.length ? frames[frames.length - 1].t - frames[0].t : 0;
    const fps = elapsed > 0 ? (frames.length - 1) / (elapsed / 1000) : 0;
    const longTotal = this.longTasks.reduce((s, e) => s + e.duration, 0);
    return {
      enabled: this.enabled,
      runId: this.runId,
      frames: frames.length,
      medianFrameGapMs: round(median),
      droppedFrames: dropped,
      fps: round(fps, 1),
      collectionCostMs: round(this.collectCostMs, 2),
      collectCalls: this.collectCalls,
      longTasks: this.longTasks.map((e) => ({ start: round(e.start), duration: round(e.duration) })),
      longTaskTotalMs: round(longTotal),
      resources: this.resources.map((r) => ({ name: stripOrigin(r.name), duration: r.duration, initiator: r.initiator })),
      linesCollected: this.lines.length,
      lines: this.lines,
    };
  }

  reset() {
    this.frames = [];
    this.longTasks = [];
    this.resources = [];
    this.lines = [];
    this.collectCostMs = 0;
    this.collectCalls = 0;
    if (this.enabled) { this.disarm(); this.arm(); }
  }
}

function perfNow() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
}

function stripOrigin(url) {
  try {
    const u = new URL(url);
    return u.pathname;
  } catch {
    return url;
  }
}

function round(n, digits = 0) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}
