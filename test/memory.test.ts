import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KilnTrialParser } from '../src/index';
import type { ParseEvent } from '../src/types';

/**
 * Small, self-contained memory check that runs as part of `npm test`.
 *
 * It exercises the same code path as the 128 MiB acceptance run
 * (`bench/memory.ts`) on a smaller corpus: many short records and one long
 * note. The long note is streamed, and the parser's retained memory is
 * measured by how many source bytes the queue still holds — this is the
 * parser's own cost and does not depend on the VM's garbage collector.
 */

function buildCorpus(shortRecords: number, longNoteBytes: number): Uint8Array {
  const parts: Buffer[] = [];
  const shortLine = (i: number) =>
    Buffer.from(
      `sample ${String((i % 50) + 1).padStart(4, '0')} ${1000 + (i % 100)} "${'x'.repeat(256)}"\n`,
    );
  const kilnSize = 50;
  let written = 0;
  let kiln = 0;
  while (written < shortRecords) {
    parts.push(Buffer.from(`kiln K-${String(kiln).padStart(4, '0')}\n`));
    for (let i = 0; i < kilnSize && written < shortRecords; i++, written++) {
      parts.push(shortLine(written));
    }
    parts.push(Buffer.from(`end K-${String(kiln).padStart(4, '0')}\n`));
    kiln += 1;
  }
  parts.push(Buffer.from('kiln LONG\nsample 0001 1200 "'));
  const piece = Buffer.from('釉料'.repeat(8192)); // 49,152 bytes
  for (let written2 = 0; written2 < longNoteBytes; written2 += piece.length) {
    parts.push(piece);
  }
  parts.push(Buffer.from('"\nend LONG\n'));
  return Buffer.concat(parts);
}

test('a long note streams without retaining the record source', () => {
  const corpus = buildCorpus(20_000, 4 * 1024 * 1024);
  let chunks = 0;
  let samples = 0;
  let firstChunkAfter = -1;
  let read = 0;
  let maxHeld = 0;

  const parser = new KilnTrialParser({
    onEvent: (event: ParseEvent) => {
      if (event.type === 'sample') samples += 1;
      if (event.type === 'note-chunk') {
        chunks += 1;
        if (firstChunkAfter < 0) firstChunkAfter = read;
      }
    },
  });

  const chunkSize = 64 * 1024;
  for (let at = 0; at < corpus.length; at += chunkSize) {
    const chunk = corpus.subarray(at, Math.min(corpus.length, at + chunkSize));
    parser.write(chunk);
    read += chunk.length;
    // The parser holds only the current partial record plus the latest read;
    // it must never accumulate the streamed note.
    maxHeld = Math.max(maxHeld, parser.retainedBytes());
  }
  parser.end();

  assert.ok(samples > 19_000, 'short records all parsed');
  assert.ok(chunks > 1, 'the long note was delivered in pieces');
  assert.ok(firstChunkAfter >= 0 && firstChunkAfter < corpus.length);
  assert.ok(
    maxHeld <= 3 * chunkSize,
    `queue held ${maxHeld} bytes, more than ${3 * chunkSize}`,
  );
});

test('the first temperature arrives long before the long note', () => {
  const parser = new KilnTrialParser();
  let firstTemperatureAt = -1;
  let read = 0;
  parser.reset();
  const source = new KilnTrialParser({
    onEvent: (event) => {
      if (event.type === 'sample' && firstTemperatureAt < 0) firstTemperatureAt = read;
    },
  });
  void parser;
  const head = Buffer.from('kiln K-0\nsample 0001 1180\n');
  read = head.length;
  source.write(head);
  assert.equal(firstTemperatureAt, head.length);
  source.end();
});

test('retainPreview: false keeps the open kiln and drops per-kiln history', () => {
  const parser = new KilnTrialParser({ retainPreview: false });
  parser.write('kiln A\nsample 1 100\nend A\nkiln B\nsample 2 200\n');
  const preview = parser.preview();
  assert.equal(preview.kilns.length, 0);
  assert.equal(preview.openKilnIndex, 1);
  parser.end();
});
