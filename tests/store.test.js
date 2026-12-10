// Ordering contract tests. These run without a browser: the whole question of
// "where does a late line belong" is pure data, and it is cheaper to pin it
// here than to hunt it through the UI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRound, expectedAt } from '../src/logs/catalog.js';
import { Run, LogStore, isLate } from '../src/logs/store.js';

const BASE = 1_700_000_000_000;
const MIN = 60_000;

function runWithLateCommand() {
  // One operation, but the command arrives AFTER its display and tasks. The
  // viewer must still open the operation row at the command's occurrence time.
  const command = { id: 'c1', kind: 'command', opId: 'op1', occurredAt: BASE + 100, latencyMs: 0, receivedAt: BASE + 9000, label: '展开', value: 'open', shadeState: 'open' };
  const display = { id: 'd1', kind: 'display', opId: 'op1', occurredAt: BASE + 600, latencyMs: 0, receivedAt: BASE + 700, label: '实际显示', value: '已展开', shadeState: 'open' };
  const task = { id: 't1', kind: 'task', opId: 'op1', occurredAt: BASE + 1400, latencyMs: 0, receivedAt: BASE + 1500, label: '同步', value: 'ok' };
  const run = new Run('late', { baseEpoch: BASE });
  run.ingest([display, task]);
  assert.equal(run.rows().length, 1, 'display/task without command still form one row');
  run.ingest([command]);
  const rows = run.rows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].type, 'operation');
  assert.equal(rows[0].command.id, 'c1');
  assert.equal(rows[0].display.id, 'd1');
  assert.equal(rows[0].tasks.length, 1);
  assert.ok(rows[0].at < rows[0].endAt, 'row starts at the command, ends at the last task');
  return { run, rows };
}

test('a late command opens the row at its occurrence time', () => {
  const { rows } = runWithLateCommand();
  assert.equal(rows[0].at, BASE + 100);
  assert.equal(rows[0].delayed, true);
  assert.deepEqual(rows[0].lines.map((l) => l.kind), ['command', 'display', 'task']);
});

test('arrival order differs from occurrence order for a late line', () => {
  const { run } = runWithLateCommand();
  const canonical = run.ordered().map((e) => e.id);
  const arrival = run.arrival().map((e) => e.id);
  assert.deepEqual(canonical, ['c1', 'd1', 't1']);
  assert.deepEqual(arrival, ['d1', 't1', 'c1']);
});

test('alignment reports zero missing displays / orphans for a normal run', () => {
  const round = buildRound({ round: 3, baseEpoch: BASE });
  const run = new Run('r3', { baseEpoch: BASE });
  run.ingest(round.events);
  const a = run.alignment();
  assert.equal(a.missingDisplay, 0);
  assert.equal(a.orphans, 0);
  assert.equal(a.invertedArrival, 0);
});

test('a held batch keeps every operation aligned', () => {
  const round = buildRound({ round: 3, baseEpoch: BASE });
  const run = new Run('held', { baseEpoch: BASE });
  const from = BASE + 8 * 60 * MIN;
  const to = BASE + 9 * 60 * MIN;
  const held = [];
  for (const e of round.events) {
    if (e.occurredAt >= from && e.occurredAt < to) held.push(e);
    else run.ingest([e]);
  }
  const stamp = BASE + 9 * 60 * MIN + 30 * MIN;
  held.forEach((e, i) => {
    e.receivedAt = stamp + i;
    e.heldByStall = 'download';
  });
  run.ingest(held);
  const a = run.alignment();
  assert.equal(a.missingDisplay, 0);
  assert.equal(a.orphans, 0);
  // The held batch is one arrival batch spanning the whole window.
  const wide = run.arrivalBatches().find((b) => b.lines.some((l) => l.heldByStall));
  assert.ok(wide);
  const spread = Math.max(...wide.lines.map((l) => l.receivedAt)) - Math.min(...wide.lines.map((l) => l.receivedAt));
  assert.ok(spread <= held.length, `received spread ${spread} must stay sub-second`);
});

test('a window filter keeps only rows whose start is inside it', () => {
  const round = buildRound({ round: 5, baseEpoch: BASE });
  const run = new Run('w', { baseEpoch: BASE });
  run.ingest(round.events);
  const from = BASE + 12 * 60 * MIN;
  const to = BASE + 13 * 60 * MIN;
  const rows = run.rows({ from, to });
  assert.ok(rows.length > 0);
  for (const r of rows) assert.ok(r.at >= from && r.at < to, `${r.at} outside window`);
  assert.ok(rows.length < run.rows().length);
});

test('same round number reproduces the same records', () => {
  const a = buildRound({ round: 7, baseEpoch: BASE });
  const b = buildRound({ round: 7, baseEpoch: BASE });
  assert.deepEqual(a.events, b.events);
  const c = buildRound({ round: 8, baseEpoch: BASE });
  assert.notDeepEqual(a.events.map((e) => e.occurredAt), c.events.map((e) => e.occurredAt));
});

test('expectedAt is occurrence + latency', () => {
  const round = buildRound({ round: 7, baseEpoch: BASE });
  for (const e of round.events.slice(0, 20)) {
    assert.equal(expectedAt(e), e.occurredAt + e.latencyMs);
    assert.equal(isLate(e), false, 'freshly built lines carry their own arrival');
  }
});

test('LogStore retires the current run into previous', () => {
  const store = new LogStore();
  store.startRun({ runId: 'a', round: 1, baseEpoch: BASE, span: 24 * 60 * MIN });
  store.ingest('a', buildRound({ round: 1, baseEpoch: BASE }).events);
  store.startRun({ runId: 'b', round: 2, baseEpoch: BASE, span: 24 * 60 * MIN });
  assert.equal(store.current.runId, 'b');
  assert.equal(store.previous.runId, 'a');
  assert.equal(store.previous.status, 'previous');
  const prevIds = new Set(store.previous.ordered().map((e) => e.id));
  for (const e of store.current.ordered()) assert.ok(!prevIds.has(e.id), `${e.id} leaked`);
});
