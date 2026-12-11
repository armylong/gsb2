import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CutListParser } from '../src/index.js';
import { bytesOf, normalise } from './fixtures.js';

function parseChunks(chunks: readonly Uint8Array[]) {
  const parser = new CutListParser({ maxStructuralLineBytes: 128 });
  const events = [];
  for (const chunk of chunks) events.push(...parser.push(chunk));
  const result = parser.end();
  return { events: [...events, ...result.events], result };
}

test('a UTF-8 BOM and CRLF line endings are handled', () => {
  const text =
    '﻿CUTLIST v2\r\nSURFACE FRONT PAGE 1 UNIT mm\r\nPIECE A\r\nCUT 1 10\r\nNOTE 3\r\nabc\r\nENDPIECE\r\nENDSURFACE\r\nEND\r\n';
  const { events, result } = parseChunks([bytesOf(text)]);
  assert.equal(result.diagnostics.length, 0);
  assert.equal(result.summary.counters.cutLines, 1);
  const note = events.find((event) => event.type === 'noteEnd');
  assert.ok(note && note.type === 'noteEnd');
  assert.equal(note.text, 'abc');
  assert.equal(events[0]!.type, 'documentStart');
});

test('indented and tab-separated structural lines are accepted', () => {
  const text =
    'CUTLIST v2\n  SURFACE\tFRONT\tUNIT\tmm\n\tPIECE A\n   CUT 1\t10\nENDPIECE\nENDSURFACE\nEND\n';
  const { events, result } = parseChunks([bytesOf(text)]);
  assert.equal(result.diagnostics.length, 0);
  const cut = events.find((event) => event.type === 'cutLine');
  assert.ok(cut && cut.type === 'cutLine');
  assert.equal(cut.cut.value, 10);
  assert.equal(cut.cut.unit, 'mm');
  const raw = text.slice(cut.cut.valueRange.start, cut.cut.valueRange.end);
  assert.equal(raw, '10');
});

test('an over-long structural line is discarded without unbounded buffering', () => {
  const huge = `CUTLIST v2\nSURFACE FRONT UNIT mm\nPIECE A\n${'X'.repeat(4096)}\nCUT 1 10\nENDPIECE\nENDSURFACE\nEND\n`;
  const bytes = bytesOf(huge);
  const parser = new CutListParser({ maxStructuralLineBytes: 128 });
  const events = parser.push(bytes.subarray(0, 100));
  events.push(...parser.push(bytes.subarray(100)));
  const result = parser.end();
  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === 'line.tooLong'));
  // The valid cut after the discarded line still arrives.
  assert.equal(result.summary.counters.cutLines, 1);
  // And no event ever describes the discarded bytes as a record.
  assert.equal(events.filter((event) => event.type === 'cutLine').length, 1);
});

test('random chunkings of a generated document are equivalent', () => {
  let state = 0x9e3779b9;
  const rand = () => {
    state = (state * 1103515245 + 12345) >>> 0;
    return state / 0x100000000;
  };

  const pieces: string[] = [];
  for (let p = 0; p < 12; p += 1) {
    const mirrored = rand() < 0.4;
    const lines = [`PIECE P-${p}${mirrored ? ' MIRROR' : ''}${p % 3 === 0 ? ' UNIT cm' : ''}`];
    const segments = [1, 2, 3, 4, 5];
    const order = mirrored ? [...segments].reverse() : segments;
    for (const segment of order) {
      lines.push(`CUT ${segment} ${(rand() * 500).toFixed(3)}${segment % 2 === 0 ? '' : ' UNIT mm'}`);
    }
    if (rand() < 0.3) {
      const note = `备注 ${p} 🙃\nCUT 99 1\n---\n`;
      const length = Buffer.byteLength(note, 'utf8');
      lines.push(`NOTE ${length}`, note.trimEnd());
    }
    lines.push('ENDPIECE');
    pieces.push(lines.join('\n'));
  }

  const text = `CUTLIST v3\nSURFACE FRONT PAGE 1 UNIT mm\n${pieces.join('\n')}\nENDSURFACE\nSURFACE BACK PAGE 1 UNIT mm\n${pieces.join('\n')}\nENDSURFACE\nEND\n`;
  const bytes = bytesOf(text);
  const reference = normalise(parseChunks([bytes]).events);
  assert.equal(parseChunks([bytes]).result.diagnostics.length, 0);

  for (let trial = 0; trial < 300; trial += 1) {
    const chunks: Uint8Array[] = [];
    let offset = 0;
    while (offset < bytes.length) {
      const size = 1 + Math.floor(rand() * 40);
      chunks.push(bytes.subarray(offset, Math.min(offset + size, bytes.length)));
      offset += size;
    }
    assert.deepEqual(normalise(parseChunks(chunks).events), reference, `trial ${trial}`);
  }
});
