// Framework-free log store: the part that has to survive out-of-order and
// late delivery. A run is a single playback session; ingesting more events
// into it never appends blindly, every snapshot is re-derived from
// occurredAt so a late command can still open a row that later display/task
// lines attach to.
//
// Ordering contract
//   canonical order : occurredAt asc, then receivedAt asc, then id asc
//   arrival order   : receivedAt asc, then occurredAt asc, then id asc
//   rows           : operation rows (command + display + tasks) and standalone
//                    rows (sensor / stall flush) interleaved by start time.
//
// A row is rebuilt on every snapshot; it is never mutated by ingestion, so
// two snapshots cannot disagree about where a line belongs.

export const LATE_THRESHOLD_MS = 3_000;

const idCmp = (a, b) => String(a.id).localeCompare(String(b.id));
const cmpCanonical = (a, b) =>
  a.occurredAt - b.occurredAt || a.receivedAt - b.receivedAt || idCmp(a, b);
const cmpArrival = (a, b) =>
  (a.arrivalSeq ?? Infinity) - (b.arrivalSeq ?? Infinity) ||
  a.receivedAt - b.receivedAt ||
  a.occurredAt - b.occurredAt ||
  idCmp(a, b);

export class Run {
  constructor(runId, meta = {}) {
    this.runId = runId;
    this.label = meta.label || runId;
    this.round = meta.round ?? null;
    this.startedAtWall = meta.startedAtWall ?? 0; // performance.now() when round started
    this.baseEpoch = meta.baseEpoch ?? 0;
    this.span = meta.span ?? 0;
    this.events = new Map(); // id -> event, ingest is idempotent per id
    this.ingestSeq = 0;
    this.batchSeq = 0;
  }

  /** Accepts (batch) or (runId, batch) so store and run call sites match. */
  ingest(a, b) {
    const batch = Array.isArray(a) ? a : Array.isArray(b) ? b : [];
    const batchNo = ++this.batchSeq;
    let added = 0;
    for (const event of batch || []) {
      if (this.events.has(event.id)) continue;
      // Arrival ordinal is assigned at ingestion, never re-derived from
      // timestamps: a flushed batch shares one receivedAt, and only the
      // ordinal says which line the browser actually saw first.
      event.arrivalSeq = ++this.ingestSeq;
      event.arrivalBatch = batchNo;
      this.events.set(event.id, event);
      added += 1;
    }
    return added;
  }

  /** Events in canonical (occurrence) order, optionally restricted to [from, to) in epoch ms. */
  ordered({ from, to } = {}) {
    const all = [...this.events.values()].filter((e) => {
      if (!Number.isFinite(e.occurredAt)) return false;
      if (from != null && e.occurredAt < from) return false;
      if (to != null && e.occurredAt >= to) return false;
      return true;
    });
    all.sort(cmpCanonical);
    return all;
  }

  /** Arrival order, for the "what actually happened when it hit the browser" view. */
  arrival({ from, to } = {}) {
    const all = [...this.events.values()].filter((e) => {
      if (!Number.isFinite(e.receivedAt)) return false;
      if (from != null && e.receivedAt < from) return false;
      if (to != null && e.receivedAt >= to) return false;
      return true;
    });
    all.sort(cmpArrival);
    return all;
  }

  /**
   * Group canonical events into display rows. Late lines do not get their own
   * trailing row: because we walk by occurredAt, a command that arrives after
   * its display still opens the row and the display attaches underneath it.
   */
  rows(opts = {}) {
    const events = this.ordered(opts);
    const rows = [];
    const byOp = new Map(); // opId -> operation row
    for (const e of events) {
      if (e.kind === 'command' || e.kind === 'display' || e.kind === 'task') {
        const opKey = e.opId || e.id;
        let row = byOp.get(opKey);
        if (!row) {
          row = {
            type: 'operation',
            id: `op:${opKey}`,
            opId: opKey,
            at: e.occurredAt,
            endAt: e.occurredAt,
            command: null,
            display: null,
            tasks: [],
            delayed: false,
            lines: [],
            orphan: false,
          };
          byOp.set(opKey, row);
          rows.push(row);
        }
        if (e.kind === 'command') row.command = e;
        else if (e.kind === 'display') row.display = e;
        else row.tasks.push(e);
        // If the command fell outside the window we still show the row, but
        // flag it so the viewer does not mistake it for an aligned operation.
        if (!row.command) row.orphan = true;
        row.lines.push(e);
        row.at = Math.min(row.at, e.occurredAt);
        row.endAt = Math.max(row.endAt, e.occurredAt);
        row.delayed = row.delayed || isLate(e);
        continue;
      }
      // Standalone (sensor / stall / exporter) rows.
      rows.push({
        type: 'line',
        id: `line:${e.id}`,
        opId: null,
        at: e.occurredAt,
        endAt: e.occurredAt,
        command: null,
        display: null,
        tasks: [],
        delayed: isLate(e),
        lines: [e],
        line: e,
        orphan: false,
      });
    }
    // Sort lines inside each operation row by occurrence so the late batch
    // still reads 指令 -> 显示 -> 任务.
    for (const row of rows) {
      if (row.type === 'operation') {
        row.lines.sort((a, b) => a.occurredAt - b.occurredAt || a.receivedAt - b.receivedAt);
      }
    }
    rows.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    return rows;
  }

  /**
   * Arrival view: groups lines by ingestion batch. A normal batch is a handful
   * of lines with adjacent occurrence times; the post-stall batch is one wide
   * batch spanning minutes, which is the visual proof that arrival order and
   * occurrence order disagree.
   */
  arrivalBatches({ from, to } = {}) {
    const batches = [];
    let cur = null;
    for (const e of this.arrival()) {
      // Filter on the batch's arrival instant, not on each line: a stall
      // batch's lines all carry occurrence times from before the stall, so
      // filtering by occurrence would hide the very batch the view is for.
      if (from != null && e.receivedAt < from) continue;
      if (to != null && e.receivedAt >= to) continue;
      if (!cur || e.arrivalBatch !== cur.batch) {
        cur = {
          type: 'batch',
          id: `batch:${e.id}`,
          batch: e.arrivalBatch,
          arrivedAt: e.receivedAt,
          lines: [],
          delayed: false,
        };
        batches.push(cur);
      }
      cur.lines.push(e);
      cur.delayed = cur.delayed || isLate(e);
    }
    return batches;
  }

  stats() {
    const events = [...this.events.values()];
    let late = 0;
    let heldByStall = 0;
    let maxDelay = 0;
    for (const e of events) {
      if (e.heldByStall) heldByStall += 1;
      if (isLate(e)) late += 1;
      if (Number.isFinite(e.receivedAt) && Number.isFinite(e.occurredAt)) {
        maxDelay = Math.max(maxDelay, e.receivedAt - e.occurredAt);
      }
    }
    return {
      events: events.length,
      late,
      heldByStall,
      maxDelayMs: maxDelay,
      rows: this.rows().length,
    };
  }

  /**
   * Is every operation's display attached to its own command row? This is the
   * alignment invariant the sample exists to demonstrate: a late batch must
   * not leave any operation without its apply line, and must not create
   * orphans inside the delivered part of the run.
   */
  alignment() {
    const rows = this.rows();
    const ops = rows.filter((r) => r.type === 'operation');
    const missingDisplay = ops.filter((o) => o.command && !o.display).length;
    const orphans = ops.filter((o) => o.orphan).length;
    // A display must never precede its command in arrival order.
    let invertedArrival = 0;
    const arrivals = this.arrival();
    const pos = new Map(arrivals.map((e, i) => [e.id, i]));
    const seen = new Map();
    for (const e of arrivals) {
      if (e.kind === 'command') seen.set(e.opId, e.id);
      if (e.kind === 'display' && e.opId && seen.has(e.opId)) {
        if (pos.get(e.id) < pos.get(seen.get(e.opId))) invertedArrival += 1;
      }
    }
    return { ops: ops.length, missingDisplay, orphans, invertedArrival };
  }
}

export function isLate(e) {
  return Number.isFinite(e.receivedAt) && Number.isFinite(e.occurredAt)
    ? e.receivedAt - e.occurredAt > LATE_THRESHOLD_MS
    : false;
}

/**
 * Store of runs. The current run is explicit; starting a new playback retires
 * the old one into `previous` so nothing from the old round can leak into the
 * new one. runId is `${round}:${sessionId}` so a reload of the same round is
 * still a distinct run.
 */
export class LogStore {
  constructor() {
    this.runs = new Map();
    this.currentRunId = null;
    this.previousRunId = null;
    this.runOrder = [];
  }

  startRun({ runId, round, label, baseEpoch, span }) {
    if (this.currentRunId && this.currentRunId !== runId) {
      this.previousRunId = this.currentRunId;
      const prev = this.runs.get(this.previousRunId);
      if (prev) prev.status = 'previous';
    }
    const run = new Run(runId, {
      round,
      label: label || `第 ${round} 轮`,
      baseEpoch,
      span,
      startedAtWall: nowMs(),
    });
    run.status = 'current';
    this.runs.set(runId, run);
    this.runOrder.push(runId);
    this.currentRunId = runId;
    return run;
  }

  get current() {
    return this.currentRunId ? this.runs.get(this.currentRunId) : null;
  }

  get previous() {
    return this.previousRunId ? this.runs.get(this.previousRunId) : null;
  }

  ingest(runId, batch) {
    const run = this.runs.get(runId);
    if (!run) throw new Error(`ingest for unknown run ${runId}`);
    return run.ingest(batch);
  }

  /** Full-session filter helper: epoch range from wall-clock ms offsets into a run. */
  rangeFor(runId, fromOffsetMs, toOffsetMs) {
    const run = this.runs.get(runId);
    if (!run) return {};
    const base = run.baseEpoch;
    return {
      from: Number.isFinite(fromOffsetMs) ? base + fromOffsetMs : undefined,
      to: Number.isFinite(toOffsetMs) ? base + toOffsetMs : undefined,
    };
  }
}

function nowMs() {
  if (typeof performance !== 'undefined' && performance.now) return performance.now();
  return Date.now();
}

export { mulberry32 } from '../logs/catalog.js';
