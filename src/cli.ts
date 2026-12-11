#!/usr/bin/env node
/**
 * Command-line front end.
 *
 * Reads a file or stdin and either prints a summary, the collected document as
 * JSON, or one JSON event per line as records are confirmed (useful as an
 * upload-preview demo).
 *
 *   parse-annotations FILE
 *   parse-annotations --file FILE --json
 *   parse-annotations --file FILE --events
 *   cat FILE | parse-annotations
 */

import { createReadStream, readFileSync } from 'node:fs';
import { AnnotationParser, DEFAULT_CHUNK_BYTES, DEFAULT_INLINE_LIMIT } from '../src/parser';
import { DocumentCollector, DEFAULT_RECORD_BUDGET_BYTES } from '../src/collect';
import { describeDiagnostic } from '../src/errors';
import type { ParseEvent, PreviewSnapshot } from '../src/types';

function usage(): void {
  console.log(`Usage: parse-annotations [options] [file]

Options:
  --file PATH          read from PATH (default: stdin)
  --json               print the collected document as JSON
  --events             print one JSON event per line as it is confirmed
  --preview            print the confirmed-only preview after parsing
  --chunk BYTES        read size (default ${DEFAULT_CHUNK_BYTES})
  --inline-limit BYTES values up to this size stay inline (default ${DEFAULT_INLINE_LIMIT})
  --budget BYTES       record budget for --json (default ${DEFAULT_RECORD_BUDGET_BYTES})
  -h, --help           show this help`);
}

interface Options {
  file: string | null;
  json: boolean;
  events: boolean;
  preview: boolean;
  chunk: number;
  inlineLimit: number;
  budget: number;
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    file: null,
    json: false,
    events: false,
    preview: false,
    chunk: DEFAULT_CHUNK_BYTES,
    inlineLimit: DEFAULT_INLINE_LIMIT,
    budget: DEFAULT_RECORD_BUDGET_BYTES,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    switch (arg) {
      case '--file':
        options.file = argv[++i] ?? null;
        break;
      case '--json':
        options.json = true;
        break;
      case '--events':
        options.events = true;
        break;
      case '--preview':
        options.preview = true;
        break;
      case '--chunk':
        options.chunk = Number(argv[++i]);
        break;
      case '--inline-limit':
        options.inlineLimit = Number(argv[++i]);
        break;
      case '--budget':
        options.budget = Number(argv[++i]);
        break;
      case '-h':
      case '--help':
        usage();
        process.exit(0);
        break;
      default:
        if (arg.startsWith('-')) {
          console.error(`unknown option: ${arg}`);
          usage();
          process.exit(2);
        }
        options.file = arg;
        break;
    }
  }
  return options;
}

function summarize(preview: PreviewSnapshot, elapsedMs: number, bytes: number): string {
  const lines = [
    `bytes       : ${bytes}`,
    `sections    : ${preview.closedSections}`,
    `errors      : ${preview.errorCount}`,
    `warnings    : ${preview.warningCount}`,
    `elapsed     : ${elapsedMs.toFixed(1)} ms`,
  ];
  const last = preview.lastClosedSection;
  if (last) {
    lines.push(
      `last section: ${last.imageNo} (${last.status}); ` +
        `attributes=${last.counts.attributes} notes=${last.counts.notes} ` +
        `revisions=${last.counts.revisions}` +
        (last.finalRevision ? `; final=${last.finalRevision.version}` : ''),
    );
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const started = Date.now();
  let bytesRead = 0;

  const onEvent = options.events
    ? (event: ParseEvent) => {
        process.stdout.write(JSON.stringify(event) + '\n');
      }
    : undefined;

  const collector = options.json
    ? new DocumentCollector({
        inlineLimit: options.inlineLimit,
        recordBudgetBytes: options.budget,
        onEvent,
      })
    : null;
  const parser: AnnotationParser =
    collector?.parser ??
    new AnnotationParser({
      inlineLimit: options.inlineLimit,
      chunkBytes: Math.min(options.chunk || DEFAULT_CHUNK_BYTES, 64 * 1024),
      captureDiagnostics: true,
      onEvent,
    });

  const write = (chunk: Uint8Array): void => {
    bytesRead += chunk.length;
    parser.write(chunk);
  };

  if (options.file) {
    const stream = createReadStream(options.file, {
      highWaterMark: Math.max(1, options.chunk || DEFAULT_CHUNK_BYTES),
    });
    await new Promise<void>((resolve, reject) => {
      stream.on('data', (data: string | Buffer) => write(Buffer.from(data)));
      stream.on('end', resolve);
      stream.on('error', reject);
    });
  } else {
    const data = readFileSync(0);
    for (let offset = 0; offset < data.length; offset += options.chunk) {
      write(data.subarray(offset, offset + options.chunk));
    }
  }

  if (collector) {
    const document = collector.end();
    process.stdout.write(JSON.stringify(document, null, 2) + '\n');
    return;
  }

  parser.end();
  const elapsed = Date.now() - started;
  console.log(summarize(parser.preview(), elapsed, bytesRead));
  const diagnostics = parser.diagnostics();
  if (diagnostics.length > 0) {
    console.log('\ndiagnostics:');
    for (const diagnostic of diagnostics) {
      console.log(`  ${describeDiagnostic(diagnostic)}`);
    }
  }
  if (options.preview) {
    process.stdout.write(JSON.stringify(parser.preview(), null, 2) + '\n');
  }
}

// A closed stdout (e.g. `| head`) is not an error for a streaming writer.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') process.exit(0);
});

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
