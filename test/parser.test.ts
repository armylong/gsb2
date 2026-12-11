import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CutListParser } from '../src/parser.js';
import type { CutLine, CutListEvent } from '../src/types.js';
import { bytesOf, normalise, sampleDocument, splitChunks } from './fixtures.js';

function runInOnePiece(text: string): {
  events: CutListEvent[];
  parser: CutListParser;
} {
  const parser = new CutListParser();
  const events = parser.push(bytesOf(text));
  const result = parser.end();
  return { events: [...events, ...result.events], parser };
}

function runInChunks(text: string, seed: number, maxChunk: number) {
  const parser = new CutListParser();
  const events: CutListEvent[] = [];
  for (const chunk of splitChunks(bytesOf(text), seed, maxChunk)) {
    events.push(...parser.push(chunk));
  }
  events.push(...parser.end().events);
  return { events, parser };
}

function cutLines(events: readonly CutListEvent[]): CutLine[] {
  return events.flatMap((event) => (event.type === 'cutLine' ? [event.cut] : []));
}

test('parses a complete document into the expected structure', () => {
  const text = sampleDocument();
  const { events, parser } = runInOnePiece(text);
  const summary = parser.snapshot();

  assert.deepEqual(
    events.map((event) => event.type),
    [
      'documentStart',
      'surfaceStart',
      'pieceStart',
      'cutLine',
      'cutLine',
      'cutLine',
      'noteStart',
      'noteChunk',
      'noteEnd',
      'pieceEnd',
      'pieceStart',
      'cutLine',
      'cutLine',
      'cutLine',
      'pieceEnd',
      'surfaceEnd',
      'surfaceStart',
      'pieceStart',
      'cutLine',
      'noteStart',
      'noteEnd',
      'cutLine',
      'pieceEnd',
      'surfaceEnd',
      'documentEnd',
    ],
  );

  const cuts = cutLines(events);
  assert.equal(cuts.length, 8);

  // Front page, first piece: surface unit inherited, explicit unit honoured.
  assert.deepEqual(
    cuts.slice(0, 3).map((cut) => [cut.surface, cut.page, cut.pieceSerial, cut.segmentId, cut.value, cut.unit, cut.unitSource]),
    [
      ['FRONT', 1, 'A-100', 1, 120.5, 'mm', 'surface'],
      ['FRONT', 1, 'A-100', 2, 80, 'cm', 'explicit'],
      ['FRONT', 1, 'A-100', 3, 45.25, 'mm', 'surface'],
    ],
  );

  // Mirrored piece numbering descends and is flagged.
  assert.deepEqual(
    cuts.slice(3, 6).map((cut) => [cut.pieceSerial, cut.segmentId, cut.mirrored]),
    [
      ['A-101', 10, true],
      ['A-101', 9, true],
      ['A-101', 8, true],
    ],
  );

  // Back page has its own numbering: segment 1 and 2 restart, never clashing
  // with the front piece that also used segment 1.
  assert.deepEqual(
    cuts.slice(6).map((cut) => [cut.surface, cut.pieceSerial, cut.segmentId, cut.unit]),
    [
      ['BACK', 'B-200', 1, 'mm'],
      ['BACK', 'B-200', 2, 'in'],
    ],
  );
  assert.equal(new Set(cuts.map((cut) => `${cut.surface}:${cut.page}:${cut.pieceSerial}`)).size, 3);

  // Counters are per surface.
  assert.deepEqual(
    summary.surfaces.map((surface) => [surface.side, surface.page, surface.pieceCount, surface.cutLineCount, surface.closed]),
    [
      ['FRONT', 1, 2, 6, true],
      ['BACK', 1, 1, 2, true],
    ],
  );
  assert.equal(summary.counters.cutLines, 8);
  assert.equal(summary.counters.notes, 2);
});

test('keeps note text verbatim, including structural keywords and separators', () => {
  const text = sampleDocument();
  const { events } = runInOnePiece(text);
  const noteEnd = events.find((event) => event.type === 'noteEnd' && event.byteLength > 0);
  assert.ok(noteEnd && noteEnd.type === 'noteEnd');
  assert.match(noteEnd.text ?? '', /ENDPIECE ENDSURFACE CUT 9 999/);
  assert.match(noteEnd.text ?? '', /🙃/);
  assert.match(noteEnd.text ?? '', /CUT 7 123\.5 NOTE 4/);
  assert.equal(noteEnd.attachedTo.kind, 'cut');
  assert.equal(noteEnd.attachedTo.cutSegmentId, 3);
  assert.equal(noteEnd.bodyEnd - noteEnd.bodyStart, noteEnd.byteLength);
});

test('byte offsets are absolute UTF-8 offsets, not string character indices', () => {
  const text = sampleDocument();
  const bytes = bytesOf(text);
  const { events } = runInOnePiece(text);
  const cuts = cutLines(events);
  for (const cut of cuts) {
    const slice = Buffer.from(bytes.subarray(cut.byteStart, cut.byteEnd)).toString('utf8');
    assert.equal(slice, `CUT ${cut.segmentId} ${cut.valueText}${cut.unitSource === 'explicit' ? ` UNIT ${cut.unit}` : ''}\n`);
    const valueSlice = Buffer.from(bytes.subarray(cut.valueRange.start, cut.valueRange.end)).toString('utf8');
    assert.equal(valueSlice, cut.valueText);
  }
  const last = events[events.length - 1]!;
  assert.equal(last.type, 'documentEnd');
  assert.equal(last.byteEnd, bytes.length);
});

test('output is identical for every chunking of the same input', () => {
  const text = sampleDocument();
  const reference = normalise(runInOnePiece(text).events);
  const byteLength = bytesOf(text).length;

  // Byte-at-a-time and a spread of pseudo-random splits.
  const scenarios: Array<[number, number]> = [
    [1, 1],
    [2, 2],
    [3, 3],
    [7, 7],
    [11, 17],
    [99, 64],
    [1234, 5],
    [2024, 1000],
  ];
  for (const [seed, maxChunk] of scenarios) {
    const { events } = runInChunks(text, seed, maxChunk);
    assert.deepEqual(normalise(events), reference, `seed ${seed} chunk ${maxChunk}`);
  }

  // Exhaustive two-way split at every byte boundary.
  for (let cutAt = 0; cutAt <= byteLength; cutAt += 1) {
    const parser = new CutListParser();
    const bytes = bytesOf(text);
    const events: CutListEvent[] = [
      ...parser.push(bytes.subarray(0, cutAt)),
      ...parser.push(bytes.subarray(cutAt)),
    ];
    events.push(...parser.end().events);
    assert.deepEqual(normalise(events), reference, `split at ${cutAt}`);
  }
});

test('note bodies are never re-scanned as structure regardless of split point', () => {
  const text = sampleDocument();
  const reference = cutLines(runInOnePiece(text).events).map((cut) => cut.segmentId);
  assert.deepEqual(reference, [1, 2, 3, 10, 9, 8, 1, 2]);
  // The note contains `CUT 9 999`; a delimiter-scanning parser would report a
  // ninth cut at this point when the split lands inside the note.
  for (let cutAt = 0; cutAt < bytesOf(text).length; cutAt += 3) {
    const bytes = bytesOf(text);
    const parser = new CutListParser();
    const events: CutListEvent[] = [
      ...parser.push(bytes.subarray(0, cutAt)),
      ...parser.push(bytes.subarray(cutAt)),
      ...parser.end().events,
    ];
    assert.deepEqual(
      cutLines(events).map((cut) => cut.value),
      [120.5, 80, 45.25, 99.5, 98.5, 97.5, 12.75, 13.5],
    );
  }
});

test('streaming exposes confirmed cut lines before the input ends', () => {
  const parser = new CutListParser();
  parser.push(bytesOf('CUTLIST v2\nSURFACE FRONT PAGE 1 UNIT mm\nPIECE A-100\nCUT 1 120.5\nCUT 2 8'));
  const live = parser.snapshot();
  assert.equal(
    live.confirmedThrough,
    Buffer.byteLength('CUTLIST v2\nSURFACE FRONT PAGE 1 UNIT mm\nPIECE A-100\nCUT 1 120.5\n', 'utf8'),
  );
  assert.equal(live.lastCutLine?.segmentId, 1);
  assert.equal(live.activePiece?.cutLineCount, 1);
  assert.equal(live.activeSurface?.cutLineCount, 1);

  const events: CutListEvent[] = parser.push(bytesOf('0\n'));
  assert.equal(events.length, 1);
  assert.ok(events[0]!.type === 'cutLine');
  assert.equal(events[0]!.cut.segmentId, 2);
  assert.equal(events[0]!.cut.value, 80);
  assert.equal(parser.snapshot().lastCutLine?.segmentId, 2);

  parser.push(bytesOf('ENDSURFACE\n'));
  parser.end();
});

test('a half-transmitted line does not disturb the last confirmed unit', () => {
  const parser = new CutListParser();
  const head = 'CUTLIST v2\nSURFACE FRONT PAGE 1 UNIT mm\nPIECE A-100\nCUT 1 120.5\nCUT 2 80 UNIT cm\nCUT';
  parser.push(bytesOf(head));
  const live = parser.snapshot();
  assert.equal(live.lastCutLine?.segmentId, 2);
  assert.equal(live.lastCutLine?.unit, 'cm');
  assert.equal(live.activePiece?.cutLineCount, 2);

  // A partial CUT line must not be reported as a bad number yet.
  parser.push(bytesOf(' 3 '));
  assert.equal(parser.snapshot().activePiece?.cutLineCount, 2);
  assert.equal(parser.snapshot().lastCutLine?.unit, 'cm');
  assert.deepEqual(parser.snapshot().counters.diagnostics, 0);

  const events = parser.push(bytesOf('45.25\n'));
  assert.equal(events.length, 1);
  assert.ok(events[0]!.type === 'cutLine');
  assert.equal(events[0]!.cut.unit, 'mm');
  assert.equal(events[0]!.cut.unitSource, 'surface');
});

test('a note header split across chunks keeps its noteStart offset stable', () => {
  const parser = new CutListParser();
  const prefix = 'CUTLIST v2\nSURFACE FRONT\nPIECE A\nNOTE 5\nhel';
  const events = parser.push(bytesOf(prefix));
  const start = events.find((event) => event.type === 'noteStart');
  assert.ok(start && start.type === 'noteStart');
  assert.deepEqual(start.attachedTo, { kind: 'piece', surface: 'FRONT', page: 1, pieceSerial: 'A' });
  assert.equal(start.bodyStart, Buffer.byteLength(prefix, 'utf8') - 3);

  const rest = parser.push(bytesOf('lo\n'));
  assert.deepEqual(
    rest.map((event) => event.type),
    ['noteChunk', 'noteEnd'],
  );
  const tail = parser.push(bytesOf('CUT 1 10 UNIT mm\n'));
  assert.deepEqual(
    tail.map((event) => event.type),
    ['cutLine'],
  );
  parser.end();
});

test('zero-length notes complete immediately', () => {
  const parser = new CutListParser();
  const events = parser.push(bytesOf('CUTLIST v2\nSURFACE BACK UNIT mm\nPIECE B\nNOTE 0\nCUT 1 1\nENDPIECE\nENDSURFACE\nEND\n'));
  assert.deepEqual(
    events.map((event) => event.type),
    ['documentStart', 'surfaceStart', 'pieceStart', 'noteStart', 'noteEnd', 'cutLine', 'pieceEnd', 'surfaceEnd', 'documentEnd'],
  );
  const end = events.find((event) => event.type === 'noteEnd');
  assert.ok(end && end.type === 'noteEnd');
  assert.equal(end.text, '');
  parser.end();
});

test('mirrored pieces accept descending numbering without warnings', () => {
  const fresh = new CutListParser();
  const events = fresh.push(
    bytesOf(
      'CUTLIST v2\nSURFACE FRONT UNIT mm\nPIECE M MIRROR\nCUT 12 5\nCUT 11 6\nCUT 10 7\nENDPIECE\nENDSURFACE\nEND\n',
    ),
  );
  const final = fresh.end();
  assert.equal(final.diagnostics.length, 0);
  assert.deepEqual(
    cutLines(events).map((cut) => cut.segmentId),
    [12, 11, 10],
  );
  assert.ok(cutLines(events).every((cut) => cut.mirrored));
});
