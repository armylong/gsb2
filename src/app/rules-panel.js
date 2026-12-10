// Explanation panel, loaded lazily on first open.
//
// What this file is responsible for is making the *delayed open* real:
//   - nothing is fetched until the user clicks 打开规则
//   - switching examples fetches a different bundle; re-opening a cached one
//     is synchronous
//   - `openWithDelay` reproduces the "slow open" case: the bundle downloads
//     fast but the panel still waits before painting, which lets the sample
//     separate download cost from evaluation cost.

import { EXAMPLES } from './rules.js';

export class RulesPanel {
  constructor({ loader, onChange = () => {} } = {}) {
    this.loader = loader;
    this.onChange = onChange;
    this.current = null;
    this.opened = [];
    this.pending = null;
    this.history = [];
    this.examples = EXAMPLES;
  }

  async open({ exampleId = EXAMPLES[0].id, delayMs = 0, chunkDelayMs = 0, evalMs = 0 } = {}) {
    if (this.current && this.current.exampleId === exampleId) return this.current;
    if (this.pending) return this.pending;
    this.pending = this.load(exampleId, { delayMs, chunkDelayMs, evalMs }).finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  async switch(exampleId, opts = {}) {
    return this.open({ exampleId, ...opts });
  }

  async load(exampleId, { delayMs = 0, chunkDelayMs = 0, evalMs = 0 } = {}) {
    const t0 = performance.now();
    this.emit({ status: 'loading', exampleId });
    const loaded = await this.loader.load(exampleId, fetch, { chunkDelayMs, evalMs });
    const loadEnd = performance.now();
    if (delayMs > 0) await wait(delayMs);
    const paintEnd = performance.now();
    const first = !this.opened.includes(exampleId);
    if (first) this.opened.push(exampleId);
    this.current = {
      exampleId,
      title: loaded.parsed.title || exampleId,
      body: loaded.parsed.body,
      cases: loaded.parsed.cases,
      note: loaded.parsed.note || '',
      request: loaded.record,
      timings: {
        downloadMs: Math.round(loadEnd - t0),
        delayMs,
        paintMs: Math.round(paintEnd - loadEnd),
        totalMs: Math.round(paintEnd - t0),
      },
      first,
    };
    this.history.push({ exampleId, at: Math.round(paintEnd), first, timings: this.current.timings });
    this.emit({ status: 'ready', exampleId });
    this.emit();
    return this.current;
  }

  /**
   * Show an already-materialised bundle that was not fetched through the
   * normal example list (the slow-download supplement). Keeps the panel's
   * "opened" bookkeeping honest: it was downloaded, so it is cached.
   */
  showCached(exampleId, cached) {
    const first = !this.opened.includes(exampleId);
    if (first) this.opened.push(exampleId);
    this.current = {
      exampleId,
      title: cached.parsed?.title || exampleId,
      body: cached.parsed?.body || '',
      cases: cached.parsed?.cases || [],
      note: cached.parsed?.note || '',
      request: cached.record || null,
      timings: {
        downloadMs: Math.round(cached.record?.downloadMs || 0),
        delayMs: 0,
        paintMs: 0,
        totalMs: Math.round(cached.record?.downloadMs || 0) + Math.round(cached.record?.parseMs || 0),
      },
      first,
    };
    this.emit();
    return this.current;
  }

  close() {
    this.current = null;
    this.emit({ status: 'closed' });
  }

  emit(extra = {}) {
    this.onChange({
      current: this.current,
      opened: [...this.opened],
      history: [...this.history],
      examples: EXAMPLES,
      ...extra,
    });
  }
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export { EXAMPLES };
