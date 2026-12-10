import { buildRound } from '../logs/catalog.js';
import { LogStore } from '../logs/store.js';

/** Local midnight of the given epoch/date; keeps HH:MM filters exact. */
export function localMidnight(value = Date.now()) {
  const d = new Date(value);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export class Playback {
  constructor({ store = new LogStore(), onTick = () => {}, onDeliver = () => {}, onFlush = () => {}, roundWallMs = 28_000 } = {}) {
    this.store = store;
    this.onTick = onTick;
    this.onDeliver = onDeliver;
    this.onFlush = onFlush;
    this.roundWallMs = roundWallMs;
    this.session = 0;
    this.tickMs = 25;
    this.round = null;
    this.runId = null;
    this.baseEpoch = 0;
    this.active = false;
    this.playing = false;
    this.startWall = 0;
    this.pausedAccum = 0;
    this.pausedAt = 0;
    this.deliveredIds = new Set();
    this.timer = 0;
    this.hold = null;
    this.holdQueue = [];
    this.notes = [];
  }

  start({ round = 1, roundWallMs = this.roundWallMs, baseEpoch, autoplay = true } = {}) {
    this.stopTimers();
    if (this.active) this.finalize();
    this.session += 1;
    // The records and the playhead must share one base epoch, otherwise the
    // time filter (a local HH:MM offset) would address a different day than
    // the one the viewer shows.
    this.baseEpoch = Number.isFinite(baseEpoch) ? baseEpoch : localMidnight(Date.now());
    const data = buildRound({ round, baseEpoch: this.baseEpoch });
    this.round = data;
    this.roundWallMs = roundWallMs;
    this.runId = `round${round}-s${this.session}`;
    this.store.startRun({
      runId: this.runId,
      round,
      label: `第 ${round} 轮 · 回放 #${this.session}`,
      baseEpoch: this.baseEpoch,
      span: data.span,
    });
    this.deliveredIds = new Set();
    this.holdQueue = [];
    this.hold = null;
    this.notes = [];
    this.startWall = performance.now();
    this.pausedAccum = 0;
    this.pausedAt = 0;
    this.active = true;
    this.playing = autoplay;
    this.tick();
    if (autoplay) this.timer = setInterval(() => this.tick(), this.tickMs);
    return { runId: this.runId, session: this.session, data };
  }

  get elapsedMs() {
    if (!this.playing && this.pausedAt) return this.pausedAt - this.startWall - this.pausedAccum;
    return performance.now() - this.startWall - this.pausedAccum;
  }

  get progress() {
    return this.round ? Math.min(1, Math.max(0, this.elapsedMs / this.roundWallMs)) : 0;
  }

  get epochNow() {
    return this.round ? this.baseEpoch + Math.floor(this.progress * this.round.span) : this.baseEpoch;
  }

  get finished() {
    return this.round ? this.progress >= 1 : false;
  }

  pause() {
    if (!this.playing) return this.status();
    this.playing = false;
    this.pausedAt = performance.now();
    this.stopTimers();
    if (this.hold) this.endHold();
    this.onTick(this.status());
    return this.status();
  }

  resume() {
    if (this.playing || !this.round || this.finished) return this.status();
    if (this.pausedAt) {
      this.pausedAccum += performance.now() - this.pausedAt;
      this.pausedAt = 0;
    }
    this.playing = true;
    this.tick();
    this.timer = setInterval(() => this.tick(), this.tickMs);
    return this.status();
  }

  toggle() {
    return this.playing ? this.pause() : this.resume();
  }

  stopTimers() {
    if (this.timer) clearInterval(this.timer);
    this.timer = 0;
  }

  /**
   * Deliver everything left and end the round, without waiting for wall time.
   * Used by the "跳到本轮结束" control and by the verification harness; the
   * ordering rules are identical to normal playback, only the clock jumps.
   */
  skipToEnd() {
    if (!this.round || !this.active) return this.status();
    this.stopTimers();
    this.playing = false;
    // Place the pause marker so elapsedMs == roundWallMs exactly.
    this.pausedAt = this.startWall + this.roundWallMs + this.pausedAccum;
    const due = this.collectDue();
    // Ingest by normal arrival instant, not as one giant batch: the arrival
    // view should still show the small groups the exporter really produced
    // while the clock was running, just without waiting for wall time.
    const groups = new Map();
    for (const e of due) {
      const key = e.receivedAt;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    }
    for (const group of groups.values()) {
      this.store.ingest(this.runId, group);
      this.onDeliver({ runId: this.runId, batch: group, flushed: false });
    }
    if (this.hold) this.endHold();
    this.finalize();
    return this.status();
  }

  beginHold(kind) {
    if (!this.active || this.hold) return null;
    this.hold = { kind, sinceWall: performance.now(), sinceEpoch: this.epochNow };
    return this.hold;
  }

  /**
   * One batch, one arrival stamp: everything held during the stall gets
   * `receivedAt = endEpoch`, in occurrence order. Rows are still derived from
   * occurredAt, so the batch lands under the operations it belongs to.
   */
  endHold() {
    if (!this.hold) return { kind: null, flushed: 0 };
    const hold = this.hold;
    // Pick up everything that became due while the main thread was blocked:
    // tick() could not run, so those lines are still undelivered. They go into
    // the same held batch, or they would be delivered later at their nominal
    // arrival time and never look late.
    this.collectDue(true);
    this.hold = null;
    const endWall = performance.now();
    const endEpoch = this.epochNow;
    const flushed = this.flushHeld(endEpoch, hold.kind);
    const note = {
      kind: hold.kind,
      startWall: hold.sinceWall,
      endWall,
      wallMs: endWall - hold.sinceWall,
      startEpoch: hold.sinceEpoch,
      endEpoch,
      flushed,
    };
    this.notes.push(note);
    this.addFlushLine(note);
    this.onFlush(note);
    this.onTick(this.status());
    return note;
  }

  flushHeld(arrivalEpoch, holdKind) {
    if (!this.holdQueue.length) return 0;
    const batch = this.holdQueue.splice(0);
    batch.forEach((event, i) => {
      event.receivedAt = arrivalEpoch + i;
      event.heldByStall = holdKind;
    });
    this.store.ingest(this.runId, batch);
    this.onDeliver({ runId: this.runId, batch, flushed: true });
    return batch.length;
  }

  addFlushLine(note) {
    const event = {
      id: `${this.runId}-flush-${this.notes.length}`,
      round: this.round.round,
      kind: 'stall',
      source: 'exporter',
      step: 'exporter.flush',
      occurredAt: note.endEpoch,
      latencyMs: 0,
      receivedAt: note.endEpoch,
      label: '日志批量补发',
      value: note.kind === 'download' ? '慢下载之后' : '慢执行之后',
      stallKind: note.kind,
      batchSize: note.flushed,
      runId: this.runId,
    };
    this.deliveredIds.add(event.id);
    this.store.ingest(this.runId, [event]);
    this.onDeliver({ runId: this.runId, batch: [event], marker: true });
  }

  /** Move all due lines either into the hold queue or into a normal delivery batch. */
  collectDue(forceIntoHold = false) {
    if (!this.round) return [];
    const epochNow = this.epochNow;
    const due = [];
    for (const event of this.round.events) {
      if (this.deliveredIds.has(event.id)) continue;
      const arr = event.occurredAt + (event.latencyMs || 0);
      if (arr > epochNow) continue;
      this.deliveredIds.add(event.id);
      // Normal arrival stamp: occurrence + its normal latency. The wall time at
      // which we deliver is always <= epochNow for a non-held line, so this can
      // never look "late" through no fault of the logs.
      event.receivedAt = event.occurredAt + (event.latencyMs || 0);
      event.deliveredWall = performance.now();
      if (this.hold || forceIntoHold) this.holdQueue.push(event);
      else due.push(event);
    }
    return due;
  }

  tick() {
    if (!this.playing || !this.round) return;
    const due = this.collectDue();
    if (due.length) {
      this.store.ingest(this.runId, due);
      this.onDeliver({ runId: this.runId, batch: due, flushed: false });
    }
    this.onTick(this.status());
    if (this.progress >= 1) {
      this.playing = false;
      this.stopTimers();
      if (this.hold) this.endHold();
      this.finalize();
    }
  }

  finalize() {
    if (!this.active) return;
    this.active = false;
    this.playing = false;
    this.stopTimers();
    this.onTick(this.status());
  }

  status() {
    const run = this.store.current;
    const prev = this.store.previous;
    return {
      runId: this.runId,
      round: this.round ? this.round.round : null,
      session: this.session,
      playing: this.playing,
      active: this.active,
      elapsedMs: Math.max(0, this.elapsedMs),
      roundWallMs: this.roundWallMs,
      epochNow: this.epochNow,
      baseEpoch: this.baseEpoch,
      span: this.round ? this.round.span : 0,
      progress: this.progress,
      finished: this.finished,
      totalLines: this.round ? this.round.events.length : 0,
      deliveredLines: this.deliveredIds.size,
      heldLines: this.holdQueue.length,
      holding: this.hold,
      notes: [...this.notes],
      current: run
        ? { runId: run.runId, label: run.label, status: run.status, round: run.round, stats: run.stats() }
        : null,
      previous: prev
        ? { runId: prev.runId, label: prev.label, status: prev.status, round: prev.round, stats: prev.stats() }
        : null,
    };
  }
}
