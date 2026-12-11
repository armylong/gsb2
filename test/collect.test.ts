import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collect, collectAsync, chunkBytes } from '../src/index';
import type { ParseEvent } from '../src/types';

const LOG = [
  'kiln K-1',
  'recipe 0001..0050 "釉"',
  'sample 0001 1180 "n1"',
  'sample 0002 1210',
  'end K-1',
  'kiln K-2',
  'sample 0001 1100',
  'end K-2',
  '',
].join('\n');

test('collect gives the same document for one buffer and for fixed-size chunks', () => {
  const whole = collect(LOG);
  for (const size of [1, 2, 3, 5, 7, 11, 64]) {
    const chunked = collect(LOG, { chunkBytes: size });
    assert.deepEqual(chunked, whole, `chunk size ${size}`);
  }
});

test('collect exposes the final preview and per-kiln temperatures', () => {
  const doc = collect(LOG);
  assert.equal(doc.kilns.length, 2);
  assert.deepEqual(doc.kilns[0]!.confirmedTemperatures, [1180, 1210]);
  assert.deepEqual(doc.kilns[1]!.confirmedTemperatures, [1100]);
  assert.equal(doc.preview.phase, 'finished');
  assert.equal(doc.preview.openKilnIndex, null);
});

test('collectAsync matches the synchronous collector', async () => {
  const bytes = Buffer.from(LOG);
  async function* source(): AsyncGenerator<Uint8Array> {
    for (const chunk of chunkBytes(bytes, 4)) yield chunk;
  }
  assert.deepEqual(await collectAsync(source()), collect(bytes));
});

test('the caller sees every event as it happens, before the document is finished', () => {
  const seen: ParseEvent[] = [];
  collect(LOG, {
    chunkBytes: 8,
    onEvent: (event) => seen.push(event),
  });
  const types = seen.map((e) => e.type);
  assert.equal(types[0], 'kiln-start');
  assert.equal(types[types.length - 1], 'kiln-end');
  assert.equal(seen.filter((e) => e.type === 'sample').length, 3);
});
