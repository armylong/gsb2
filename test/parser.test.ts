import test from 'node:test';
import assert from 'node:assert/strict';
import { AnnotationParser } from '../src/parser';
import { eventsOfType, expectInvariant, runBytes } from './helpers';

const CHUNKINGS = [1, 2, 3, 5, 7, 13, 64, 1024];

test('parses a basic section into attributes, notes and revisions', () => {
  const input = `##figure FIG-012
title = "冬夜海报"
palette = warm
@ "作者备注：光要更暖"
revision r1 2026-01-02: "初稿"
revision r2 2026-01-04: "调整了光源"
##end FIG-012
`;
  const { events, parser } = runBytes(input);

  const starts = eventsOfType(events, 'section-start');
  assert.equal(starts.length, 1);
  assert.equal(starts[0]?.imageNo, 'FIG-012');

  const attributes = eventsOfType(events, 'attribute');
  assert.deepEqual(
    attributes.map((event) => [event.key, event.text.streamed ? null : event.text.value]),
    [
      ['title', '冬夜海报'],
      ['palette', 'warm'],
    ],
  );

  const notes = eventsOfType(events, 'note');
  assert.equal(notes.length, 1);
  const noteText = notes[0]?.text;
  assert.ok(noteText && !noteText.streamed);
  assert.equal(noteText.value, '作者备注：光要更暖');

  const revisions = eventsOfType(events, 'revision');
  assert.deepEqual(
    revisions.map((event) => [event.version, event.timestamp, event.text.streamed ? null : event.text.value]),
    [
      ['r1', '2026-01-02', '初稿'],
      ['r2', '2026-01-04', '调整了光源'],
    ],
  );

  const end = eventsOfType(events, 'section-end')[0];
  assert.equal(end?.status, 'closed');
  assert.equal(end?.finalRevision?.version, 'r2');
  assert.deepEqual(end?.counts, { attributes: 2, notes: 1, revisions: 2 });

  const preview = parser.preview();
  assert.equal(preview.phase, 'finished');
  assert.equal(preview.closedSections, 1);
  assert.equal(preview.lastClosedSection?.finalRevision?.version, 'r2');
});

test('same input under any byte slicing yields identical events and positions', () => {
  const input = `##figure 插图-7
标题 = "混合 \\"quoted\\" 中文"
@ "##end 插图-7 不是结束"
revision r1: "初稿"
note = <<-EOT
heredoc 里的 ##end 插图-7
EOT
##end 插图-7
`;
  expectInvariant(input, CHUNKINGS);
});

test('quotes, escapes and multibyte text are preserved verbatim in raw', () => {
  const input = `##figure 图1
@ "tab\\there \\u4e2d \\u{1F600} \\\\ \\"q\\""
@ '单引号 \\'转义\\' 结束'
##end 图1
`;
  const { events } = runBytes(input);
  const notes = eventsOfType(events, 'note');
  assert.equal(notes.length, 2);
  const first = notes[0]?.text;
  assert.ok(first !== undefined && !first.streamed);
  assert.equal(first.raw, `tab\\there \\u4e2d \\u{1F600} \\\\ \\"q\\"`);
  assert.equal(first.value, 'tab\there 中 😀 \\ "q"');
  assert.equal(first.source, `"tab\\there \\u4e2d \\u{1F600} \\\\ \\"q\\""`);
  const second = notes[1]?.text;
  assert.ok(second !== undefined && !second.streamed);
  assert.equal(second.raw, `单引号 \\'转义\\' 结束`);
  assert.equal(second.value, `单引号 '转义' 结束`);
});

test('text that looks like an end marker inside a value does not end the section', () => {
  const input = `##figure F
@ "##end F"
flat = ##end
##end F
##figure G
@ "second"
##end G
`;
  const { events } = runBytes(input);
  const ends = eventsOfType(events, 'section-end');
  assert.equal(ends.length, 2);
  assert.equal(ends[0]?.status, 'closed');
  assert.equal(ends[0]?.counts.notes, 1);
  assert.equal(ends[0]?.counts.attributes, 1);
  assert.equal(ends[1]?.imageNo, 'G');
});

test('heredoc bodies keep markers, quotes and blank lines verbatim', () => {
  const body = '第一行 "引号" ##end F\n\n第三行 \\n 字面反斜杠';
  const input = `##figure F
note = <<-NOTE
${body}
NOTE
##end F
`;
  const { events } = runBytes(input);
  const attributes = eventsOfType(events, 'attribute');
  assert.equal(attributes[0]?.key, 'note');
  const text = attributes[0]?.text;
  assert.ok(text !== undefined && !text.streamed);
  assert.equal(text.raw, `${body}\n`);
  assert.equal(text.value, `${body}\n`);
  assert.equal(text.kind, 'heredoc');
  assert.equal(text.heredocTag, 'NOTE');
  assert.equal(text.source, `<<-NOTE\n${body}\nNOTE`);
  const end = eventsOfType(events, 'section-end')[0];
  assert.equal(end?.status, 'closed');
});

test('multiple sections are independent and each reports its own final revision', () => {
  const input = `##figure A
revision r1: "a1"
##end A
##figure B
revision v9 2026-02-02: "b1"
revision v10: "b2"
##end B
`;
  const { events } = runBytes(input);
  const ends = eventsOfType(events, 'section-end');
  assert.deepEqual(
    ends.map((event) => [event.imageNo, event.status, event.finalRevision?.version]),
    [
      ['A', 'closed', 'r1'],
      ['B', 'closed', 'v10'],
    ],
  );
});

test('CRLF input behaves exactly like LF input', () => {
  const lf = '##figure F\n@ "a"\nrevision r1: "b"\n##end F\n';
  const crlf = lf.replace(/\n/g, '\r\n');
  const a = runBytes(lf).events;
  const b = runBytes(crlf).events;
  const strip = (events: ReturnType<typeof runBytes>['events']) =>
    events.map((event) => {
      if (event.type === 'attribute' || event.type === 'note' || event.type === 'revision') {
        return [event.type, event.imageNo, event.text.streamed ? null : event.text.value];
      }
      if (event.type === 'section-end') return ['end', event.imageNo, event.status];
      if (event.type === 'diagnostic') return ['diag', event.diagnostic.code];
      return [event.type];
    });
  assert.deepEqual(strip(b), strip(a));
  assert.equal(b.filter((event) => event.type === 'diagnostic').length, 0);
});

test('a lone CR is content, not a line break', () => {
  const input = '##figure F\n@ a\rb\n##end F\n';
  const { events } = runBytes(input);
  const notes = eventsOfType(events, 'note');
  const crText = notes[0]?.text;
  assert.ok(crText !== undefined && !crText.streamed);
  assert.equal(crText.value, 'a\rb');
  assert.equal(eventsOfType(events, 'diagnostic').length, 0);
  expectInvariant(input, [1, 2, 3]);
});

test('end of input without a trailing newline still closes the section', () => {
  const { events } = runBytes('##figure F\n@ "x"\n##end F');
  const end = eventsOfType(events, 'section-end')[0];
  assert.equal(end?.status, 'closed');
  assert.equal(eventsOfType(events, 'diagnostic').length, 0);
});

test('revision timestamps may contain colons', () => {
  const input = '##figure A\nrevision r1 12:30:00: "x"\nrevision r2 2026-01-02T08:15:00Z: "y"\n##end A\n';
  const { events } = runBytes(input);
  const revisions = eventsOfType(events, 'revision');
  assert.deepEqual(
    revisions.map((event) => [event.version, event.timestamp, event.text.streamed ? null : event.text.value]),
    [
      ['r1', '12:30:00', 'x'],
      ['r2', '2026-01-02T08:15:00Z', 'y'],
    ],
  );
  assert.equal(eventsOfType(events, 'diagnostic').length, 0);
  expectInvariant(input, [1, 3, 7]);
});

test('a header alone at end of input is a section without a newline', () => {
  const { events } = runBytes('##figure 图3 ');
  assert.equal(eventsOfType(events, 'section-start')[0]?.imageNo, '图3');
  assert.equal(eventsOfType(events, 'section-end')[0]?.status, 'unterminated');
});

test('a header with no image number is an error but parsing continues', () => {
  const input = '##figure\n##figure OK\n##end OK\n';
  const { events } = runBytes(input);
  assert.equal(eventsOfType(events, 'diagnostic')[0]?.diagnostic.code, 'malformed-header');
  const ends = eventsOfType(events, 'section-end');
  assert.deepEqual(
    ends.map((event) => [event.imageNo, event.status]),
    [['OK', 'closed']],
  );
});

test('a BOM at the start of input is ignored', () => {
  const input = '﻿##figure F\n##end F\n';
  const { events } = runBytes(input);
  assert.equal(eventsOfType(events, 'section-start').length, 1);
  assert.equal(eventsOfType(events, 'diagnostic').length, 0);
});

test('empty input produces no sections and no errors', () => {
  const { events, parser } = runBytes('');
  assert.equal(events.length, 0);
  assert.equal(parser.preview().phase, 'outside');
});

test('annotation parser is reusable after reset()', () => {
  const parser = new AnnotationParser();
  const first: string[] = [];
  parser.write('##figure A\n##end A\n');
  parser.end();
  assert.equal(parser.preview().closedSections, 1);
  parser.reset();
  parser.write('##figure B\n##end B\n');
  parser.end();
  assert.equal(parser.preview().closedSections, 1);
  assert.equal(parser.preview().lastClosedSection?.imageNo, 'B');
  assert.equal(first.length, 0);
});
