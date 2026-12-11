/**
 * Tiny CLI for manual inspection.
 *
 *   node dist/scripts/parse.js cutlist.txt            # JSON lines
 *   cat cutlist.txt | node dist/scripts/parse.js -    # stdin
 *   node dist/scripts/parse.js cutlist.txt --summary  # counters only
 */
import { createReadStream } from 'node:fs';
import { CutListParser } from '../src/parser.js';
import { CutLineLedger } from '../src/stream.js';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const file = args.find((arg) => !arg.startsWith('--'));
  const summaryOnly = args.includes('--summary');
  if (!file) {
    process.stderr.write('usage: parse <file|-> [--summary]\n');
    process.exitCode = 2;
    return;
  }

  const ledger = new CutLineLedger();
  const parser = new CutListParser({
    collectEvents: false,
    onEvent: (event) => {
      ledger.handle(event);
      if (summaryOnly) return;
      if (event.type === 'cutLine') {
        const cut = event.cut;
        process.stdout.write(
          `${JSON.stringify({
            surface: cut.surface,
            page: cut.page,
            piece: cut.pieceSerial,
            index: cut.index,
            segment: cut.segmentId,
            value: cut.value,
            unit: cut.unit,
            mirrored: cut.mirrored,
            bytes: [cut.byteStart, cut.byteEnd],
          })}\n`,
        );
      } else if (event.type === 'diagnostic') {
        process.stderr.write(
          `${event.diagnostic.severity} ${event.diagnostic.code} [${event.diagnostic.range.start},${event.diagnostic.range.end}) ${event.diagnostic.message}\n`,
        );
      }
    },
  });

  const stream =
    file === '-' ? process.stdin : createReadStream(file, { highWaterMark: 64 * 1024 });
  for await (const chunk of stream) parser.push(chunk as Buffer);
  const result = parser.end();

  if (summaryOnly) {
    process.stdout.write(`${JSON.stringify(result.summary, null, 2)}\n`);
  }
  process.stderr.write(
    `confirmed ${result.confirmedThrough} bytes, ${result.summary.counters.cutLines} cut lines, ${result.summary.counters.notes} notes, ${result.summary.counters.diagnostics} diagnostics\n`,
  );
  if (result.firstInconsistency) {
    process.stderr.write(`first inconsistency: ${JSON.stringify(result.firstInconsistency)}\n`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 2;
});
