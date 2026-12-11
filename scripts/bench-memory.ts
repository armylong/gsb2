/**
 * End-to-end memory benchmark for the 120 MB / 24 MB-note scenario.
 *
 *   node --expose-gc dist/scripts/bench-memory.js [--file path] [--keep]
 *
 * Without --file a synthetic 120 MB document is generated into the OS temp
 * directory first. The benchmark reports:
 *   - bytes to the first confirmed cut line (streaming start-up)
 *   - peak extra memory while parsing (heapUsed + arrayBuffers above baseline)
 *   - total cut lines / notes / diagnostics
 */
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReadStream } from 'node:fs';
import { CutListParser } from '../src/parser.js';
import { generateCutList } from './generate.js';

interface Args {
  file?: string;
  keep: boolean;
  chunkSize: number;
  gcEvery: number;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { keep: false, chunkSize: 64 * 1024, gcEvery: 20 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--file') args.file = argv[++i];
    else if (arg === '--keep') args.keep = true;
    else if (arg === '--chunk') args.chunkSize = Number(argv[++i]);
    else if (arg === '--gc-every') args.gcEvery = Number(argv[++i]);
  }
  return args;
}

function mem(): number {
  const usage = process.memoryUsage();
  return usage.heapUsed + usage.arrayBuffers;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  let cleanup: (() => void) | null = null;
  let file = args.file;

  if (!file) {
    const dir = mkdtempSync(join(tmpdir(), 'cutlist-bench-'));
    file = join(dir, 'cutlist.txt');
    cleanup = () => rmSync(dir, { recursive: true, force: true });
    console.log('generating a ~120 MB document ...');
    const started = Date.now();
    const report = await generateCutList({
      path: file,
      noteBytes: 24 * 1024 * 1024,
      piecesBeforeNote: 440_000,
      piecesAfterNote: 440_000,
      backPieces: 440_000,
      cutsPerPiece: 3,
    });
    console.log(
      `generated ${(report.bytes / 1024 / 1024).toFixed(1)} MB, ${report.cutLines} cut lines, ${report.pieces} pieces in ${Date.now() - started} ms`,
    );
  }

  const size = statSync(file).size;
  // Two collections: a generated 24 MB note lives in external ArrayBuffer
  // memory and may survive the first sweep.
  if (global.gc) {
    global.gc();
    global.gc();
  }
  const baseline = mem();
  let peak = baseline;
  let peakChunk = 0;
  let livePeak = baseline;
  let livePeakChunk = 0;
  let chunkIndex = 0;
  let firstCutChunk = -1;
  let firstCutByte = -1;
  let cutLines = 0;
  let notes = 0;
  let noteBytes = 0;
  let diagnostics = 0;
  let parseStart = 0;

  const parser = new CutListParser({
    collectEvents: false,
    onEvent: (event) => {
      if (event.type === 'cutLine') {
        cutLines += 1;
        if (firstCutChunk < 0) {
          firstCutChunk = chunkIndex - 1;
          firstCutByte = event.cut.byteStart;
        }
      } else if (event.type === 'noteEnd') {
        notes += 1;
        noteBytes += event.byteLength;
      } else if (event.type === 'diagnostic') {
        diagnostics += 1;
      }
    },
  });

  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(file!, { highWaterMark: args.chunkSize });
    parseStart = Date.now();
    stream.on('data', (raw) => {
      const chunk = raw as Buffer;
      chunkIndex += 1;
      parser.push(chunk);
      const current = mem();
      if (current > peak) {
        peak = current;
        peakChunk = chunkIndex;
      }
      if (global.gc && chunkIndex % args.gcEvery === 0) {
        global.gc();
        const live = mem();
        if (live > livePeak) {
          livePeak = live;
          livePeakChunk = chunkIndex;
        }
      }
    });
    stream.on('error', reject);
    stream.on('end', () => {
      try {
        parser.end();
        resolve();
      } catch (error) {
        reject(error);
      }
    });
  });

  const elapsed = Date.now() - parseStart;
  const summary = parser.snapshot();
  console.log(`file size            : ${(size / 1024 / 1024).toFixed(1)} MB`);
  console.log(`chunks read          : ${chunkIndex} (target chunk ${args.chunkSize} bytes)`);
  console.log(`first cut line       : byte ${firstCutByte} (chunk ${firstCutChunk + 1})`);
  console.log(`cut lines            : ${cutLines}`);
  console.log(`notes                : ${notes} (${(noteBytes / 1024 / 1024).toFixed(1)} MB of note bodies)`);
  console.log(`diagnostics          : ${diagnostics}`);
  console.log(`confirmed through    : byte ${parser.confirmed} of ${size}`);
  console.log(`elapsed              : ${elapsed} ms (${(size / 1024 / 1024 / (elapsed / 1000)).toFixed(1)} MB/s)`);
  console.log(`baseline memory      : ${(baseline / 1024 / 1024).toFixed(1)} MB`);
  console.log(
    `peak extra memory    : ${((peak - baseline) / 1024 / 1024).toFixed(1)} MB (at chunk ${peakChunk}, includes uncollected garbage)`,
  );
  console.log(
    `retained peak memory : ${((livePeak - baseline) / 1024 / 1024).toFixed(1)} MB (after GC, chunk ${livePeakChunk})`,
  );
  console.log(`counters             : ${JSON.stringify(summary.counters)}`);

  if (cleanup && !args.keep) cleanup();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
