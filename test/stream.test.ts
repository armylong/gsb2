import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CutListParser } from '../src/parser.js';
import type { CutListEvent, NoteChunkEvent } from '../src/types.js';
import { CutLineLedger, parseStream } from '../src/stream.js';
import { bytesOf, sampleDocument } from './fixtures.js';

async function* chunksOf(text: string, size: number): AsyncGenerator<Uint8Array> {
  const bytes = bytesOf(text);
  for (let offset = 0; offset < bytes.length; offset += size) {
    yield bytes.subarray(offset, Math.min(offset + size, bytes.length));
  }
}

test('parseStream drives the parser from an async iterable', async () => {
  const text = sampleDocument();
  const seen: CutListEvent[] = [];
  const result = await parseStream(chunksOf(text, 7), {}, (event) => seen.push(event));
  assert.equal(result.stats.cutLines, 8);
  assert.equal(result.stats.notes, 2);
  assert.equal(result.stats.firstCutAtByte, text.indexOf('CUT 1 120.5'));
  assert.equal(result.stats.endedNormally, true);
  assert.equal(result.stats.diagnostics, 0);
  assert.deepEqual(
    seen.filter((event) => event.type === 'cutLine').map((event) => event.type),
    Array(8).fill('cutLine'),
  );
});

test('parseStream can stop early after the first confirmed cut lines', async () => {
  const text = sampleDocument();
  const result = await parseStream(chunksOf(text, 3), { maxCutLines: 2 });
  assert.equal(result.stats.cutLines, 2);
  assert.equal(result.result, null);
  assert.equal(result.stats.endedNormally, false);
});

test('CutLineLedger never mixes front and back numbering', () => {
  const ledger = new CutLineLedger();
  const parser = new CutListParser({ collectEvents: false, onEvent: (event) => ledger.handle(event) });
  parser.push(bytesOf(sampleDocument()));
  parser.end();

  assert.deepEqual(
    ledger.piece('FRONT', 1, 'A-100').map((cut) => [cut.segmentId, cut.value, cut.unit]),
    [
      [1, 120.5, 'mm'],
      [2, 80, 'cm'],
      [3, 45.25, 'mm'],
    ],
  );
  assert.deepEqual(
    ledger.piece('BACK', 1, 'B-200').map((cut) => [cut.segmentId, cut.value, cut.unit]),
    [
      [1, 12.75, 'mm'],
      [2, 13.5, 'in'],
    ],
  );
  assert.equal(ledger.piece('FRONT', 1, 'B-200').length, 0);
});

test('noteChunk boundaries depend on note offsets, not input chunking', async () => {
  const body = 'X'.repeat(300) + '汉字🙃'.repeat(50);
  const bodyBytes = Buffer.byteLength(body, 'utf8');
  const text = `CUTLIST v2\nSURFACE FRONT UNIT mm\nPIECE A\nNOTE ${bodyBytes}\n${body}\nENDPIECE\nENDSURFACE\nEND\n`;

  const collect = async (chunkSize: number): Promise<Array<[number, number, number]>> => {
    const spans: Array<[number, number, number]> = [];
    await parseStream(
      chunksOf(text, chunkSize),
      { noteChunkBytes: 64, inlineNoteBytes: 0, collectEvents: false },
      (event) => {
        if (event.type === 'noteChunk') {
          const chunk = event as NoteChunkEvent;
          spans.push([chunk.byteStart, chunk.byteEnd, chunk.bytes.length]);
        }
      },
    );
    return spans;
  };

  const reference = await collect(5);
  assert.ok(reference.length > 4);
  assert.equal(reference.reduce((sum, [, , length]) => sum + length, 0), bodyBytes);
  for (const size of [1, 2, 3, 7, 33, 64, 65, 1000]) {
    assert.deepEqual(await collect(size), reference, `chunk size ${size}`);
  }
});
