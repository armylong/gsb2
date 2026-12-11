import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collect } from '../src/index';
import type { Diagnostic } from '../src/types';

const byteOffset = (d: Diagnostic) => d.range.start.byteOffset;

test('a bad escape is reported at its own range; the record and later records survive', () => {
  const input = 'kiln A\nsample 0001 100 "bad \\q"\nsample 0002 200\nend A\n';
  const doc = collect(input);
  assert.equal(doc.kilns[0]!.status, 'ok');
  assert.deepEqual(doc.kilns[0]!.confirmedTemperatures, [100, 200]);
  const diag = doc.diagnostics.find((d) => d.code === 'bad_escape');
  assert.ok(diag);
  assert.equal(diag.severity, 'warning');
  assert.equal(input.slice(diag.range.start.byteOffset, diag.range.end.byteOffset), '\\q');
  // The record that holds the escape is not yet confirmed, so the confirmed
  // range stops at the end of the previous record.
  assert.deepEqual(diag.confirmedThrough, { byteOffset: 6, line: 1, column: 7 });
});

test('a malformed sample is skipped and the latest confirmed range is reported', () => {
  const input = 'kiln A\nsample 0001 100\nsample 00x2 200\nsample 0003 300\nend A\n';
  const doc = collect(input);
  assert.deepEqual(doc.kilns[0]!.confirmedTemperatures, [100, 300]);
  const diag = doc.diagnostics.find((d) => d.code === 'bad_sample_number');
  assert.ok(diag);
  assert.equal(byteOffset(diag), input.indexOf('sample 00x2'));
  assert.equal(input.slice(diag.range.start.byteOffset, diag.range.end.byteOffset), 'sample 00x2 200');
  // Nothing after the last confirmed record is taken as confirmed.
  assert.deepEqual(diag.confirmedThrough, { byteOffset: 22, line: 2, column: 16 });
});

test('a missing end line keeps the confirmed samples and starts the next kiln cleanly', () => {
  const input = 'kiln A\nsample 0001 100\nkiln B\nsample 0002 200\nend B\n';
  const doc = collect(input);
  assert.equal(doc.kilns.length, 2);
  const [a, b] = doc.kilns;
  assert.equal(a!.status, 'damaged');
  assert.deepEqual(a!.confirmedTemperatures, [100]);
  assert.equal(b!.status, 'ok');
  assert.deepEqual(b!.confirmedTemperatures, [200]);
  const diag = doc.diagnostics.find((d) => d.code === 'missing_kiln_end')!;
  assert.equal(diag.kilnNo, 'A');
  assert.deepEqual(diag.confirmedThrough, { byteOffset: 22, line: 2, column: 16 });
  assert.equal(diag.range.start.byteOffset, 22);
});

test('an end line naming a different kiln is the earliest undecidable point', () => {
  const input = 'kiln A\nsample 0001 100\nend B\nkiln C\nsample 0002 200\nend C\n';
  const doc = collect(input);
  assert.deepEqual(
    doc.kilns.map((k) => [k.kilnNo, k.status, k.confirmedTemperatures]),
    [
      ['A', 'damaged', [100]],
      ['C', 'ok', [200]],
    ],
  );
  const diag = doc.diagnostics.find((d) => d.code === 'kiln_end_mismatch')!;
  assert.equal(byteOffset(diag), input.indexOf('end B'));
  assert.deepEqual(diag.confirmedThrough, { byteOffset: 22, line: 2, column: 16 });
});

test('an unterminated note at end of input keeps earlier samples and reports the note', () => {
  const input = 'kiln A\nsample 0001 100\nsample 0002 200 "unclosed note';
  const doc = collect(input);
  assert.deepEqual(doc.kilns[0]!.confirmedTemperatures, [100]);
  assert.equal(doc.kilns[0]!.status, 'missing');
  const diag = doc.diagnostics.find((d) => d.code === 'unterminated_note')!;
  assert.equal(byteOffset(diag), input.indexOf('"'));
  assert.equal(input.slice(diag.range.start.byteOffset), '"unclosed note');
  assert.deepEqual(diag.confirmedThrough, { byteOffset: 22, line: 2, column: 16 });
});

test('an unterminated note resumes at the next kiln header line', () => {
  const input = 'kiln A\nsample 0001 100\nsample 0002 200 "oops\nkiln B\nsample 0003 300\nend B\n';
  const doc = collect(input);
  assert.deepEqual(
    doc.kilns.map((k) => [k.kilnNo, k.status, k.confirmedTemperatures]),
    [
      ['A', 'damaged', [100]],
      ['B', 'ok', [300]],
    ],
  );
  const diag = doc.diagnostics.find((d) => d.code === 'unterminated_note')!;
  assert.equal(byteOffset(diag), input.indexOf('"oops'));
  assert.deepEqual(diag.confirmedThrough, { byteOffset: 22, line: 2, column: 16 });
});

test('text after a closing note quote is a warning; the sample is still confirmed', () => {
  const input = 'kiln A\nsample 0001 100 "n" stray\nsample 0002 200\nend A\n';
  const doc = collect(input);
  assert.deepEqual(doc.kilns[0]!.confirmedTemperatures, [100, 200]);
  const diag = doc.diagnostics.find((d) => d.code === 'junk_after_note')!;
  assert.equal(input.slice(diag.range.start.byteOffset, diag.range.end.byteOffset), 'stray');
});

test('a record outside any kiln is rejected and does not break the next kiln', () => {
  const input = 'sample 0001 100\nkiln A\nsample 0002 200\nend A\n';
  const doc = collect(input);
  assert.deepEqual(
    doc.kilns.map((k) => [k.kilnNo, k.status, k.confirmedTemperatures]),
    [['A', 'ok', [200]]],
  );
  assert.ok(doc.diagnostics.some((d) => d.code === 'record_outside_kiln'));
});

test('a bad recipe range is rejected but the kiln and its samples continue', () => {
  const input = 'kiln A\nrecipe 50..1 "backwards"\nsample 0001 100\nend A\n';
  const doc = collect(input);
  assert.equal(doc.kilns[0]!.status, 'ok');
  assert.equal(doc.kilns[0]!.recipes.length, 0);
  assert.deepEqual(doc.kilns[0]!.samples[0]!.recipes, []);
  assert.ok(doc.diagnostics.some((d) => d.code === 'bad_recipe_range'));
});

test('an invalid UTF-8 sequence inside a note is replaced, and positions stay byte-accurate', () => {
  const prefix = Buffer.from('kiln A\nsample 0001 100 "ok ');
  const bad = Buffer.from([0xff, 0xfe]);
  const suffix = Buffer.from(' done"\nsample 0002 200\nend A\n');
  const bytes = Buffer.concat([prefix, bad, suffix]);
  const doc = collect(bytes);
  const sample = doc.kilns[0]!.samples[0]!;
  assert.equal(sample.note.streamed, false);
  assert.equal(sample.note.streamed ? '' : sample.note.value, 'ok \uFFFD\uFFFD done');
  assert.deepEqual(doc.kilns[0]!.confirmedTemperatures, [100, 200]);
  const second = doc.kilns[0]!.samples[1]!;
  // Positions are byte offsets, not character offsets; the replacement of two
  // invalid bytes keeps them aligned with the source.
  assert.equal(second.range.start.byteOffset, prefix.length + bad.length + ' done"\n'.length);
});
