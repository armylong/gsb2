import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KilnTrialParser, RandomSlicer, byteByByte } from '../src/index';
import type { ParseEvent } from '../src/types';

function eventsFor(chunks: Uint8Array[]): string {
  const events: ParseEvent[] = [];
  const parser = new KilnTrialParser({ onEvent: (e) => events.push(e) });
  for (const chunk of chunks) parser.write(chunk);
  parser.end();
  return JSON.stringify(events);
}

const CORPUS: string[] = [
  [
    'kiln K-0912',
    'recipe 0001..0050 "透明釉 12%"',
    'sample 0001 1180 "升温偏快"',
    'sample 0002 1210',
    'end K-0912',
    '',
  ].join('\n'),
  [
    'kiln K-1',
    'recipe *..* "全范围"',
    'sample 0007 1200.5 "a""b \\" c\\\\d"',
    'end K-1',
    '',
  ].join('\r\n'),
  [
    'kiln A',
    'sample 1 100 "multi',
    'line',
    'note"',
    'end A',
    '',
  ].join('\r\n'),
  // Mixed terminators.
  'kiln M\r\nsample 01 900 "x"\nsample 02 950\r\nend M\n',
  // Damage: bad escape, junk after note, unterminated note, mismatched end.
  'kiln B\nsample 1 100 "bad \\q"\nsample 2 200 "ok" junk\nend B\n',
  'kiln C\nsample 1 100 "never closed\nkiln D\nsample 2 300\nend D\n',
  'kiln E\nsample 1 100\nend F\nkiln G\nsample 1 200\nend G\n',
  'kiln H\nsample 1 100\n',
  // Invalid UTF-8 in a note.
  Buffer.concat([
    Buffer.from('kiln U\nsample 1 100 "ok '),
    Buffer.from([0xff, 0xfe]),
    Buffer.from(' end"\nend U\n'),
  ]).toString('latin1'),
];

test('any two-chunk split produces identical events for every corpus entry', () => {
  for (const input of CORPUS) {
    const bytes = Buffer.from(input, 'latin1');
    const expected = eventsFor([bytes]);
    for (let at = 0; at <= bytes.length; at++) {
      const got = eventsFor([bytes.subarray(0, at), bytes.subarray(at)]);
      assert.equal(got, expected, `split at ${at} of ${JSON.stringify(input.slice(0, 40))}`);
    }
  }
});

test('byte-by-byte feeding produces identical events', () => {
  for (const input of CORPUS) {
    const bytes = Buffer.from(input, 'latin1');
    assert.equal(eventsFor(byteByByte(bytes)), eventsFor([bytes]));
  }
});

test('random chunkings produce identical events', () => {
  for (const input of CORPUS) {
    const bytes = Buffer.from(input, 'latin1');
    const expected = eventsFor([bytes]);
    for (let seed = 1; seed <= 25; seed++) {
      const slicer = new RandomSlicer(seed * 7919);
      assert.equal(eventsFor([...slicer.slice(bytes, 13)]), expected);
    }
  }
});

test('LF and CRLF recordings of the same log yield the same semantic events', () => {
  const canonical = [
    'kiln K-1',
    'recipe 0001..0050 "r"',
    'sample 0001 1180 "n"',
    'sample 0002 1210',
    'end K-1',
    '',
  ];
  const lf = canonical.join('\n');
  const crlf = canonical.join('\r\n');
  const strip = (json: string) =>
    JSON.stringify(
      JSON.parse(json).map((e: ParseEvent) => {
        if (e.type === 'kiln-start' || e.type === 'kiln-end') {
          return { ...e, range: undefined, raw: undefined };
        }
        if (e.type === 'sample' || e.type === 'recipe') {
          return { ...e, range: undefined, raw: undefined };
        }
        return e;
      }),
    );
  assert.equal(strip(eventsFor([Buffer.from(lf)])), strip(eventsFor([Buffer.from(crlf)])));
});

test('escapes, invalid code points and doubled quotes survive every split', () => {
  const cases = [
    'kiln K-1\nsample 1 1 "esc \\u{1F704} \\u4e2d \\uD800 \\q"\nend K-1\n',
    'kiln K-1\nsample 1 1 "x""y"\nsample 2 2 ""\nsample 3 3 """"\nend K-1\n',
    'kiln K-1\nsample 1 1 "a\\u{000041}b\\u{10FFFF}c"\nend K-1\n',
    'kiln K-1\nsample 1 1 "trailing backslash \\',
    'kiln K-1\nsample 1 1 "\\',
  ];
  for (const input of cases) {
    const bytes = Buffer.from(input, 'utf8');
    const expected = eventsFor([bytes]);
    for (let at = 0; at <= bytes.length; at++) {
      assert.equal(
        eventsFor([bytes.subarray(0, at), bytes.subarray(at)]),
        expected,
        `split at ${at} of ${JSON.stringify(input.slice(0, 40))}`,
      );
    }
  }
});
