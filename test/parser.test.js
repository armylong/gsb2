// test/parser.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RehearsalParser } from '../lib/parser.js';

const SOH = '\x01';
const STX = '\x02';
const ETX = '\x03';
const ESC = '\x1b';

function run(stream, opts = {}, cuts = null) {
  const parser = new RehearsalParser(opts);
  const events = [];
  if (cuts === null) {
    events.push(...parser.push(stream));
  } else {
    for (let i = 0; i < stream.length; i += cuts) {
      events.push(...parser.push(stream.subarray(i, i + cuts)));
    }
  }
  events.push(...parser.flush());
  return { events, parser };
}

const sampleLines = [
  '开场前检查：灯光、音响正常',
  SOH + 'CUE 1',
  `导演备注：台词里提到 “${SOH}CUE 9” 只是引用，不要执行`,
  ESC + '[31m' + SOH + 'CUE 2' + ESC + '[0m',
  STX + 'CANCEL 2',
  ETX + 'SCENE 第二幕 幕布升起',
  '多字节测试：café 日本語 🎭🎉',
  SOH + 'CUE 42',
];
const sample = Buffer.from(sampleLines.join('\n') + '\n', 'utf8');

test('classifies notes, cues, cancels and scenes; references inside notes stay text', () => {
  const { events, parser } = run(sample);
  const types = events.map((e) => e.type);

  assert.ok(types.includes('note'));
  assert.deepEqual(
    events.filter((e) => e.type === 'cue').map((e) => e.cue),
    ['1', '2', '42'],
  );
  assert.deepEqual(
    events.filter((e) => e.type === 'cancel').map((e) => e.cue),
    ['2'],
  );
  assert.deepEqual(
    events.filter((e) => e.type === 'scene').map((e) => e.scene),
    ['第二幕 幕布升起'],
  );

  // The note containing an embedded SOH + CUE 9 must be a note, never a cue.
  const refNote = events.find((e) => e.type === 'note' && e.text.includes('CUE 9'));
  assert.ok(refNote, 'embedded cue reference is preserved as a note');
  assert.equal(events.some((e) => e.type === 'cue' && e.cue === '9'), false);
  assert.equal(parser.activeCue, '42');

  // SGR escapes produced separate color events and were stripped from text.
  const cue2 = events.find((e) => e.type === 'cue' && e.cue === '2');
  assert.equal(cue2.text, SOH + 'CUE 2');
  const ansi = events.filter((e) => e.type === 'ansi');
  assert.deepEqual(ansi[0].params, [31]);
  assert.deepEqual(ansi[1].params, [0]);

  // Offsets are absolute, monotonic and point at the real stream bytes.
  for (let i = 1; i < events.length; i++) {
    assert.ok(events[i].offset >= events[i - 1].offset);
  }
});

test('every byte cut point (1..8) and random cuts produce identical events', () => {
  const baseline = run(sample).events;
  for (let cut = 1; cut <= 8; cut++) {
    assert.deepEqual(run(sample, {}, cut).events, baseline, `cut size ${cut}`);
  }
  // Deterministic pseudo-random cuts.
  let seed = 123456789;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let trial = 0; trial < 5; trial++) {
    const parser = new RehearsalParser();
    const events = [];
    let i = 0;
    while (i < sample.length) {
      const step = 1 + Math.floor(rnd() * 37);
      events.push(...parser.push(sample.subarray(i, i + step)));
      i += step;
    }
    events.push(...parser.flush());
    assert.deepEqual(events, baseline, `random trial ${trial}`);
  }
});

test('multi-byte UTF-8 sequence split across chunks decodes correctly', () => {
  const line = '灯光 🎭 就位';
  const stream = Buffer.from(line + '\n', 'utf8');
  for (let cut = 1; cut <= 4; cut++) {
    const { events } = run(stream, {}, cut);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'note');
    assert.equal(events[0].text, line);
  }
});

test('SGR escape split mid-sequence across chunks is still one color event', () => {
  const stream = Buffer.from(ESC + '[1;31m文字' + ESC + '[0m\n', 'utf8');
  for (let cut = 1; cut <= 6; cut++) {
    const { events } = run(stream, {}, cut);
    assert.deepEqual(
      events.map((e) => e.type),
      ['note', 'ansi', 'ansi'],
      `cut ${cut}`,
    );
    assert.equal(events[0].text, '文字');
    assert.deepEqual(events[1].params, [1, 31]);
    assert.deepEqual(events[2].params, [0]);
  }
});

test('CRLF split between CR and LF is handled at any boundary', () => {
  const stream = Buffer.from(`普通行\r\n${SOH}CUE 7\r\n`, 'utf8');
  for (let cut = 1; cut <= 5; cut++) {
    const { events } = run(stream, {}, cut);
    assert.equal(events[0].type, 'note');
    assert.equal(events[0].text, '普通行');
    assert.equal(events[1].type, 'cue');
    assert.equal(events[1].cue, '7');
  }
});

test('canceled cue cannot reactivate from later bytes; activeCue lifecycle', () => {
  const stream = Buffer.from(
    [SOH + 'CUE A', STX + 'CANCEL A', SOH + 'CUE B', STX + 'CANCEL Z', ETX + 'SCENE S'].join('\n') + '\n',
    'utf8',
  );
  const { events, parser } = run(stream);

  // Even when fed one byte at a time, a partial later record can never
  // resurrect A: only complete terminated records emit anything.
  assert.equal(events.filter((e) => e.type === 'cue' && e.cue === 'A').length, 1);
  assert.equal(events.filter((e) => e.type === 'cancel' && e.cue === 'A').length, 1);

  const stepParser = new RehearsalParser();
  const stepEvents = [];
  for (let i = 0; i < stream.length; i++) stepEvents.push(...stepParser.push(stream.subarray(i, i + 1)));
  stepEvents.push(...stepParser.flush());
  assert.deepEqual(stepEvents, events);

  // cancel of an unknown id must not disturb the active cue; scene clears it.
  assert.equal(parser.activeCue, null);
});

test('scene transition is emitted only when the record is complete', () => {
  const full = Buffer.from(ETX + 'SCENE 终场\n', 'utf8');
  assert.equal(run(full).events[0].type, 'scene');

  // No terminating newline -> incomplete tail, no scene event, location given.
  const partial = Buffer.from(ETX + 'SCENE 终场', 'utf8');
  const r = run(partial);
  assert.equal(r.events.some((e) => e.type === 'scene'), false);
  assert.equal(r.events[0].type, 'incomplete');
  assert.equal(r.events[0].offset, 0);
  assert.equal(r.events[0].text, ETX + 'SCENE 终场');
});

test('invalid records are located but earlier confirmed records stay readable', () => {
  const stream = Buffer.from(
    ['第一行备注', SOH + 'CUE', SOH + 'CUE 5', STX + 'cancel 5'].join('\n') + '\n',
    'utf8',
  );
  const { events } = run(stream);
  assert.equal(events[0].type, 'note');
  assert.equal(events[1].type, 'invalid');
  assert.equal(events[1].reason, 'bad-cue');
  assert.ok(events[1].offset >= 0);
  // Parser resynchronized: the next good record still parses.
  assert.equal(events.find((e) => e.type === 'cue')?.cue, '5');
  // Lowercase 'cancel' does not match the record grammar.
  assert.equal(events.at(-1).type, 'invalid');
  assert.equal(events.at(-1).reason, 'bad-cancel');
});

test('malformed and unsupported ANSI sequences are reported, then parsing resumes', () => {
  const stream = Buffer.from(`x${ESC}[31\ny${ESC}[2K\n${SOH}CUE 3\n`, 'utf8');
  const { events } = run(stream);
  assert.equal(events[0].type, 'invalid');
  assert.equal(events[0].reason, 'bad-ansi');
  assert.equal(events[1].type, 'invalid');
  assert.equal(events[1].reason, 'bad-ansi');
  assert.equal(events[2].type, 'cue');
  assert.equal(events[2].cue, '3');
});

test('oversized record is skipped and parsing resyncs at next newline', () => {
  const parser = new RehearsalParser({ maxRecordBytes: 16 });
  const events = [];
  const big = Buffer.alloc(100, 0x61); // 'a' * 100, no newline
  events.push(...parser.push(big.subarray(0, 40)));
  events.push(...parser.push(big.subarray(40)));
  assert.equal(events.length, 0, 'nothing emitted while the oversized record is pending');
  events.push(...parser.push(Buffer.from('\n')));
  assert.equal(events[0].type, 'invalid');
  assert.equal(events[0].reason, 'record-too-long');
  const good = parser.push(Buffer.from(SOH + 'CUE 8\n'));
  assert.equal(good[0].type, 'cue');
  assert.equal(good[0].cue, '8');
});

test('oversized unterminated record at flush is located and prior events survive', () => {
  const parser = new RehearsalParser({ maxRecordBytes: 16 });
  const events = [];
  events.push(...parser.push(Buffer.from(SOH + 'CUE 1\n')));
  events.push(...parser.push(Buffer.alloc(50, 0x62)));
  events.push(...parser.flush());
  assert.equal(events[0].type, 'cue');
  assert.equal(events.at(-1).type, 'invalid');
  assert.equal(events.at(-1).reason, 'record-too-long');
});

test('unrecognized trailing text after valid records is positioned at flush', () => {
  const parser = new RehearsalParser();
  const events = [];
  events.push(...parser.push(Buffer.from(SOH + 'CUE 1\n')));
  events.push(...parser.push(Buffer.from('一段没有换行的杂项文本')));
  events.push(...parser.flush());
  assert.equal(events[0].type, 'cue');
  assert.equal(events[1].type, 'incomplete');
  assert.ok(events[1].offset > 0);
  assert.equal(events[1].text, '一段没有换行的杂项文本');
});

test('empty and color-only lines are ignored; note text is preserved verbatim', () => {
  const stream = Buffer.from(`\n${ESC}[0m\n真实备注\n`, 'utf8');
  const { events } = run(stream);
  assert.deepEqual(
    events.map((e) => e.type),
    ['ansi', 'note'],
  );
  assert.equal(events[1].text, '真实备注');

  // A control byte embedded mid-line, even followed by a valid-looking cue,
  // stays a note and never triggers.
  const embedded = Buffer.from(`导演说 ${SOH}CUE 9 只是台词引用\n`, 'utf8');
  const r = run(embedded);
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].type, 'note');
  assert.equal(r.events[0].text, `导演说 ${SOH}CUE 9 只是台词引用`);
});
