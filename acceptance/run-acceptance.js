'use strict';

/**
 * Acceptance run for the weigh-slip importer.
 *
 *   node acceptance/run-acceptance.js [--full]
 *
 * --full also runs the 512 MB memory case (takes ~25 s).  The default uses a
 * 64 MB case so the run is quick; the committed RESULTS.md records both.
 *
 * Prints a Markdown report to stdout.  Exit code 1 on any failure.
 */

const fs = require('fs');
const path = require('path');
const { createImporter } = require('../src/importer');
const { generateChunks } = require('../bench/generate-large');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'messy-stream.wslip');
const LIMIT = 24 * 1024 * 1024;

const results = [];

function check(name, ok, detail) {
  results.push({ name, ok, detail });
  if (!ok) failed = true;
}
let failed = false;

function replay(chunks, options) {
  const importer = createImporter(options);
  const events = [];
  for (const c of chunks) events.push(...importer.push(c));
  events.push(...importer.end());
  return events;
}

function kernelEscape(text) {
  return text.replace(/\|/g, '\\|').replace(/\n/g, '<br>');
}

// ---------------------------------------------------------------------------
// 1. Fixture: split invariance at every byte offset.
// ---------------------------------------------------------------------------

function acceptanceFixture() {
  const bytes = fs.readFileSync(FIXTURE);
  const reference = JSON.stringify(replay([bytes]));
  let mismatches = 0;
  for (let p = 0; p <= bytes.length; p += 1) {
    if (JSON.stringify(replay([bytes.subarray(0, p), bytes.subarray(p)])) !== reference) {
      mismatches += 1;
    }
  }
  const referenceEvents = JSON.parse(reference);
  const records = referenceEvents.filter((e) => e.type === 'record');
  const diagnostics = referenceEvents.filter((e) => e.type === 'diagnostic');

  check('fixture: every byte split reproduces the reference', mismatches === 0,
    `${bytes.length + 1} split points, ${mismatches} mismatches`);
  check('fixture: 7 records delivered, 3 diagnostics, 1 half slip at EOF',
    records.length === 7 && diagnostics.length === 3 &&
      diagnostics.some((d) => d.code === 'incomplete-record' && d.detail.endReason === 'eof'),
    `${records.length} records / ${diagnostics.length} diagnostics`);

  // A note containing a raw "净重=" line must not steal the next slip's value.
  const r4 = records.find((r) => r.id === 'SY-0004');
  check('fixture: raw newline + fake field line stays inside SY-0004 note',
    r4 && r4.netWeight === '2.5' && r4.note.includes('净重=9.99'),
    r4 ? `netWeight=${r4.netWeight}` : 'record SY-0004 missing');

  // An END inside a quoted note is data, not a terminator.
  const r5 = records.find((r) => r.id === 'SY-0005');
  check('fixture: END inside quoted note does not terminate the slip',
    r5 && r5.note.includes('END\n仍在引号内'),
    r5 ? `note bytes=${r5.note.length}` : 'record SY-0005 missing');

  // Positions are absolute byte offsets.
  const decoded = bytes.subarray(records[0].position.start, records[0].position.end)
    .toString('utf8');
  check('fixture: record position is a byte offset that slices back to the record',
    decoded.startsWith('单号=SY-0001') && decoded.trimEnd().endsWith('END'),
    `${records[0].position.start}..${records[0].position.end}`);

  return { records, diagnostics, reference };
}

// ---------------------------------------------------------------------------
// 2. Generated stream: split invariance on random cuts.
// ---------------------------------------------------------------------------

function acceptanceGenerated() {
  const opts = { bytes: 2 * 1024 * 1024, noteBytes: 4096, hugeNoteBytes: 512 * 1024,
    hugeEvery: 16, chunkBytes: 4096, seed: 7 };
  const chunks = [...generateChunks(opts)];
  const bytes = Buffer.concat(chunks);
  const reference = JSON.stringify(replay([bytes]));

  // One byte at a time (2 MB -> 2M pushes; acceptable).
  let ok = true;
  const importer = createImporter();
  const events = [];
  for (let p = 0; p < bytes.length; p += 1) {
    events.push(...importer.push(bytes.subarray(p, p + 1)));
  }
  events.push(...importer.end());
  ok = JSON.stringify(events) === reference;

  let randomOk = true;
  for (let k = 0; k < 200; k += 1) {
    let s = (k * 2654435761) >>> 0;
    const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    const cuts = new Set();
    const n = 1 + Math.floor(rnd() * 20);
    for (let j = 0; j < n; j += 1) cuts.add(Math.floor(rnd() * bytes.length));
    const pts = [...cuts].sort((a, b) => a - b);
    const parts = [];
    let prev = 0;
    for (const c of pts) { parts.push(bytes.subarray(prev, c)); prev = c; }
    parts.push(bytes.subarray(prev));
    if (JSON.stringify(replay(parts)) !== reference) { randomOk = false; break; }
  }

  check('generated 2 MB: byte-at-a-time equals single push', ok,
    `${bytes.length} one-byte pushes`);
  check('generated 2 MB: 200 random multi-splits equal single push', randomOk,
    'deterministic PRNG cuts');

  // The last slip is cut mid-record by the byte budget.
  const parsed = JSON.parse(reference);
  const eofDiag = parsed.find((e) => e.type === 'diagnostic' && e.code === 'incomplete-record');
  check('generated stream: exactly one half-slip diagnostic at EOF',
    parsed.filter((e) => e.code === 'incomplete-record').length === 1 && eofDiag &&
      eofDiag.detail.endReason === 'eof',
    eofDiag ? `at byte ${eofDiag.position.start}` : 'none');

  return parsed;
}

// ---------------------------------------------------------------------------
// 3. Memory.
// ---------------------------------------------------------------------------

function acceptanceMemory(totalBytes, label) {
  if (typeof global.gc !== 'function') {
    return { skipped: true, label, note: 're-run with node --expose-gc' };
  }
  const importer = createImporter({ maxRecordBytes: 8 * 1024 * 1024, maxLineBytes: 64 * 1024 });
  let records = 0;
  let diagnostics = 0;
  let checksum = 0;
  const baseline = (() => { global.gc(); return process.memoryUsage(); })();
  let peak = baseline.heapUsed;

  const started = Date.now();
  let fed = 0;
  let sinceSample = 0;
  for (const chunk of generateChunks({ bytes: totalBytes, noteBytes: 8192,
    hugeNoteBytes: 2 * 1024 * 1024, hugeEvery: 64, chunkBytes: 64 * 1024 })) {
    for (const e of importer.push(chunk)) {
      if (e.type === 'record') {
        records += 1;
        checksum = (checksum + e.netWeight.length * 31 + e.id.charCodeAt(0)) % 1_000_000_007;
      } else diagnostics += 1;
    }
    fed += chunk.length;
    sinceSample += chunk.length;
    if (sinceSample >= 32 * 1024 * 1024) {
      sinceSample = 0;
      global.gc();
      peak = Math.max(peak, process.memoryUsage().heapUsed);
    }
  }
  for (const e of importer.end()) {
    if (e.type === 'record') records += 1; else diagnostics += 1;
  }
  global.gc();
  peak = Math.max(peak, process.memoryUsage().heapUsed);
  const delta = peak - baseline.heapUsed;
  const ms = Date.now() - started;

  check(`${label}: live heap delta within 24 MB`, delta <= LIMIT,
    `+${(delta / 1048576).toFixed(2)} MB over ${(fed / 1048576).toFixed(0)} MB input, ` +
    `${records} records, ${(fed / 1048576 / (ms / 1000)).toFixed(1)} MB/s`);
  check(`${label}: at most one half-slip diagnostic`, diagnostics <= 1,
    `${diagnostics} diagnostics`);

  return {
    label, inputBytes: fed, records, diagnostics,
    deltaHeapBytes: delta, elapsedMs: ms,
    mbPerSec: fed / 1048576 / (ms / 1000),
  };
}

// ---------------------------------------------------------------------------

async function main() {
  const full = process.argv.includes('--full');
  const fixture = acceptanceFixture();
  const generated = acceptanceGenerated();
  const memSmall = acceptanceMemory(64 * 1024 * 1024, 'memory 64 MB');
  const memFull = full ? acceptanceMemory(512 * 1024 * 1024, 'memory 512 MB') : null;

  const lines = [];
  lines.push('# Weigh-slip importer — acceptance results');
  lines.push('');
  lines.push(`Generated ${new Date().toISOString().slice(0, 10)} ` +
    `on Node ${process.version}.`);
  lines.push('');
  lines.push('Run: `node --expose-gc acceptance/run-acceptance.js' + (full ? ' --full' : '') + '`');
  lines.push('');
  lines.push('| check | result | detail |');
  lines.push('| --- | --- | --- |');
  for (const r of results) {
    lines.push(`| ${kernelEscape(r.name)} | ${r.ok ? 'PASS' : 'FAIL'} | ${kernelEscape(r.detail || '')} |`);
  }
  lines.push('');
  lines.push('## Representative fixture output');
  lines.push('');
  lines.push('`fixtures/messy-stream.wslip` -> records and diagnostics (abridged notes):');
  lines.push('');
  lines.push('| seq | id | netWeight | unit | note | endReason | position |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const e of fixture.records) {
    const note = e.note.length > 60 ? e.note.slice(0, 57).replace(/\n/g, '⏎') + '…' : e.note.replace(/\n/g, '⏎');
    lines.push(`| ${e.seq} | ${kernelEscape(e.id)} | ${e.netWeight} | ${e.unit} | ` +
      `${kernelEscape(note)} | ${e.endReason} | ${e.position.start}..${e.position.end} |`);
  }
  lines.push('');
  lines.push('| diag seq | code | position | reason |');
  lines.push('| --- | --- | --- | --- |');
  for (const d of fixture.diagnostics) {
    lines.push(`| ${d.seq} | ${d.code} | ${d.position.start}..${d.position.end} | ` +
      `${d.detail && d.detail.reason ? d.detail.reason : ''} |`);
  }
  lines.push('');
  lines.push('## Memory');
  lines.push('');
  lines.push('Live heap delta after forced GC, caller discarding all records. Limit 24 MB.');
  lines.push('');
  lines.push('| case | input | records | live heap delta | throughput |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const m of [memSmall, memFull]) {
    if (!m) continue;
    if (m.skipped) {
      lines.push(`| ${m.label} | — | — | skipped (${m.note}) | — |`);
      continue;
    }
    lines.push(`| ${m.label} | ${(m.inputBytes / 1048576).toFixed(0)} MB | ${m.records} | ` +
      `+${(m.deltaHeapBytes / 1048576).toFixed(2)} MB | ${m.mbPerSec.toFixed(1)} MB/s |`);
  }
  lines.push('');
  lines.push(`Overall: **${failed ? 'FAIL' : 'PASS'}**`);
  lines.push('');

  const report = lines.join('\n');
  process.stdout.write(report);
  if (failed) process.exit(1);
}

main();
