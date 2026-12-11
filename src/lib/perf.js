// Timing and layout-shift instrumentation. It is imported by both pages and
// is small enough to stay on the critical path.

const PERF = {
  build: 'unknown',
  bootAt: typeof performance !== 'undefined' ? performance.now() : 0,
  marks: [],
  layoutShifts: [],
  answers: [],
};

export function initPerf(build) {
  PERF.build = build;
  if (typeof window === 'undefined') return PERF;
  if (window.__stagePerf) return window.__stagePerf;
  window.__stagePerf = PERF;
  PERF.bootAt = performance.now();

  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        PERF.layoutShifts.push({
          value: entry.value,
          hadRecentInput: !!entry.hadRecentInput,
          startTime: entry.startTime,
          seq: PERF.marks.findLast?.((mark) => mark.t <= entry.startTime)?.seq ?? null,
          sources: (entry.sources || []).map((source) => ({
            previous: rect(source.previousRect),
            current: rect(source.currentRect),
          })),
        });
      }
    });
    observer.observe({ type: 'layout-shift', buffered: true });
    PERF.observer = observer;
  } catch {
    // Older engines lack layout-shift; reporters still work.
  }
  return PERF;
}

function rect(value) {
  if (!value) return null;
  return { x: value.x, y: value.y, width: value.width, height: value.height };
}

export function mark(name, detail = {}) {
  const t = performance.now();
  const entry = { name, t, wall: Date.now(), ...detail };
  PERF.marks.push(entry);
  return entry;
}

export function layoutShiftIndex() {
  return PERF.layoutShifts.length;
}

export function recordAnswer(record) {
  PERF.answers.push(record);
  return record;
}

export function snapshot() {
  return {
    build: PERF.build,
    bootAt: round(PERF.bootAt),
    marks: PERF.marks.slice(),
    answers: PERF.answers.slice(),
    layoutShifts: PERF.layoutShifts.slice(),
  };
}

function round(value) {
  return Math.round(value * 1e6) / 1e6;
}
