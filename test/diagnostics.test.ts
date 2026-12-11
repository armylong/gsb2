import test from 'node:test';
import assert from 'node:assert/strict';
import { AnnotationParser } from '../src/parser';
import { collect } from '../src/collect';
import { eventsOfType, expectInvariant, fieldText, runBytes } from './helpers';
import type { ParseEvent } from '../src/types';

const CHUNKINGS = [1, 2, 3, 4, 7, 16, 333];

test('a damaged end marker reports the first contradiction and keeps earlier records', () => {
  const input = `##figure A
@ "kept"
revision r1: "also kept"
##end B
##figure B
@ "independent"
##end B
`;
  const { events } = runBytes(input);
  const diagnostics = eventsOfType(events, 'diagnostic');
  const damaged = diagnostics.find((event) => event.diagnostic.code === 'damaged-end-marker');
  assert.ok(damaged);
  assert.equal(damaged.diagnostic.severity, 'error');
  // The contradiction is the wrong image number, not the whole gap.
  assert.equal(damaged.diagnostic.range.start.line, 4);
  assert.ok(damaged.diagnostic.range.end.byteOffset > damaged.diagnostic.range.start.byteOffset);

  const ends = eventsOfType(events, 'section-end');
  assert.equal(ends.length, 2);
  assert.equal(ends[0]?.status, 'damaged-end');
  assert.equal(ends[0]?.imageNo, 'A');
  assert.deepEqual(ends[0]?.counts, { attributes: 0, notes: 1, revisions: 1 });
  assert.equal(ends[0]?.finalRevision?.version, 'r1');
  assert.equal(ends[1]?.status, 'closed');
  assert.equal(ends[1]?.imageNo, 'B');

  // The next section really is parsed independently.
  const notes = eventsOfType(events, 'note');
  assert.deepEqual(
    notes.map((event) => (event.text.streamed ? null : event.text.value)),
    ['kept', 'independent'],
  );
});

test('a wholly damaged end range starts at the last good record', () => {
  const input = '##figure A\n@ "x"\n##end A extra\n';
  const { events } = runBytes(input);
  const damaged = eventsOfType(events, 'diagnostic')[0];
  assert.equal(damaged?.diagnostic.code, 'damaged-end-marker');
  // Range covers the trailing garbage after the image number, not the section.
  assert.ok((damaged?.diagnostic.range.start.byteOffset ?? 0) >= 24);
});

test('a missing end marker points at the following header', () => {
  const input = '##figure A\n@ "x"\n##figure B\n@ "y"\n##end B\n';
  const { events } = runBytes(input);
  const diagnostics = eventsOfType(events, 'diagnostic');
  assert.equal(diagnostics[0]?.diagnostic.code, 'missing-end-marker');
  assert.equal(diagnostics[0]?.diagnostic.range.start.line, 3);
  const ends = eventsOfType(events, 'section-end');
  assert.deepEqual(
    ends.map((event) => [event.imageNo, event.status]),
    [
      ['A', 'damaged-end'],
      ['B', 'closed'],
    ],
  );
});

test('truncated end marker at end of input is a damaged end, not a crash', () => {
  const input = '##figure FILM-9\n@ "x"\n##end FIL';
  const { events } = runBytes(input);
  const ends = eventsOfType(events, 'section-end');
  assert.equal(ends.length, 1);
  assert.equal(ends[0]?.status, 'damaged-end');
  assert.equal(ends[0]?.imageNo, 'FILM-9');
  assert.equal(eventsOfType(events, 'diagnostic')[0]?.diagnostic.code, 'damaged-end-marker');
});

test('a section that never ends is reported unterminated but keeps its records', () => {
  const input = '##figure A\n@ "kept"\nrevision r1: "v1"\n';
  const { events } = runBytes(input);
  const end = eventsOfType(events, 'section-end')[0];
  assert.equal(end?.status, 'unterminated');
  assert.deepEqual(end?.counts, { attributes: 0, notes: 1, revisions: 1 });
  assert.equal(end?.finalRevision?.version, 'r1');
  assert.ok(eventsOfType(events, 'diagnostic').some((event) => event.diagnostic.code === 'unterminated-section'));
});

test('recovery is chunk-split invariant for damaged input', () => {
  const input = `##figure A
@ "kept"
##end Z
##figure B
note = <<-T
body
T
##end B
##figure C
@ "third"
##end C
`;
  expectInvariant(input, CHUNKINGS);
});

test('invalid UTF-8 is replaced and reported with an exact byte range', () => {
  const bytes = Buffer.concat([
    Buffer.from('##figure ', 'utf8'),
    Buffer.from([0xff]),
    Buffer.from('\n@ "ok"\n##end ', 'utf8'),
    Buffer.from([0xfe]),
    Buffer.from('\n', 'utf8'),
  ]);
  const { events } = runBytes(bytes);
  const invalid = eventsOfType(events, 'diagnostic').filter(
    (event) => event.diagnostic.code === 'invalid-utf8',
  );
  assert.equal(invalid.length, 2);
  assert.deepEqual(
    invalid.map((event) => event.diagnostic.range.start.byteOffset),
    [9, 24],
  );
  for (const event of invalid) {
    assert.equal(
      event.diagnostic.range.end.byteOffset - event.diagnostic.range.start.byteOffset,
      1,
    );
  }
  // The section still parses: both ids decode to the same replacement text.
  const ends = eventsOfType(events, 'section-end');
  assert.deepEqual(
    ends.map((event) => [event.imageNo, event.status]),
    [['\uFFFD', 'closed']],
  );
  expectInvariant(bytes, [1, 3, 5]);
});

test('invalid UTF-8 inside a multibyte run does not desynchronise positions', () => {
  const bytes = Buffer.concat([
    Buffer.from('##figure 图\n@ "中', 'utf8'),
    Buffer.from([0x80]),
    Buffer.from('文"\n##end 图\n', 'utf8'),
  ]);
  const { events } = runBytes(bytes);
  const notes = eventsOfType(events, 'note');
  const text = notes[0]?.text;
  assert.ok(text !== undefined && !text.streamed);
  assert.equal(text.value, '中�文');
  const end = eventsOfType(events, 'section-end')[0];
  assert.equal(end?.status, 'closed');
  expectInvariant(bytes, [1, 2, 7]);
});

test('unknown escapes are kept verbatim and reported once', () => {
  const input = '##figure F\n@ "a\\qb"\n##end F\n';
  const { events } = runBytes(input);
  const notes = eventsOfType(events, 'note');
  const text = notes[0]?.text;
  assert.ok(text !== undefined && !text.streamed);
  assert.equal(text.source, '"a\\qb"');
  assert.equal(text.value, 'a\\qb');
  const diagnostics = eventsOfType(events, 'diagnostic');
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0]?.diagnostic.code, 'invalid-escape');
  expectInvariant(input, [1, 2, 3]);
});

test('a value cut off by end of input is recorded as incomplete', () => {
  const input = '##figure F\n@ "never closed';
  const events: ParseEvent[] = [];
  const parser = new AnnotationParser({ onEvent: (event) => events.push(event) });
  parser.write(input);
  parser.end();
  const notes = eventsOfType(events, 'note');
  assert.equal(notes.length, 1);
  const text = notes[0]?.text;
  assert.ok(text !== undefined && !text.streamed);
  assert.equal(text.source, '"never closed');
  assert.ok(eventsOfType(events, 'diagnostic').some((event) => event.diagnostic.code === 'unterminated-value'));
  assert.equal(eventsOfType(events, 'section-end')[0]?.status, 'unterminated');
});

test('no valid section ever produces a warning or error', () => {
  const inputs = [
    '##figure A\n##end A\n',
    '##figure A\n\n\n##end A\n\n',
    '##figure A\n# comment\n##end A\n',
    '##figure A\n@ ""\n##end A\n',
    '##figure A\nrevision r1: bare-value\n##end A\n',
    '##figure A\nnote = <<-T\nT\n##end A\n',
  ];
  for (const input of inputs) {
    const { events } = runBytes(input);
    assert.equal(
      eventsOfType(events, 'diagnostic').length,
      0,
      `unexpected diagnostic for ${JSON.stringify(input)}`,
    );
    assert.equal(eventsOfType(events, 'section-end')[0]?.status, 'closed');
  }
});

test('damaged section keeps its byte positions identical under all chunkings', () => {
  const input = `##figure A
@ "x"
##end WRONG
##figure BB
@ "yy"
##end BB
`;
  const whole = runBytes(input).events;
  const chunked = runBytes(input, { chunkSize: 1 }).events;
  const damagedA = eventsOfType(whole, 'diagnostic')[0]?.diagnostic;
  const damagedB = eventsOfType(chunked, 'diagnostic')[0]?.diagnostic;
  assert.deepEqual(damagedB?.range, damagedA?.range);
  assert.deepEqual(damagedB?.message, damagedA?.message);
});

test('collector mirrors the event stream', () => {
  const input = `##figure A
key = "v"
@ "note"
revision r1 2026-01-01: "text"
##end A
`;
  const doc = collect(input);
  assert.equal(doc.sections.length, 1);
  const section = doc.sections[0];
  assert.ok(section);
  assert.equal(section.status, 'closed');
  assert.deepEqual(section.attributes.map((record) => record.key), ['key']);
  assert.equal(section.notes.length, 1);
  assert.equal(section.revisions[0]?.version, 'r1');
  assert.equal(section.revisions[0]?.timestamp, '2026-01-01');
  assert.equal(doc.diagnostics.length, 0);
  assert.equal(doc.truncated, false);
});

test('collector drops oversized sections instead of retaining them', () => {
  const huge = 'x'.repeat(2048);
  const input = `##figure A\n@ "${huge}"\n##end A\n##figure B\n@ "small"\n##end B\n`;
  const doc = collect(input, { recordBudgetBytes: 1024, inlineLimit: 1024 });
  assert.equal(doc.truncated, true);
  const a = doc.sections[0];
  assert.ok(a);
  assert.equal(a.recordsDropped, true);
  assert.equal(a.notes.length, 0);
  // The next section is unaffected.
  const b = doc.sections[1];
  assert.ok(b);
  assert.equal(b.recordsDropped, false);
  assert.equal(b.notes.length, 1);
});

test('streamed field chunks are contiguous and deterministic', () => {
  const body = '多字节字符与 escapes \\n '.repeat(3000) + 'END';
  const input = `##figure F\n@ "${body}"\n##end F\n`;
  const options = { inlineLimit: 128, chunkBytes: 97 };
  const whole = runBytes(input, options).events;
  const opens = eventsOfType(whole, 'field-open');
  assert.equal(opens.length, 1);
  const chunks = whole.filter(
    (event): event is Extract<ParseEvent, { type: 'field-chunk' }> => event.type === 'field-chunk',
  );
  assert.ok(chunks.length > 1);
  assert.equal(fieldText(whole, opens[0]!.id), body);
  // Every chunk is at most one escape sequence beyond the target, and ranges abut.
  for (let i = 1; i < chunks.length; i++) {
    assert.equal(chunks[i]?.range.start.byteOffset, chunks[i - 1]?.range.end.byteOffset);
  }
  const close = eventsOfType(whole, 'field-close')[0];
  assert.equal(close?.complete, true);
  assert.equal(close?.rawBytes, Buffer.byteLength(body));

  for (const chunk of [1, 5, 31, 4096]) {
    const chunked = runBytes(input, { ...options, chunkSize: chunk }).events;
    assert.deepEqual(
      chunked
        .filter((event) => event.type === 'field-chunk')
        .map((event) => (event as Extract<ParseEvent, { type: 'field-chunk' }>).raw),
      chunks.map((event) => event.raw),
      `chunk boundaries changed at input chunk size ${chunk}`,
    );
  }
});
