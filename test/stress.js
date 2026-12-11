// test/stress.js
//
// Throughput + bounded-memory check.
//
// Requirement: over a one-hour continuous stream containing a very long note
// among many short cues, extra memory must stay under 16 MiB and processing
// must keep up with at least 5x the input's real-time rate.
//
// A concrete "1 MB/s rehearsal terminal" would produce 3.6 GB in an hour; we
// use a representative 40 MB stream with the same shape (overwhelmingly short
// control lines plus a giant multi-byte note) and assert speed/margin against
// the 5 MB/s (5x) threshold. The parser itself only ever holds one record, so
// the result is independent of total stream length.

import { RehearsalParser } from '../lib/parser.js';

const SOH = 0x01;
const STX = 0x02;
const ETX = 0x03;
const LF = 0x0a;
const ESC = 0x1b;

const TARGET_BYTES = 40 * 1024 * 1024;
const FIVE_X_RATE = 5 * 1024 * 1024; // 5 MB/s
const MEM_LIMIT = 16 * 1024 * 1024; // 16 MiB extra heap
const GIANT = 1500 * 1024; // 1.5 MiB note, under the 8 MiB record cap

function buildStream() {
  const parts = [];
  let size = 0;
  let n = 0;
  const color = Buffer.from([ESC, 0x5b, 0x33, 0x31, 0x6d]); // ESC[31m
  const reset = Buffer.from([ESC, 0x5b, 0x30, 0x6d]); // ESC[0m

  while (size < TARGET_BYTES) {
    n += 1;
    let line;
    if (n === 1000 || n === 50000) {
      // Giant note stuffed with multi-byte characters and an embedded cue
      // reference that must never fire.
      const cjk = '舞台排练备注🎉'; // 8 chars, 24 bytes
      const repeats = Math.ceil(GIANT / Buffer.byteLength(cjk));
      line = Buffer.from('超长备注 ' + cjk.repeat(repeats) + ' \x01CUE 999999 引用');
    } else {
      const mod = n % 10;
      if (mod === 0) line = Buffer.from([STX, ...Buffer.from(`CANCEL ${n}`)]);
      else if (mod === 1) line = Buffer.from([ETX, ...Buffer.from(`SCENE 第${n}场`)]);
      else if (mod === 2) line = Buffer.concat([color, Buffer.from([SOH]), Buffer.from(`CUE ${n}`), reset]);
      else line = Buffer.from(`第 ${n} 条普通备注：保持原文引用 CUE ${n - 1} 不触发`);
    }
    parts.push(line, Buffer.from([LF]));
    size += line.length + 1;
  }
  return Buffer.concat(parts);
}

function feedCounting(stream, chunkSize) {
  const parser = new RehearsalParser();
  const counts = { cue: 0, cancel: 0, scene: 0, note: 0, ansi: 0, invalid: 0, incomplete: 0 };
  const start = process.hrtime.bigint();
  for (let i = 0; i < stream.length; i += chunkSize) {
    const events = parser.push(stream.subarray(i, i + chunkSize));
    for (const e of events) counts[e.type] = (counts[e.type] ?? 0) + 1;
  }
  for (const e of parser.flush()) counts[e.type] = (counts[e.type] ?? 0) + 1;
  const elapsedNs = Number(process.hrtime.bigint() - start);
  return { counts, elapsedNs, rate: stream.length / (elapsedNs / 1e9) };
}

function gc() {
  if (global.gc) global.gc();
}

function mb(bytes) {
  return (bytes / 1024 / 1024).toFixed(2) + ' MiB';
}

let failures = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
  if (!ok) failures += 1;
}

console.log('building representative one-hour-shaped stream ...');
const stream = buildStream();
console.log(`stream size: ${mb(stream.length)}\n`);

// ---- correctness sanity on the stress stream --------------------------------
const sanity = new RehearsalParser();
let sawGiantNote = false;
let embeddedCueFired = false;
for (const ev of sanity.push(stream)) {
  if (ev.type === 'note' && ev.text.length > 100000) sawGiantNote = true;
  if (ev.type === 'cue' && ev.cue === '999999') embeddedCueFired = true;
}
check('giant note parsed as a note', sawGiantNote, '1.5 MiB note preserved');
check('embedded cue reference never fires', !embeddedCueFired, 'no CUE 999999 event');

// ---- realistic 1 MB-ish chunks ----------------------------------------------
gc();
const heapBefore = process.memoryUsage().heapUsed;
const r1 = feedCounting(stream, 1 << 20);
gc();
const heapAfter = process.memoryUsage().heapUsed;
const heapDelta = heapAfter - heapBefore;
console.log(`\n1 MiB chunks: ${(r1.rate / 1024 / 1024).toFixed(1)} MiB/s, counts=${JSON.stringify(r1.counts)}`);
check(
  'throughput >= 5x realtime (5 MiB/s) with 1 MiB chunks',
  r1.rate >= FIVE_X_RATE,
  `${(r1.rate / 1024 / 1024).toFixed(1)} MiB/s`,
);
check('extra heap under 16 MiB (1 MiB chunks)', heapDelta < MEM_LIMIT, `delta ${mb(heapDelta)}`);

// ---- adversarial 64-byte chunks (worst case for buffer bookkeeping) ---------
gc();
const hb2 = process.memoryUsage().heapUsed;
const r2 = feedCounting(stream, 64);
gc();
const ha2 = process.memoryUsage().heapUsed;
const delta2 = ha2 - hb2;
console.log(`\n64 B chunks:  ${(r2.rate / 1024 / 1024).toFixed(1)} MiB/s`);
check(
  'throughput >= 5x realtime (5 MiB/s) with 64 B chunks',
  r2.rate >= FIVE_X_RATE,
  `${(r2.rate / 1024 / 1024).toFixed(1)} MiB/s`,
);
check('extra heap under 16 MiB (64 B chunks)', delta2 < MEM_LIMIT, `delta ${mb(delta2)}`);

// ---- byte-at-a-time over the giant note (no quadratic blowup) ---------------
const giant = stream.subarray(stream.indexOf(Buffer.from('超长备注')), stream.indexOf(Buffer.from('超长备注')) + GIANT + 64);
gc();
const t0 = process.hrtime.bigint();
const gp = new RehearsalParser({ maxRecordBytes: 8 * 1024 * 1024 });
for (let i = 0; i < giant.length; i++) gp.push(giant.subarray(i, i + 1));
const giantMs = Number(process.hrtime.bigint() - t0) / 1e6;
check('byte-at-a-time giant note is linear-time (<250 ms)', giantMs < 250, `${giantMs.toFixed(0)} ms for ${mb(giant.length)}`);

console.log(failures === 0 ? '\nALL STRESS CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exitCode = failures === 0 ? 0 : 1;
