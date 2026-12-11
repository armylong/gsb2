/**
 * Command-line reader for kiln trial logs.
 *
 *   node dist/src/cli.js FILE               summary of every kiln
 *   node dist/src/cli.js FILE --events      one JSON event per line
 *   node dist/src/cli.js FILE --json        the collected document
 *   node dist/src/cli.js FILE --chunk 4096  read in fixed-size slices
 *   node dist/src/cli.js FILE --inline 0 --piece 4096
 *
 * A note larger than `--inline` is reported on stderr as it streams, so this
 * works on files too large to hold in memory.
 */

import { createReadStream } from 'node:fs';
import { statSync } from 'node:fs';
import { KilnTrialParser } from '../src/parser';
import type { ParseEvent } from '../src/types';

interface Options {
  file: string;
  events: boolean;
  json: boolean;
  chunk: number;
  inline: number;
  piece: number;
  quiet: boolean;
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    file: '',
    events: false,
    json: false,
    chunk: 64 * 1024,
    inline: 64 * 1024,
    piece: 32 * 1024,
    quiet: false,
  };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--events') options.events = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--quiet') options.quiet = true;
    else if (arg === '--chunk') options.chunk = Number(argv[++i]);
    else if (arg === '--inline') options.inline = Number(argv[++i]);
    else if (arg === '--piece') options.piece = Number(argv[++i]);
    else if (arg.startsWith('-')) throw new Error(`unknown option ${arg}`);
    else rest.push(arg);
  }
  options.file = rest[0] ?? '';
  if (!options.file) throw new Error('usage: cli.js FILE [--events|--json]');
  return options;
}

interface KilnSummary {
  kilnNo: string;
  status: string;
  samples: number;
  recipes: number;
  temperatures: number[];
}

async function main(): Promise<void> {
  let options: Options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(String((error as Error).message) + '\n');
    process.exitCode = 2;
    return;
  }

  const size = statSync(options.file).size;
  const summaries: KilnSummary[] = [];
  const diagnostics: string[] = [];
  let open: KilnSummary | null = null;

  const parser = new KilnTrialParser({
    noteInlineLimit: options.inline,
    notePieceBytes: options.piece,
    onEvent: (event: ParseEvent) => {
      if (options.events) process.stdout.write(JSON.stringify(event) + '\n');
      switch (event.type) {
        case 'kiln-start':
          open = {
            kilnNo: event.kilnNo,
            status: 'open',
            samples: 0,
            recipes: 0,
            temperatures: [],
          };
          summaries.push(open);
          break;
        case 'sample':
          if (open) open.samples += 1;
          break;
        case 'recipe':
          if (open) open.recipes += 1;
          break;
        case 'kiln-end':
          if (open) {
            open.status = event.status;
            open.temperatures = event.confirmedTemperatures;
          }
          open = null;
          break;
        case 'diagnostic': {
          const d = event.diagnostic;
          diagnostics.push(
            `${d.code} at ${d.range.start.line}:${d.range.start.column} ` +
              `(byte ${d.range.start.byteOffset}): ${d.message}`,
          );
          break;
        }
        case 'note-open':
          if (!options.quiet) {
            process.stderr.write(
              `streaming ${event.kind} note ${event.noteId} from byte ${event.byteOffset}\n`,
            );
          }
          break;
        default:
          break;
      }
    },
  });

  if (options.events) {
    // Nothing extra: events go out as they arrive.
  }

  const stream = createReadStream(options.file, { highWaterMark: Math.max(1, options.chunk) });
  let read = 0;
  for await (const chunk of stream) {
    parser.write(chunk as Buffer);
    read += (chunk as Buffer).length;
  }
  parser.end();

  if (options.json) {
    process.stdout.write(JSON.stringify({ size, summaries, diagnostics }, null, 2) + '\n');
    return;
  }
  if (options.events) return;

  for (const summary of summaries) {
    process.stdout.write(
      `${summary.kilnNo}\t${summary.status}\tsamples=${summary.samples}\t` +
        `recipes=${summary.recipes}\ttemps=${summary.temperatures.join(',')}\n`,
    );
  }
  for (const line of diagnostics) process.stderr.write(line + '\n');
  process.stderr.write(
    `read ${read} bytes, ${summaries.length} kilns, ${diagnostics.length} diagnostics\n`,
  );
}

main().catch((error) => {
  process.stderr.write(String(error && error.stack ? error.stack : error) + '\n');
  process.exitCode = 1;
});
