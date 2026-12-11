import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KilnTrialParser } from '../src/index';
import type { ParseEvent } from '../src/types';

function runStreamed(chunks: Uint8Array[], inlineLimit: number, pieceBytes: number) {
  const events: ParseEvent[] = [];
  const parser = new KilnTrialParser({
    noteInlineLimit: inlineLimit,
    notePieceBytes: pieceBytes,
    onEvent: (event) => events.push(event),
  });
  for (const chunk of chunks) parser.write(chunk);
  parser.end();
  return events;
}

const LONG_INPUT = (() => {
  const body = '长附注正文。'.repeat(2000); // 12,000 bytes, 6,000 code points
  return Buffer.from(
    ['kiln K-1', `sample 0001 1180 "${body}"`, 'sample 0002 1210', 'end K-1', ''].join('\n'),
  );
})();

test('a note above the inline limit is streamed with open/chunk/close', () => {
  const events = runStreamed([LONG_INPUT], 1024, 512);
  const types = events.map((e) => e.type);
  assert.ok(types.includes('note-open'));
  assert.ok(types.includes('note-chunk'));
  assert.ok(types.includes('note-close'));

  const sample = events.find((e) => e.type === 'sample')!;
  assert.ok(sample.type === 'sample');
  assert.equal(sample.note.streamed, true);
  assert.equal(sample.raw, null, 'a streamed record never carries raw text');
  assert.ok(sample.note.streamed && sample.note.rawBytes > 0);

  const open = events.find((e) => e.type === 'note-open')!;
  assert.ok(open.type === 'note-open');
  const close = events.find((e) => e.type === 'note-close')!;
  assert.ok(close.type === 'note-close');
  assert.equal(close.noteId, open.noteId);
  assert.equal(close.status, 'ok');
});

test('streamed piece boundaries depend only on content, never on input chunking', () => {
  const reference = runStreamed([LONG_INPUT], 1024, 512)
    .filter((e) => e.type === 'note-chunk')
    .map((e) => (e.type === 'note-chunk' ? [e.text, e.raw, e.sourceRange] : null));
  for (let at = 1; at < LONG_INPUT.length; at += 997) {
    const split = runStreamed(
      [LONG_INPUT.subarray(0, at), LONG_INPUT.subarray(at)],
      1024,
      512,
    )
      .filter((e) => e.type === 'note-chunk')
      .map((e) => (e.type === 'note-chunk' ? [e.text, e.raw, e.sourceRange] : null));
    assert.deepEqual(split, reference, `split at ${at}`);
  }
});

test('concatenated pieces reproduce the exact decoded note value and source text', () => {
  const events = runStreamed([LONG_INPUT], 1024, 512);
  const pieces = events.filter((e) => e.type === 'note-chunk');
  let value = '';
  let raw = '';
  for (const piece of pieces) {
    assert.ok(piece.type === 'note-chunk');
    value += piece.text;
    raw += piece.raw;
    assert.equal(piece.sourceRange.end - piece.sourceRange.start, Buffer.byteLength(piece.raw));
  }
  const start = LONG_INPUT.indexOf('"') + 1;
  const end = LONG_INPUT.indexOf('"', start);
  assert.equal(raw, LONG_INPUT.subarray(start, end).toString('utf8'));
  assert.equal(value, '长附注正文。'.repeat(2000));
});

test('each streamed piece is valid UTF-8 on its own', () => {
  const events = runStreamed([LONG_INPUT], 1024, 64);
  for (const piece of events) {
    if (piece.type !== 'note-chunk') continue;
    const encoded = Buffer.from(piece.text, 'utf8');
    assert.equal(encoded.toString('utf8'), piece.text);
    assert.ok(Buffer.byteLength(piece.text) <= 64);
  }
});

test('a note just under the inline limit stays inline; just over streams', () => {
  const make = (bytes: number) => {
    const body = 'a'.repeat(bytes);
    return Buffer.from(`kiln K\nsample 1 100 "${body}"\nend K\n`);
  };
  const under = runStreamed([make(1023)], 1024, 256);
  assert.deepEqual(
    under.filter((e) => e.type === 'note-open' || e.type === 'note-chunk').length,
    0,
  );
  const over = runStreamed([make(1025)], 1024, 256);
  assert.ok(over.some((e) => e.type === 'note-open'));
});

test('a streamed note inside a damaged record still closes with an error status', () => {
  const body = 'a'.repeat(2048);
  const input = Buffer.from(`kiln K\nsample 1 100 "${body}`);
  const events = runStreamed([input], 64, 64);
  const close = events.find((e) => e.type === 'note-close');
  assert.ok(close && close.type === 'note-close');
  assert.equal(close.status, 'error');
  assert.ok(events.some((e) => e.type === 'diagnostic' && e.diagnostic.code === 'unterminated_note'));
});

test('a streamed recipe body is delivered the same way as a sample note', () => {
  const body = '配方'.repeat(1024);
  const input = Buffer.from(`kiln K\nrecipe 1..9 "${body}"\nsample 1 100\nend K\n`);
  const events = runStreamed([input], 128, 128);
  const recipe = events.find((e) => e.type === 'recipe')!;
  assert.ok(recipe.type === 'recipe');
  assert.equal(recipe.body.streamed, true);
  const chunks = events.filter((e) => e.type === 'note-chunk');
  assert.ok(chunks.length > 1);
  assert.equal(
    chunks.map((c) => (c.type === 'note-chunk' ? c.text : '')).join(''),
    body,
  );
});
