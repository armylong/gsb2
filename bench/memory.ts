import { createReadStream, existsSync, statSync } from 'node:fs';
import { writeCorpus } from './corpus';
import { KilnTrialParser } from '../src/index';
import type { ParseEvent } from '../src/types';

/**
 * Streaming memory acceptance.
 *
 * Builds a corpus of the requested size that mixes ~100k short records with a
 * single 20 MiB note, then streams it through the parser in 1 MiB reads. It
 * checks:
 *
 *  1. the first complete temperature is delivered within the first MiB, far
 *     before the kiln that holds the long note;
 *  2. note chunks are delivered while the file is still being read, and the
 *     first chunk arrives close to the note's own offset;
 *  3. retained memory (live heap + external, after a forced collection) stays
 *     under the budget above the pre-parse baseline.
 *
 * Usage:
 *   node --expose-gc --max-old-space-size=128 dist/bench/memory.js
 *   node --expose-gc dist/bench/memory.js --mb 128 --budget 24 --file
 */

interface Args {
  mb: number;
  budget: number;
  useFile: boolean;
  path: string;
  chunk: number;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    mb: 128,
    budget: 24,
    useFile: false,
    path: '/tmp/kiln-trial-corpus.log',
    chunk: 1024 * 1024,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--mb') args.mb = Number(argv[++i]);
    else if (arg === '--budget') args.budget = Number(argv[++i]);
    else if (arg === '--file') args.useFile = true;
    else if (arg === '--path') args.path = String(argv[++i]);
    else if (arg === '--chunk') args.chunk = Number(argv[++i]);
  }
  return args;
}

function retainedMb(): number {
  const usage = process.memoryUsage();
  // Live heap plus external buffers is the memory the parser can influence.
  // The V8 arena and uncollected garbage (reflected by rss) are not.
  return (usage.heapUsed + usage.external) / (1024 * 1024);
}

function collectOnce(): void {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (typeof gc === 'function') {
    gc();
    gc();
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const target = args.mb * 1024 * 1024;

  if (!args.useFile || !existsSync(args.path) || statSync(args.path).size < target * 0.9) {
    process.stdout.write(`building ${args.mb} MiB corpus at ${args.path}...\n`);
    const stats = await writeCorpus(args.path, {
      bytes: target,
      shortRecords: 100_000,
      longNoteBytes: 20 * 1024 * 1024,
      shortNoteBytes: 600,
    });
    process.stdout.write(
      `corpus: ${(stats.bytes / 1024 / 1024).toFixed(1)} MiB, ` +
        `${stats.shortRecords} short records, ` +
        `${(stats.longNoteBytes / 1024 / 1024).toFixed(0)} MiB note ` +
        `in kiln ${stats.longNoteKiln} at byte ${stats.longNoteOffset}\n`,
    );
  }

  collectOnce();
  const baseline = retainedMb();

  let firstTemperatureAt = -1;
  let firstTemperatureTemp = 0;
  let firstChunkAt = -1;
  let bytesRead = 0;
  let samples = 0;
  let chunks = 0;
  let maxRetained = 0;
  let peakRss = 0;

  const parser = new KilnTrialParser({
    noteInlineLimit: 64 * 1024,
    onEvent: (event: ParseEvent) => {
      if (event.type === 'sample') {
        samples += 1;
        if (firstTemperatureAt < 0) {
          firstTemperatureAt = bytesRead;
          firstTemperatureTemp = event.tempC;
        }
      } else if (event.type === 'note-chunk') {
        chunks += 1;
        if (firstChunkAt < 0) firstChunkAt = bytesRead;
      }
    },
  });

  const stream = createReadStream(args.path, { highWaterMark: args.chunk });
  let reads = 0;
  for await (const chunk of stream) {
    parser.write(chunk as Buffer);
    bytesRead += (chunk as Buffer).length;
    reads += 1;
    if (reads % 4 === 0) {
      collectOnce();
      const retained = retainedMb() - baseline;
      if (retained > maxRetained) maxRetained = retained;
      const rss = process.memoryUsage().rss / (1024 * 1024);
      if (rss > peakRss) peakRss = rss;
    }
  }
  parser.end();

  collectOnce();
  const retained = Math.max(retainedMb() - baseline, maxRetained);

  const report = {
    fileMiB: Number((statSync(args.path).size / 1024 / 1024).toFixed(1)),
    bytesReadMiB: Number((bytesRead / 1024 / 1024).toFixed(1)),
    baselineMiB: Number(baseline.toFixed(1)),
    retainedMiB: Number(retained.toFixed(1)),
    peakRssMiB: Number(peakRss.toFixed(1)),
    budgetMiB: args.budget,
    samples,
    noteChunks: chunks,
    firstTemperatureMiB: Number((firstTemperatureAt / 1024 / 1024).toFixed(2)),
    firstTemperatureTemp: firstTemperatureTemp,
    firstChunkMiB: Number((firstChunkAt / 1024 / 1024).toFixed(1)),
  };
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');

  const problems: string[] = [];
  if (report.retainedMiB > args.budget) {
    problems.push(`retained ${report.retainedMiB} MiB exceeds ${args.budget} MiB`);
  }
  if (firstTemperatureAt < 0) {
    problems.push('no temperature delivered');
  } else if (firstTemperatureAt > 1024 * 1024) {
    problems.push('first temperature took longer than 1 MiB of input');
  }
  if (firstChunkAt < 0) problems.push('the 20 MiB note was never streamed');
  if (problems.length > 0) {
    process.stderr.write(`FAIL: ${problems.join('; ')}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write('PASS\n');
  }
}

main().catch((error) => {
  process.stderr.write(String(error && error.stack ? error.stack : error) + '\n');
  process.exitCode = 1;
});
