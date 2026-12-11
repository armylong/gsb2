import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CutListParser } from '../src/parser.js';
import type { CutListEvent } from '../src/types.js';
import { bytesOf } from './fixtures.js';

function parseAll(text: string) {
  const parser = new CutListParser();
  const events: CutListEvent[] = parser.push(bytesOf(text));
  const result = parser.end();
  return { events, result, parser };
}

function cutSegments(events: readonly CutListEvent[]): string[] {
  return events.flatMap((event) =>
    event.type === 'cutLine'
      ? [`${event.cut.surface}/${event.cut.page}/${event.cut.pieceSerial}#${event.cut.segmentId}=${event.cut.value}${event.cut.unit}`]
      : [],
  );
}

test('a bad number is reported with its exact range and later cuts still count', () => {
  const text = [
    'CUTLIST v2',
    'SURFACE FRONT PAGE 1 UNIT mm',
    'PIECE A',
    'CUT 1 120.5',
    'CUT 2 12x.5',
    'CUT 3 45.25',
    'ENDPIECE',
    'PIECE B',
    'CUT 1 7',
    'ENDPIECE',
    'ENDSURFACE',
    'END',
    '',
  ].join('\n');
  const { events, result } = parseAll(text);
  const bad = result.diagnostics.find((diagnostic) => diagnostic.code === 'cut.badNumber');
  assert.ok(bad, 'expected a cut.badNumber diagnostic');
  const badAt = text.indexOf('12x.5');
  assert.equal(bad!.range.start, badAt);
  assert.equal(bad!.range.end, badAt + '12x.5'.length);
  // Confirmation stops at the start of the offending line, i.e. everything
  // before it is trustworthy.
  assert.equal(bad!.confirmedThrough, text.indexOf('CUT 2 12x.5'));

  assert.deepEqual(cutSegments(events), [
    'FRONT/1/A#1=120.5mm',
    'FRONT/1/A#3=45.25mm',
    'FRONT/1/B#1=7mm',
  ]);
  // The independent piece after the corruption is fully accounted for.
  const summary = result.summary;
  assert.deepEqual(
    summary.surfaces.map((surface) => [surface.side, surface.pieceCount, surface.cutLineCount]),
    [['FRONT', 2, 3]],
  );
});

test('the earliest inconsistency wins even when later ones are worse', () => {
  const text = [
    'CUTLIST v2',
    'SURFACE FRONT UNIT mm',
    'PIECE A',
    'CUT 1 oops',
    'CUT x 5',
    'BADLINE 1 2 3',
    'CUT 2 5',
    'ENDPIECE',
    'ENDSURFACE',
    'END',
    '',
  ].join('\n');
  const { result } = parseAll(text);
  const first = result.firstInconsistency;
  assert.ok(first);
  assert.equal(first!.code, 'cut.badNumber');
  assert.equal(first!.range.start, text.indexOf('oops'));
  assert.equal(first!.range.end, text.indexOf('oops') + 4);
  // Diagnostics are delivered in stream order too.
  const ordered = result.diagnostics.map((diagnostic) => diagnostic.range.start);
  assert.deepEqual(ordered, [...ordered].sort((a, b) => a - b));
});

test('a missing ENDSURFACE is pinpointed and the next surface is still usable', () => {
  const text = [
    'CUTLIST v2',
    'SURFACE FRONT PAGE 1 UNIT mm',
    'PIECE A',
    'CUT 1 10',
    'ENDPIECE',
    'SURFACE BACK PAGE 1 UNIT mm',
    'PIECE B',
    'CUT 1 20',
    'ENDPIECE',
    'ENDSURFACE',
    'END',
    '',
  ].join('\n');
  const { events, result } = parseAll(text);
  const missing = result.diagnostics.find((diagnostic) => diagnostic.code === 'surface.missingEnd');
  assert.ok(missing, 'expected surface.missingEnd');
  // The inconsistency straddles the confirmed prefix and the new header.
  assert.equal(missing!.range.start, missing!.confirmedThrough);
  assert.ok(missing!.range.end >= text.indexOf('SURFACE BACK'));
  assert.equal(missing!.range.start, Buffer.byteLength(text.slice(0, text.indexOf('SURFACE BACK'))));

  assert.deepEqual(cutSegments(events), ['FRONT/1/A#1=10mm', 'BACK/1/B#1=20mm']);
  const frontEnd = events.find((event) => event.type === 'surfaceEnd');
  assert.ok(frontEnd && frontEnd.type === 'surfaceEnd');
  assert.equal(frontEnd.reason, 'recovered');
  assert.equal(result.firstInconsistency?.code, 'surface.missingEnd');
});

test('a note cut off mid-body reports where confirmation stopped', () => {
  const full = 'CUTLIST v2\nSURFACE FRONT UNIT mm\nPIECE A\nCUT 1 10\nNOTE 100\nshort body';
  const { result } = parseAll(full);
  const truncated = result.diagnostics.find((diagnostic) => diagnostic.code === 'note.truncated');
  assert.ok(truncated, 'expected note.truncated');
  const bodyStart = Buffer.byteLength(full) - 'short body'.length;
  assert.equal(truncated!.context.expectedBodyEnd, bodyStart + 100);
  assert.equal(truncated!.range.start, Buffer.byteLength(full));
  assert.equal(truncated!.range.end, bodyStart + 100);
  assert.equal(truncated!.confirmedThrough, bodyStart);
  assert.ok(truncated!.relatedRange);
  assert.equal(truncated!.relatedRange!.end, bodyStart);
  const noteEnd = result.events.find((event) => event.type === 'noteEnd');
  assert.ok(noteEnd && noteEnd.type === 'noteEnd');
  assert.equal(noteEnd.truncated, true);
  assert.equal(noteEnd.byteEnd, Buffer.byteLength(full));
  assert.equal(noteEnd.text, undefined);
  // The cut line before the note stays confirmed and counted.
  assert.equal(result.summary.counters.cutLines, 1);
  assert.equal(result.summary.lastCutLine?.segmentId, 1);
});

test('a note header that announces more bytes than sent does not swallow later chunks', () => {
  // The note is 40 bytes long but the sender accidentally advertises 100.
  const parser = new CutListParser();
  parser.push(bytesOf('CUTLIST v2\nSURFACE FRONT UNIT mm\nPIECE A\nCUT 1 10\nNOTE 100\nENDPIECE\nENDSURFACE\nEND\n'));
  const result = parser.end();
  assert.equal(result.summary.counters.cutLines, 1);
  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === 'note.truncated'));
});

test('a bad segment number does not poison the following cut lines', () => {
  const text = [
    'CUTLIST v2',
    'SURFACE FRONT UNIT mm',
    'PIECE A',
    'CUT 1 10',
    'CUT 2x 20',
    'CUT 3 30',
    'ENDPIECE',
    'ENDSURFACE',
    'END',
    '',
  ].join('\n');
  const { events, result } = parseAll(text);
  assert.deepEqual(cutSegments(events), ['FRONT/1/A#1=10mm', 'FRONT/1/A#3=30mm']);
  assert.equal(result.firstInconsistency?.code, 'cut.badSegment');
  assert.equal(result.firstInconsistency?.range.start, text.indexOf('2x'));
  assert.equal(result.firstInconsistency?.range.end, text.indexOf('2x') + 2);
});

test('the same data corrupted at different split points yields identical diagnostics', () => {
  const text = [
    'CUTLIST v2',
    'SURFACE FRONT UNIT mm',
    'PIECE A',
    'CUT 1 10',
    'CUT two 20',
    'CUT 3 30',
    'BROKEN',
    'CUT 4 40',
    'ENDPIECE',
    'SURFACE BACK UNIT mm',
    'PIECE B',
    'CUT 1 50',
    'ENDPIECE',
    'END',
    '',
  ].join('\n');
  const bytes = bytesOf(text);
  const reference = JSON.stringify(parseAll(text).result.diagnostics);
  for (let cutAt = 0; cutAt <= bytes.length; cutAt += 7) {
    const parser = new CutListParser();
    parser.push(bytes.subarray(0, cutAt));
    parser.push(bytes.subarray(cutAt));
    const result = parser.end();
    assert.equal(JSON.stringify(result.diagnostics), reference, `split at ${cutAt}`);
  }
});

test('content after END is flagged without disturbing the parsed document', () => {
  const text = 'CUTLIST v2\nSURFACE FRONT UNIT mm\nPIECE A\nCUT 1 10\nENDPIECE\nENDSURFACE\nEND\nCUT 2 20\n';
  const { events, result } = parseAll(text);
  assert.deepEqual(cutSegments(events), ['FRONT/1/A#1=10mm']);
  assert.equal(result.firstInconsistency?.code, 'document.afterEnd');
  assert.equal(result.summary.documentEnded, true);
});

test('an unterminated final line is still parsed', () => {
  const text = 'CUTLIST v2\nSURFACE FRONT UNIT mm\nPIECE A\nCUT 1 10\nENDPIECE\nENDSURFACE\nEND';
  const { result } = parseAll(text);
  assert.equal(result.summary.counters.cutLines, 1);
  assert.equal(result.summary.documentEnded, true);
  assert.equal(result.firstInconsistency, null);
});
