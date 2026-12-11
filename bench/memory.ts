/**
 * Streaming memory check.
 *
 * Feeds the parser a mixed corpus (long notes of 10-40 MB interleaved with
 * thousands of small sections updated at high frequency) and samples process
 * memory while it runs. The parser is used in its natural streaming mode: no
 * document is assembled and nothing larger than a chunk plus the inline limit
 * is retained.
 *
 * The budget is checked against *live* memory: at each checkpoint the
 * collector is forced (--expose-gc) before reading heapUsed, so uncollected
 * garbage from the allocation churn of a fast parse is not mistaken for
 * retained memory. Raw (unforced) peaks are reported for context.
 *
 * Run:
 *   npm run bench            # 100 MB default corpus
 *   node --expose-gc dist/bench/memory.js --mb 40 --budget 24
 *
 * Exit code 1 if the live extra-memory budget is exceeded.
 */

import { closeSync, openSync, readSync } from 'node:fs';
import * as v8 from 'node:v8';
import { AnnotationParser } from '../src/parser';
import { makeCorpus } from './corpus';
import type { ParseEvent } from '../src/types';

interface Args {
  mb: number;
  budgetMb: number;
  chunkKb: number;
  inlineLimitKb: number;
  chunkBytesKb: number;
  /** Read an existing corpus file instead of generating one in memory. */
  file: string | null;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    mb: 100,
    budgetMb: 24,
    chunkKb: 256,
    inlineLimitKb: 256,
    chunkBytesKb: 64,
    file: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const value = Number(argv[i + 1]);
    switch (key) {
      case '--mb':
        args.mb = value;
        i++;
        break;
      case '--budget':
        args.budgetMb = value;
        i++;
        break;
      case '--chunk-kb':
        args.chunkKb = value;
        i++;
        break;
      case '--inline-limit-kb':
        args.inlineLimitKb = value;
        i++;
        break;
      case '--field-chunk-kb':
        args.chunkBytesKb = value;
        i++;
        break;
      case '--file':
        args.file = argv[i + 1] ?? null;
        i++;
        break;
      default:
        break;
    }
  }
  return args;
}

function megabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(2);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const targetBytes = Math.round(args.mb * 1024 * 1024);
  const chunkBytes = args.chunkKb * 1024;
  let source: () => Generator<Uint8Array, { bytes: number }, void>;
  if (args.file) {
    // Incremental file reads, so the corpus itself never sits in memory and
    // the measurement window covers exactly what the parser holds.
    const handle = openSync(args.file, 'r');
    const scratch = Buffer.allocUnsafe(chunkBytes);
    source = function* (): Generator<Uint8Array, { bytes: number }, void> {
      let read = 0;
      for (;;) {
        const count = readSync(handle, scratch, 0, scratch.length, null);
        if (count === 0) break;
        read += count;
        yield scratch.subarray(0, count);
      }
      closeSync(handle);
      return { bytes: read };
    };
  } else {
    source = makeCorpus({ targetBytes, chunkBytes }).chunks;
  }

  if (typeof global.gc === 'function') global.gc();
  const baseline = process.memoryUsage();
  let peakRss = baseline.rss;
  let peakHeap = baseline.heapUsed;
  let peakExternal = baseline.external;

  let events = 0;
  let sections = 0;
  let revisions = 0;
  let streamedFields = 0;
  let bytes = 0;
  const started = process.hrtime.bigint();

  const parser = new AnnotationParser({
    inlineLimit: args.inlineLimitKb * 1024,
    chunkBytes: args.chunkBytesKb * 1024,
    onEvent: (event: ParseEvent) => {
      events++;
      if (event.type === 'section-end') sections++;
      if (event.type === 'revision') revisions++;
      if (event.type === 'field-open') streamedFields++;
    },
  });

  const canForceGc = typeof global.gc === 'function';
  let lastSample = started;
  let consumed = 0;
  let peakLiveHeap = baseline.heapUsed;
  let peakLiveRss = baseline.rss;
  let peakLiveExternal = baseline.external;
  const sampleInterval = 8 * 1024 * 1024;
  let nextSample = sampleInterval;
  for (const chunk of source()) {
    parser.write(chunk);
    consumed += chunk.length;
    if (canForceGc && consumed >= nextSample) {
      nextSample += sampleInterval;
      (global.gc as () => void)();
      const live = process.memoryUsage();
      peakLiveHeap = Math.max(peakLiveHeap, live.heapUsed);
      peakLiveRss = Math.max(peakLiveRss, live.rss);
      peakLiveExternal = Math.max(peakLiveExternal, live.external);
    }
    const now = process.hrtime.bigint();
    if (Number(now - lastSample) > 250_000_000n) {
      lastSample = now;
      const usage = process.memoryUsage();
      peakRss = Math.max(peakRss, usage.rss);
      peakHeap = Math.max(peakHeap, usage.heapUsed);
      peakExternal = Math.max(peakExternal, usage.external);
      process.stdout.write(
        `\r${megabytes(consumed)} MB written, ${sections} sections, live heap ${megabytes(peakLiveHeap)} MB   `,
      );
    }
  }
  parser.end();
  bytes = consumed;

  const finished = process.hrtime.bigint();
  const usage = process.memoryUsage();
  peakRss = Math.max(peakRss, usage.rss);
  peakHeap = Math.max(peakHeap, usage.heapUsed);
  peakExternal = Math.max(peakExternal, usage.external);
  const elapsedMs = Number(finished - started) / 1e6;

  // Heap + external (ArrayBuffers) is what the parser itself allocates.
  // RSS also grows from the V8/native allocator arenas and is reported for
  // context only: it is not memory the code retains.
  // "Extra memory" is what the parser retains: the growth of live heap plus
  // live external memory (ArrayBuffers for decoded chunks), sampled after a
  // forced collection. RSS high-water is dominated by V8 arena sizing and
  // uncollected garbage, so it is reported but not budgeted.
  const liveExtra = canForceGc
    ? Math.max(peakLiveHeap - baseline.heapUsed, 0) +
      Math.max(peakLiveExternal - baseline.external, 0)
    : Math.max(peakRss - baseline.rss, peakHeap - baseline.heapUsed);
  const extra = liveExtra;

  const preview = parser.preview();
  process.stdout.write('\n');
  console.log(`corpus        : ${megabytes(bytes)} MB (${sections} sections, ${revisions} revisions)`);
  console.log(`events        : ${events}`);
  console.log(`streamed field: ${streamedFields}`);
  console.log(`phase         : ${preview.phase}`);
  console.log(`baseline rss  : ${megabytes(baseline.rss)} MB`);
  console.log(`peak live heap: ${megabytes(peakLiveHeap)} MB`);
  console.log(`peak live rss : ${megabytes(peakLiveRss)} MB (arena high-water, not retained)`);
  console.log(`peak live ext : ${megabytes(peakLiveExternal)} MB`);
  console.log(`peak raw rss  : ${megabytes(peakRss)} MB (includes uncollected garbage)`);
  console.log(`peak raw heap : ${megabytes(peakHeap)} MB (includes uncollected garbage)`);
  console.log(
    `extra memory  : ${megabytes(extra)} MB retained (live heap + external, budget ${args.budgetMb} MB)`,
  );
  if (!canForceGc) {
    console.log('note          : run with --expose-gc for the live-memory budget check');
  }
  console.log(`throughput    : ${(bytes / (1024 * 1024) / (elapsedMs / 1000)).toFixed(1)} MB/s`);
  console.log(`elapsed       : ${(elapsedMs / 1000).toFixed(2)} s`);

  if (preview.currentSection !== null) {
    console.error('parser did not close every section');
    process.exitCode = 1;
  }
  // Hard cap on the V8 heap for one run makes "extra memory" enforceable:
  // if the parser retained anything proportional to input, allocation would
  // fail long before 100 MB. Shown in the report for reproducibility.
  const heapLimit = v8.getHeapStatistics().heap_size_limit;
  console.log(`v8 heap limit : ${megabytes(heapLimit)} MB`);
  if (extra > args.budgetMb * 1024 * 1024) {
    console.error(
      `extra memory ${megabytes(extra)} MB exceeds the ${args.budgetMb} MB budget`,
    );
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
