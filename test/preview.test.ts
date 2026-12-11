import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KilnTrialParser, collect } from '../src/index';
import type { ParseEvent, PreviewSnapshot } from '../src/types';

test('a sample is confirmed only after its line is complete', () => {
  const parser = new KilnTrialParser();
  parser.write('kiln K-1\nsample 0001 1180');
  let preview = parser.preview();
  assert.deepEqual(preview.kilns[0]!.confirmedTemperatures, []);
  assert.equal(preview.inProgress?.kind, 'sample');
  assert.equal(preview.inProgress?.sampleNo, '0001');

  parser.write('\n');
  preview = parser.preview();
  assert.deepEqual(preview.kilns[0]!.confirmedTemperatures, [1180]);
  parser.end();
});

test('the first complete sample is visible before the kiln ends', () => {
  const seen: PreviewSnapshot[] = [];
  const parser = new KilnTrialParser({ onEvent: () => seen.push(parser.preview()) });
  const input = 'kiln K-1\nsample 0001 1180\nsample 0002 1210\nend K-1\n';
  for (const byte of Buffer.from(input)) parser.write(Buffer.from([byte]));
  parser.end();
  const afterFirst = seen[1]!; // after kiln-start and the first sample
  assert.deepEqual(afterFirst.kilns[0]!.confirmedTemperatures, [1180]);
  assert.equal(afterFirst.kilns[0]!.status, 'open');
});

test('preview never exposes a temperature from an unfinished record', () => {
  const parser = new KilnTrialParser();
  parser.write('kiln K-1\nsample 0001 1180\nsample 0002 12');
  const preview = parser.preview();
  assert.deepEqual(preview.kilns[0]!.confirmedTemperatures, [1180]);
  assert.equal(preview.inProgress?.temperature, null);
  assert.equal(preview.inProgress?.sampleNo, '0002');
  parser.end();
});

test('duplicate sample numbers are classified within and across kilns', () => {
  const input = [
    'kiln A',
    'sample 0001 100',
    'sample 0001 101',
    'end A',
    'kiln B',
    'sample 0001 200',
    'end B',
    'kiln C',
    'sample 0001 300',
    'end C',
  ].join('\n');
  const doc = collect(input);
  const [a, b, c] = doc.kilns;
  assert.deepEqual(
    a!.samples.map((s) => [s.duplicate, s.duplicateOfKilnIndex]),
    [
      ['none', null],
      ['same-kiln', 0],
    ],
  );
  assert.deepEqual(
    b!.samples.map((s) => [s.duplicate, s.duplicateOfKilnIndex]),
    [['other-kiln', 0]],
  );
  assert.deepEqual(
    c!.samples.map((s) => [s.duplicate, s.duplicateOfKilnIndex]),
    [['other-kiln', 1]],
  );
});

test('a duplicate in the same kiln still appears as its own record with its own temperature', () => {
  const doc = collect('kiln A\nsample 0001 100\nsample 0001 105\nend A\n');
  const samples = doc.kilns[0]!.samples;
  assert.equal(samples.length, 2);
  assert.deepEqual(samples.map((s) => s.tempC), [100, 105]);
  assert.equal(samples[0]!.index, 0);
  assert.equal(samples[1]!.index, 1);
});

test('a later chunk can only change the record still in progress', () => {
  const confirmed: number[] = [];
  const parser = new KilnTrialParser({
    onEvent: (event) => {
      if (event.type === 'sample') confirmed.push(event.tempC);
    },
  });
  parser.write('kiln K-1\nsample 0001 1180\nsample 0002 12');
  assert.deepEqual(confirmed, [1180]);
  parser.write('10\n');
  assert.deepEqual(confirmed, [1180, 1210]);
  parser.end();
});

test('confirmed temperatures are retained on the kiln-end event', () => {
  const events: ParseEvent[] = [];
  const parser = new KilnTrialParser({ onEvent: (e) => events.push(e) });
  parser.write('kiln K-1\nsample 1 100\nsample 2 200\nend K-1\n');
  parser.end();
  const end = events.find((e) => e.type === 'kiln-end');
  assert.ok(end && end.type === 'kiln-end');
  assert.deepEqual(end.confirmedTemperatures, [100, 200]);
});
