// Instrumented measurement recorder. Wraps every layout-sensitive read/write so the
// UI can say which read (or which write) forced a reflow while a gesture is running.

export function createLayoutLog({ onChange } = {}) {
  const notify = onChange || function () {};
  let active = false;
  let seq = 0;
  let reads = 0;
  let writes = 0;
  let layouts = 0;         // reads that followed unflushed writes
  let skipped = 0;         // writes avoided because the value was already current
  let entries = [];
  let frame = 0;
  let dirtyWrites = 0;     // writes since the last flush A

  function stats() {
    return { active, reads, writes, layouts, skipped, frame, entries: entries.length };
  }

  function emit() { if (active) notify(stats()); }

  function push(entry) {
    entries.push(entry);
    if (entries.length > 3000) entries.splice(0, entries.length - 3000);
  }

  function record(role, op, target, extra) {
    const entry = Object.assign({
      seq: seq++, role, op, target, frame, t: performance.now(),
    }, extra);
    push(entry);
    if (role === 'read') reads++;
    else writes++;
    return entry;
  }

  const api = {
    begin() {
      active = true;
      seq = 0; reads = 0; writes = 0; layouts = 0; skipped = 0;
      entries = []; frame = 0; dirtyWrites = 0;
      notify(stats());
    },
    end() {
      active = false;
      const s = stats();
      notify(s);
      return s;
    },
    frame(n) { frame = n; },
    stats,
    entries: () => entries.slice(),
    /**
     * A layout-sensitive read. If writes happened since the last read, this read
     * pays for a synchronous layout; we book it as `forced` and flag the pair.
     */
    read(op, target, valueFn) {
      const value = valueFn();
      const forced = dirtyWrites > 0;
      if (forced) layouts++;
      if (forced) dirtyWrites = 0;
      record('read', op, target, { forced, value, afterWrites: forced });
      emit();
      return value;
    },
    /** A write that changed painted state (and therefore dirtied layout). */
    write(op, target, apply, value, { paints = true } = {}) {
      if (paints) dirtyWrites++;
      record('write', op, target, { skipped: false, value });
      apply();
      emit();
    },
    /** A write skipped because the value already matched; no invalidation. */
    skip(op, target, value) {
      skipped++;
      record('write', op, target, { skipped: true, value });
      emit();
    },
    /** Composite cost of a repeated no-op loop, logged as one row. */
    bulk(op, target, count, { reads: r = 0, writes: w = 0 } = {}) {
      reads += r; writes += w; layouts += r; dirtyWrites = 0;
      push({
        seq: seq++, role: 'read', op, target, frame,
        t: performance.now(), forced: true, value: `×${count}`, bulk: count,
      });
      emit();
    },
  };
  return api;
}
