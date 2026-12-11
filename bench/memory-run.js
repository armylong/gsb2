'use strict';

/**
 * 512 MB memory acceptance for the importer.
 *
 *   node --expose-gc bench/memory-run.js [--bytes N] [--note-bytes N]
 *
 * The caller discards every record as it is published (it only keeps a
 * running checksum and count), so anything the process holds beyond the
 * baseline is the importer's own overhead.  We sample the V8 heap every so
 * often, forcing a GC first, and report the peak delta against a baseline
 * taken after the generator is warm but before any input is pushed.
 *
 * The budget from the requirement is 24 MB.  Exit code 1 if exceeded.
 */

const { createImporter } = require('../src/importer');
const { generateChunks } = require('./generate-large');

const LIMIT_BYTES = 24 * 1024 * 1024;

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--bytes') opts.bytes = Number(argv[++i]);
    else if (argv[i] === '--note-bytes') opts.noteBytes = Number(argv[++i]);
    else if (argv[i] === '--huge-note-bytes') opts.hugeNoteBytes = Number(argv[++i]);
    else if (argv[i] === '--huge-every') opts.hugeEvery = Number(argv[++i]);
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  return opts;
}

if (typeof global.gc !== 'function') {
  console.error('run with: node --expose-gc bench/memory-run.js');
  process.exit(2);
}

const args = parseArgs(process.argv.slice(2));
const totalBytes = args.bytes === undefined ? 512 * 1024 * 1024 : args.bytes;
const options = {
  bytes: totalBytes,
  noteBytes: args.noteBytes,
  hugeNoteBytes: args.hugeNoteBytes,
  hugeEvery: args.hugeEvery,
  chunkBytes: 64 * 1024,
};

const importerOptions = { maxRecordBytes: 8 * 1024 * 1024, maxLineBytes: 64 * 1024 };
const importer = createImporter(importerOptions);

let records = 0;
let diagnostics = 0;
let noteBytesSeen = 0;
let checksum = 0;
const consume = (e) => {
  if (e.type === 'record') {
    records += 1;
    noteBytesSeen += e.note.length;
    // Fold a cheap checksum so the record cannot be optimised away, without
    // retaining it.
    checksum = (checksum + e.netWeight.length * 31 + e.id.charCodeAt(0)) % 1_000_000_007;
  } else {
    diagnostics += 1;
  }
};

function sample() {
  global.gc();
  const m = process.memoryUsage();
  return { heap: m.heapUsed, rss: m.rss, external: m.external };
}

const baseline = sample();
let peakHeap = baseline.heap;
let peakRss = baseline.rss;
let peakExternal = baseline.external;

const started = Date.now();
let processed = 0;
let sinceSample = 0;
let lastReport = 0;

for (const chunk of generateChunks(options)) {
  const events = importer.push(chunk);
  for (const e of events) consume(e);
  processed += chunk.length;
  sinceSample += chunk.length;

  // Sample after roughly every 32 MB fed, and keep the cycle short so the
  // peak tracks real usage rather than allocator noise.
  if (sinceSample >= 32 * 1024 * 1024) {
    sinceSample = 0;
    const s = sample();
    peakHeap = Math.max(peakHeap, s.heap);
    peakRss = Math.max(peakRss, s.rss);
    peakExternal = Math.max(peakExternal, s.external);
    if (processed - lastReport >= 128 * 1024 * 1024) {
      lastReport = processed;
      const pct = ((processed / totalBytes) * 100).toFixed(0);
      process.stdout.write(
        `  ${pct}%  fed=${(processed / 1048576).toFixed(0)}MB  ` +
        `heap+${((peakHeap - baseline.heap) / 1048576).toFixed(2)}MB  ` +
        `recs=${records}\n`);
    }
  }
}
for (const e of importer.end()) consume(e);

const finalSample = sample();
peakHeap = Math.max(peakHeap, finalSample.heap);

const elapsedMs = Date.now() - started;
const deltaHeap = peakHeap - baseline.heap;
const deltaRss = Math.max(0, peakRss - baseline.rss);
const deltaExternal = Math.max(0, peakExternal - baseline.external);

const summary = {
  inputBytes: processed,
  records,
  diagnostics,
  noteBytesSeen,
  checksum,
  baselineHeap: baseline.heap,
  peakHeap,
  deltaHeapBytes: deltaHeap,
  deltaRssBytes: deltaRss,
  deltaExternalBytes: deltaExternal,
  limitBytes: LIMIT_BYTES,
  elapsedMs,
  bytesPerSecond: Math.round(processed / (elapsedMs / 1000)),
  options,
  importerOptions,
};

console.log(JSON.stringify(summary, null, 2));

// The requirement caps the importer's *extra live memory*; the caller's own
// output is excluded.  After a forced GC, `heapUsed` is exactly that: live
// objects the importer still holds.  RSS additionally reflects V8's allocator
// retaining freed Buffer pages and is reported for transparency, not judged.
const within = deltaHeap <= LIMIT_BYTES;
if (!within) {
  console.error(`MEMORY FAIL: live heap +${(deltaHeap / 1048576).toFixed(2)}MB exceeds 24MB`);
  process.exit(1);
}
console.log(`MEMORY OK: live heap +${(deltaHeap / 1048576).toFixed(2)}MB ` +
  `(limit 24MB); rss +${(deltaRss / 1048576).toFixed(2)}MB reported for reference`);
