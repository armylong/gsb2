'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { importString, createImporter } = require('../src/importer');
const { parseNetWeight } = require('../src/numbers');

function lines(...parts) {
  return parts.join('\n') + '\n';
}

function recordsOf(events) {
  return events.records || events.filter((e) => e.type === 'record');
}

// ---------------------------------------------------------------------------
// Requirement 1: raw id, net weight, unit, note and byte position.
// ---------------------------------------------------------------------------

test('emits id, canonical netWeight, unit, note and absolute position', () => {
  const input = '\n\n单号=A-001\n净重=1.234,56\n单位=kg\n备注=普通\nEND\n';
  const { records, diagnostics } = importString(input);
  assert.equal(diagnostics.length, 0);
  assert.equal(records.length, 1);
  const r = records[0];
  assert.equal(r.id, 'A-001');
  assert.equal(r.netWeight, '1234.56');
  assert.equal(r.netWeightSource, '1.234,56');
  assert.equal(r.unit, 'kg');
  assert.equal(r.note, '普通');
  assert.equal(r.seq, 1);
  assert.equal(r.endReason, 'terminator');
  assert.deepEqual(r.position, {
    start: 2, end: Buffer.byteLength(input, 'utf8'), line: 3, endLine: 7,
  });
  assert.equal(Buffer.from(input, 'utf8').subarray(r.position.start, r.position.end)
    .toString('utf8').startsWith('单号=A-001'), true);
});

test('position.start is the byte offset of the first field line', () => {
  const prefix = '﻿\n\n\n';
  const input = prefix + '单号=X\n净重=1\n单位=g\nEND\n';
  const { records } = importString(input);
  assert.equal(records[0].position.start, Buffer.byteLength(prefix, 'utf8'));
});

// ---------------------------------------------------------------------------
// Requirement 2: split invariance.
// ---------------------------------------------------------------------------

const SPLIT_INPUT = lines(
  '', '',
  '单号=A-001',
  '净重=1234.56',
  '单位=kg',
  '备注="第一行',
  '第二行 "引号""',
  '第三行"',
  'END',
  '',
  '单号=A-002',
  '净重=1.234,56',
  '单位=kg',
  '备注=普通',
  'END',
  '',
  '单号=A-003',
  '净重=1,000.00',
  '单位=kg',
  '备注=""',
  'END',
);

function runChunks(chunks) {
  const importer = createImporter();
  const events = [];
  for (const c of chunks) events.push(...importer.push(c));
  events.push(...importer.end());
  return JSON.stringify(events);
}

test('identical output at every single split point', () => {
  const bytes = Buffer.from(SPLIT_INPUT, 'utf8');
  const reference = runChunks([bytes]);
  for (let p = 0; p <= bytes.length; p += 1) {
    const got = runChunks([bytes.subarray(0, p), bytes.subarray(p)]);
    assert.equal(got, reference, `split at byte ${p}`);
  }
});

test('identical output for random multi-splits and byte-at-a-time', () => {
  const bytes = Buffer.from(SPLIT_INPUT, 'utf8');
  const reference = runChunks([bytes]);

  const oneByOne = [];
  for (let p = 0; p < bytes.length; p += 1) oneByOne.push(bytes.subarray(p, p + 1));
  assert.equal(runChunks(oneByOne), reference);

  for (let k = 0; k < 500; k += 1) {
    const cuts = new Set();
    const n = 1 + Math.floor(Math.random() * 16);
    for (let j = 0; j < n; j += 1) cuts.add(Math.floor(Math.random() * (bytes.length + 1)));
    const points = [...cuts].sort((a, b) => a - b);
    const parts = [];
    let prev = 0;
    for (const c of points) { parts.push(bytes.subarray(prev, c)); prev = c; }
    parts.push(bytes.subarray(prev));
    assert.equal(runChunks(parts), reference, `cuts ${JSON.stringify(points)}`);
  }
});

test('string chunks and Buffer chunks agree', () => {
  const bytes = Buffer.from(SPLIT_INPUT, 'utf8');
  const reference = runChunks([bytes]);
  // Plain strings are re-encoded to UTF-8 by push(); splitting at characters
  // must still yield the same events.
  const chars = [...SPLIT_INPUT];
  assert.equal(runChunks(chars), reference);
});

// ---------------------------------------------------------------------------
// Requirement 3: leading blanks, raw newlines/quotes/CJK, half last slip.
// ---------------------------------------------------------------------------

test('a note with raw newlines cannot steal the following net weight', () => {
  const input = lines(
    '单号=S1',
    '备注="第一行',
    '净重看起来像=9.9',
    '第二行"',
    '净重=12.5',
    '单位=kg',
    'END',
    '单号=S2',
    '净重=7',
    '单位=kg',
    'END',
  );
  const { records, diagnostics } = importString(input);
  assert.equal(diagnostics.length, 0);
  assert.equal(records.length, 2);
  assert.equal(records[0].id, 'S1');
  assert.equal(records[0].netWeight, '12.5');
  assert.equal(records[0].note, '第一行\n净重看起来像=9.9\n第二行');
  assert.equal(records[1].id, 'S2');
  assert.equal(records[1].netWeight, '7');
});

test('doubled quotes and CJK survive, CRLF normalised inside a note', () => {
  const input = '单号=甲\r\n净重=2,5\r\n单位=kg\r\n备注="他说""好"""\r\nEND\r\n';
  const { records } = importString(input);
  assert.equal(records[0].id, '甲');
  assert.equal(records[0].note, '他说"好"');
  assert.equal(records[0].netWeight, '2.5');
});

test('leading blank lines and a BOM are ignored', () => {
  const input = '﻿\n\n\n单号=A\n净重=1\n单位=g\nEND\n';
  const { records, diagnostics } = importString(input);
  assert.equal(diagnostics.length, 0);
  assert.equal(records.length, 1);
  assert.equal(records[0].id, 'A');
});

test('a trailing half slip yields only a diagnostic; earlier slips stay valid', () => {
  const input = lines(
    '单号=A1', '净重=5', '单位=kg', 'END',
    '单号=A2', '净重=6', '单位=kg',
  );
  const { records, diagnostics } = importString(input);
  assert.equal(records.length, 1);
  assert.equal(records[0].id, 'A1');
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].code, 'incomplete-record');
  assert.equal(diagnostics[0].detail.reason, 'missing-end-marker');
  assert.equal(diagnostics[0].detail.endReason, 'eof');
  assert.deepEqual(diagnostics[0].position,
    { start: records[0].position.end, end: Buffer.byteLength(input, 'utf8'), line: 5 });
});

test('a half slip cut inside a quoted note reports unterminated-quote', () => {
  const input = '单号=A1\n净重=5\n单位=kg\nEND\n单号=A2\n备注="未闭合\n第二行';
  const { records, diagnostics } = importString(input);
  assert.equal(records.length, 1);
  assert.equal(records[0].id, 'A1');
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].detail.reason, 'unterminated-quote');
});

// ---------------------------------------------------------------------------
// Requirement 4: long notes / short records interleaved.
// ---------------------------------------------------------------------------

test('a long note followed by short records does not disturb published data', () => {
  const longNote = '很长的备注内容 ABC 123，'.repeat(2000); // ~20 KB
  const input = lines(
    '单号=L1',
    '净重=1',
    '单位=kg',
    '备注="' + longNote + '"',
    'END',
    '单号=S1', '净重=2', '单位=kg', 'END',
    '单号=S2', '净重=3', '单位=kg', 'END',
  );
  const { records } = importString(input);
  assert.equal(records.length, 3);
  assert.equal(records[0].note.length, longNote.length);
  assert.equal(records[0].netWeight, '1');
  assert.equal(records[1].netWeight, '2');
  assert.equal(records[2].netWeight, '3');
});

test('published records are not mutated by later input', () => {
  const importer = createImporter();
  const seen = [];
  const opts = { onRecord: (r) => seen.push(JSON.parse(JSON.stringify(r))) };
  const a = createImporter(opts);
  a.push('单号=P1\n净重=1\n单位=kg\nEND\n');
  const first = seen[0];
  a.push('单号=P2\n净重=2\n单位=kg\nEND\n');
  a.end();
  assert.equal(first.id, 'P1');
  assert.equal(first.netWeight, '1');
  assert.equal(seen.length, 2);
  void importer;
});

// ---------------------------------------------------------------------------
// Field-level errors: the whole slip is rejected, not mis-attributed.
// ---------------------------------------------------------------------------

test('an invalid net weight rejects the slip but later slips still publish', () => {
  const input = lines(
    '单号=BAD', '净重=12abc', '单位=kg', 'END',
    '单号=OK', '净重=8', '单位=kg', 'END',
  );
  const { records, diagnostics } = importString(input);
  assert.deepEqual(records.map((r) => r.id), ['OK']);
  assert.equal(diagnostics[0].code, 'invalid-net-weight');
  assert.equal(records[0].seq, 1, 'seq counts published records only');
});

test('a duplicate field rejects the slip', () => {
  const { records, diagnostics } = importString(
    lines('单号=D', '净重=1', '净重=2', '单位=kg', 'END'));
  assert.equal(records.length, 0);
  assert.equal(diagnostics[0].code, 'duplicate-field');
});

test('an unknown field is skipped without losing the slip', () => {
  const { records, diagnostics } = importString(
    lines('单号=U', '颜色=red', '净重=5', '单位=kg', 'END'));
  assert.equal(records.length, 1);
  assert.equal(records[0].id, 'U');
  assert.equal(diagnostics[0].code, 'unknown-field');
});

test('a slip ending without required fields is rejected', () => {
  const { records, diagnostics } = importString(lines('单号=M', '净重=1', 'END'));
  assert.equal(records.length, 0);
  assert.equal(diagnostics[0].check || diagnostics[0].code, 'incomplete-record');
  assert.deepEqual(diagnostics[0].detail.missing, ['unit']);
});

test('an end marker with no open slip is a diagnostic, not a record', () => {
  const { records, diagnostics } = importString('END\n');
  assert.equal(records.length, 0);
  assert.equal(diagnostics[0].code, 'unexpected-end');
});

// ---------------------------------------------------------------------------
// Number formats.
// ---------------------------------------------------------------------------

test('auto-detect two number formats', () => {
  const cases = [
    ['1234.56', '1234.56'],
    ['1,234.56', '1234.56'],
    ['1.234,56', '1234.56'],
    ['1234,56', '1234.56'],
    ['1,234', '1234'],
    ['-0.5', '-0.5'],
    ['0', '0'],
  ];
  for (const [src, want] of cases) {
    const { records } = importString(lines('单号=N', `净重=${src}`, '单位=kg', 'END'));
    assert.equal(records[0].netWeight, want, src);
    assert.equal(records[0].netWeightSource, src);
  }
});

test('explicit formats resolve ambiguous input', () => {
  let r = importString(lines('单号=N', '净重=1.234', '单位=kg', 'END'),
    { numberFormat: 'dot-decimal' });
  assert.equal(r.records[0].netWeight, '1.234');
  r = importString(lines('单号=N', '净重=1.234', '单位=kg', 'END'),
    { numberFormat: 'comma-decimal' });
  assert.equal(r.records[0].netWeight, '1234');
});

test('parseNetWeight rejects malformed numbers', () => {
  for (const bad of ['', 'abc', '1.2.3', '1 234', '12,34.5']) {
    const p = parseNetWeight(bad);
    assert.equal(p.ok, false, bad);
  }
});

// ---------------------------------------------------------------------------
// Byte-size caps keep memory bounded and are split-invariant.
// ---------------------------------------------------------------------------

test('an over-long note is dropped at a chunking-independent byte offset', () => {
  const opts = { maxLineBytes: 200, maxRecordBytes: 200 };
  const big = 'x'.repeat(400);
  const input = lines('单号=B1', '净重=1', '单位=kg', '备注="' + big + '"', 'END',
    '单号=B2', '净重=2', '单位=kg', 'END');
  const bytes = Buffer.from(input, 'utf8');
  const sortEvents = (list) => JSON.stringify(
    list.map((e) => Object.assign({}, e)).sort((a, b) => a.type.localeCompare(b.type) || a.seq - b.seq));
  const reference = sortEvents(importString(input, opts).records
    .concat(importString(input, opts).diagnostics));
  for (let p = 0; p <= bytes.length; p += 7) {
    const imp = createImporter(opts);
    const events = imp.push(bytes.subarray(0, p))
      .concat(imp.push(bytes.subarray(p)), imp.end());
    assert.equal(sortEvents(events), reference, `split ${p}`);
  }
  const r = importString(input, opts);
  assert.equal(r.records.length, 1);
  assert.equal(r.records[0].id, 'B2');
  assert.equal(r.diagnostics[0].code, 'record-too-large');
});

// ---------------------------------------------------------------------------
// API guards.
// ---------------------------------------------------------------------------

test('push after end throws; zero-length chunks are ignored', () => {
  const importer = createImporter();
  assert.deepEqual(importer.push(''), []);
  importer.end();
  assert.throws(() => importer.push('x'), /already ended/);
  assert.throws(() => importer.end(), /already ended/);
});

test('options are validated', () => {
  assert.throws(() => createImporter({ maxRecordBytes: 1 }), RangeError);
  assert.throws(() => createImporter({ numberFormat: 'nope' }), RangeError);
  assert.throws(() => createImporter({ endMarkers: [] }), TypeError);
  assert.throws(() => createImporter({ onRecord: 5 }), TypeError);
});

test('custom end markers are honoured', () => {
  const { records } = importString(
    lines('单号=C', '净重=1', '单位=kg', '###'),
    { endMarkers: ['###'] });
  assert.equal(records.length, 1);
  assert.equal(records[0].endMarker, '###');
});

test('recordsOf helper is stable', () => {
  assert.deepEqual(recordsOf({ records: [], diagnostics: [] }), []);
});

// ---------------------------------------------------------------------------
// Golden fixture.
// ---------------------------------------------------------------------------

test('committed fixture matches the committed event stream', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const fixture = fs.readFileSync(
    path.join(__dirname, '..', 'fixtures', 'messy-stream.wslip'));
  const golden = fs.readFileSync(
    path.join(__dirname, '..', 'acceptance', 'fixture-events.ndjson'),
    'utf8').trimEnd().split('\n').map((line) => JSON.parse(line));
  const importer = createImporter();
  const events = importer.push(fixture).concat(importer.end());
  assert.deepEqual(events, golden);
});
