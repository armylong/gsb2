import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KilnTrialParser, collect } from '../src/index';

const BASIC = [
  'kiln K-0912',
  'recipe 0001..0050 "透明釉 12%"',
  'sample 0001 1180 "升温偏快，保温延长"',
  'sample 0002 1210',
  'end K-0912',
  'kiln K-0913',
  'sample 0001 1100',
  'end K-0913',
  '',
].join('\n');

test('parses kiln number, sample numbers with leading zeros, temperatures and notes', () => {
  const doc = collect(BASIC);
  assert.equal(doc.kilns.length, 2);

  const first = doc.kilns[0]!;
  assert.equal(first.kilnNo, 'K-0912');
  assert.equal(first.status, 'ok');
  assert.equal(first.recipes.length, 1);
  assert.deepEqual(first.recipes[0]!.effective, {
    from: '0001',
    to: '0050',
    fromValue: 1,
    toValue: 50,
  });
  assert.deepEqual(
    first.recipes[0]!.body,
    { streamed: false, kind: 'recipe-body', raw: '透明釉 12%', value: '透明釉 12%', rawBytes: 13 },
  );

  assert.equal(first.samples.length, 2);
  const sample = first.samples[0]!;
  assert.equal(sample.sampleNo, '0001');
  assert.equal(sample.sampleValue, 1);
  assert.equal(sample.tempC, 1180);
  assert.equal(sample.tempRaw, '1180');
  assert.deepEqual(sample.recipes, [0]);
  assert.equal(sample.note.streamed, false);
  assert.equal(sample.note.streamed ? '' : sample.note.value, '升温偏快，保温延长');

  const bare = first.samples[1]!;
  assert.equal(bare.note.streamed, false);
  assert.equal(bare.note.streamed ? '' : bare.note.value, '');
  assert.deepEqual(first.confirmedTemperatures, [1180, 1210]);
});

test('each record reports its exact source text and half-open byte range', () => {
  const events: import('../src/types').ParseEvent[] = [];
  const parser = new KilnTrialParser({ onEvent: (e) => events.push(e) });
  parser.write(BASIC);
  parser.end();

  const bytes = Buffer.from(BASIC, 'utf8');
  for (const event of events) {
    if (event.type !== 'sample' && event.type !== 'recipe' && event.type !== 'kiln-start') continue;
    const raw = event.raw;
    assert.ok(raw !== null, `${event.type} should carry raw text`);
    const { start, end } = event.range;
    assert.equal(start.byteOffset >= 0 && end.byteOffset > start.byteOffset, true);
    assert.equal(bytes.subarray(start.byteOffset, end.byteOffset).toString('utf8'), raw);
    if (event.type !== 'kiln-start') {
      assert.equal(end.byteOffset - start.byteOffset, event.rawBytes);
    }
    // Line/column agree with the byte offset.
    const before = bytes.subarray(0, start.byteOffset).toString('utf8');
    const lines = before.split(/\r\n|\n|\r/);
    assert.equal(start.line, lines.length);
    assert.equal(start.column, Buffer.byteLength(lines[lines.length - 1]!) + 1);
  }
});

test('quoted notes keep raw source, decoded value and quote/escape conventions', () => {
  const input = [
    'kiln K-1',
    'sample 1 100 "a""b \\" c\\\\d \\n e"',
    'sample 2 200 "line1',
    'line2"',
    'end K-1',
    '',
  ].join('\n');
  const doc = collect(input);
  const first = doc.kilns[0]!.samples[0]!;
  assert.equal(first.note.streamed, false);
  if (!first.note.streamed) {
    assert.equal(first.note.value, 'a"b " c\\d \n e');
    assert.equal(first.note.raw, 'a""b \\" c\\\\d \\n e');
    assert.equal(first.note.rawBytes, Buffer.byteLength(first.note.raw));
  }
  const second = doc.kilns[0]!.samples[1]!;
  assert.equal(second.note.streamed, false);
  if (!second.note.streamed) {
    assert.equal(second.note.value, 'line1\nline2');
  }
  // The record's own raw text spans the embedded line break.
  assert.equal(second.line, 3);
  assert.equal(second.raw, 'sample 2 200 "line1\nline2"');
});

test('marker-looking text inside a note is data unless it starts a line', () => {
  const input = [
    'kiln K-1',
    'sample 1 100 "note says end K-1 and kiln K-2 inline"',
    'sample 2 200',
    'end K-1',
    '',
  ].join('\n');
  const doc = collect(input);
  assert.equal(doc.kilns.length, 1);
  assert.equal(doc.kilns[0]!.samples.length, 2);
  assert.deepEqual(doc.kilns[0]!.confirmedTemperatures, [100, 200]);
  assert.equal(doc.diagnostics.length, 0);
  const note = doc.kilns[0]!.samples[0]!.note;
  assert.equal(note.streamed ? '' : note.value, 'note says end K-1 and kiln K-2 inline');
});

test('a line-start kiln header inside an unclosed note resumes as an independent kiln', () => {
  const input = [
    'kiln K-1',
    'sample 1 100 "未闭合的附注',
    'kiln K-2',
    'sample 2 200',
    'end K-2',
    '',
  ].join('\n');
  const doc = collect(input);
  assert.deepEqual(
    doc.kilns.map((k) => k.kilnNo),
    ['K-1', 'K-2'],
  );
  assert.equal(doc.kilns[0]!.status, 'damaged');
  assert.equal(doc.kilns[0]!.samples.length, 0);
  assert.equal(doc.kilns[1]!.status, 'ok');
  assert.deepEqual(doc.kilns[1]!.confirmedTemperatures, [200]);
  assert.ok(doc.diagnostics.some((d) => d.code === 'unterminated_note'));
  assert.ok(doc.diagnostics.some((d) => d.code === 'missing_kiln_end'));
});

test('sample numbers are compared numerically, so leading zeros do not split ranges', () => {
  const input = [
    'kiln K-1',
    'recipe 0001..0050 "r"',
    'sample 0007 1',
    'sample 7 2',
    'sample 007 3',
    'sample 0051 4',
    'end K-1',
    '',
  ].join('\n');
  const doc = collect(input);
  const samples = doc.kilns[0]!.samples;
  assert.deepEqual(samples.map((s) => s.recipes), [[0], [0], [0], []]);
  assert.deepEqual(samples.map((s) => s.duplicate), ['none', 'same-kiln', 'same-kiln', 'none']);
});

test('regression: an end marker inside a multiline note does not close the kiln early', () => {
  // The reported symptom: a retransmitted log whose note text contains the
  // recipe/kiln end wording made the following records land in the previous
  // kiln.
  const input = [
    'kiln K-0912',
    'recipe 0001..0050 "透明釉"',
    'sample 0001 1180 "记录里写着',
    'end K-0912',
    '和 recipe 0001..0050 等字样"',
    'sample 0002 1210',
    'sample 0003 1240',
    'end K-0912',
    'kiln K-0913',
    'sample 0001 1100',
    'end K-0913',
    '',
  ].join('\n');
  const doc = collect(input);
  assert.deepEqual(
    doc.kilns.map((k) => [k.kilnNo, k.status, k.confirmedTemperatures]),
    [
      ['K-0912', 'ok', [1180, 1210, 1240]],
      ['K-0913', 'ok', [1100]],
    ],
  );
  assert.equal(doc.diagnostics.length, 0);
  const first = doc.kilns[0]!.samples[0]!;
  assert.equal(first.note.streamed, false);
  if (!first.note.streamed) {
    assert.equal(first.note.value, '记录里写着\nend K-0912\n和 recipe 0001..0050 等字样');
  }
  assert.equal(first.line, 3);
  // The sample range covers the embedded end-marker lines.
  assert.equal(first.raw, 'sample 0001 1180 "记录里写着\nend K-0912\n和 recipe 0001..0050 等字样"');
});

test('record positions are byte offsets even with multibyte text', () => {
  const input = 'kiln 炉一\nsample 0001 1180 "釉"\nend 炉一\n';
  const doc = collect(input);
  const sample = doc.kilns[0]!.samples[0]!;
  assert.equal(sample.range.start.byteOffset, Buffer.byteLength('kiln 炉一\n'));
  assert.equal(sample.range.start.column, 1);
  assert.equal(sample.range.start.line, 2);
  assert.equal(
    sample.range.end.byteOffset - sample.range.start.byteOffset,
    Buffer.byteLength('sample 0001 1180 "釉"'),
  );
});

test('note text at a line start that merely begins with `kiln` stays data', () => {
  const input = [
    'kiln K-1',
    'sample 0001 1180 "工艺记录：',
    'kiln 升温 5 度',
    'kiln K-2 只是文字',
    'end 也不是结束"',
    'sample 0002 1210',
    'end K-1',
    '',
  ].join('\n');
  const doc = collect(input);
  assert.equal(doc.kilns.length, 1);
  assert.equal(doc.kilns[0]!.kilnNo, 'K-1');
  assert.deepEqual(doc.kilns[0]!.confirmedTemperatures, [1180, 1210]);
  assert.equal(doc.diagnostics.length, 0);
  const note = doc.kilns[0]!.samples[0]!.note;
  assert.equal(
    note.streamed ? '' : note.value,
    '工艺记录：\nkiln 升温 5 度\nkiln K-2 只是文字\nend 也不是结束',
  );
});
