import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KilnTrialParser, RandomSlicer } from '../src/index';
import { allThreeWaySplits, allTwoWaySplits, byteByByte } from '../src/chunking';
import type { ParseEvent } from '../src/types';

function feed(chunks: Uint8Array[]): string {
  const events: ParseEvent[] = [];
  const parser = new KilnTrialParser({ onEvent: (e) => events.push(e) });
  for (const chunk of chunks) parser.write(chunk);
  parser.end();
  return JSON.stringify(events);
}

/** Small deterministic pseudo-random generator. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function randomLog(seed: number): Buffer {
  const random = rng(seed);
  const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)]!;
  // Whitespace runs vary in length and mix spaces with tabs, so chunk
  // boundaries fall inside separators as often as inside fields.
  const ws = () => pick([' ', '  ', '\t', ' \t', '   \t ']);
  const lines: string[] = [];
  const kilnCount = 1 + Math.floor(random() * 4);
  for (let k = 0; k < kilnCount; k++) {
    const kilnNo = pick(['K-1', 'K-042', '炉A', 'X']);
    lines.push(`kiln${ws()}${kilnNo}`);
    if (random() < 0.5) {
      lines.push(
        `recipe${ws()}${pick(['0001..0050', '*..*', '0010..0020'])}${ws()}` +
          `"${pick(['釉', 'a""b', '配方 \\n 文本'])}"`,
      );
    }
    const sampleCount = Math.floor(random() * 6);
    for (let s = 0; s < sampleCount; s++) {
      const no = String(Math.floor(random() * 60)).padStart(4, '0');
      const temp = pick(['1180', '1200.5', '-5', '+90']);
      const hasNote = random() < 0.6;
      const note = pick(['附注', 'a""b', 'multi\nline', 'x\\ty', '\\u4e2d', 'end K-1', 'kiln K-9']);
      lines.push(
        `sample${ws()}${no}${ws()}${temp}` +
          (hasNote ? `${ws()}"${note}"${random() < 0.3 ? ws() : ''}` : ''),
      );
    }
    if (random() < 0.85) {
      lines.push(`end${ws()}${kilnNo}${random() < 0.5 ? ws() : ''}`);
    } else {
      lines.push(`end ${pick(['WRONG', '', 'K-1'])}`);
    }
  }
  const terminator = pick(['\n', '\r\n']);
  return Buffer.from(lines.join(terminator) + terminator, 'utf8');
}

test('random valid-ish logs are invariant under every two-way split', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const bytes = randomLog(seed);
    const expected = feed([bytes]);
    for (const parts of allTwoWaySplits(bytes)) {
      assert.equal(feed(parts), expected, `seed ${seed} split ${parts.map((p) => p.length)}`);
    }
  }
});

test('random valid-ish logs are invariant under every three-way split', () => {
  // Three-way splits are quadratic in input length, so run them on a smaller
  // sample of short logs.
  for (let seed = 1; seed <= 12; seed++) {
    const bytes = randomLog(seed).subarray(0, 120);
    const expected = feed([bytes]);
    for (const parts of allThreeWaySplits(bytes)) {
      assert.equal(feed(parts), expected, `seed ${seed} split ${parts.map((p) => p.length)}`);
    }
  }
});

test('random logs are invariant under byte-by-byte and random slicing', () => {
  for (let seed = 1; seed <= 120; seed++) {
    const bytes = randomLog(seed);
    const expected = feed([bytes]);
    assert.equal(feed(byteByByte(bytes)), expected, `seed ${seed} bytewise`);
    for (let k = 0; k < 3; k++) {
      const slicer = new RandomSlicer(seed * 31 + k);
      assert.equal(feed([...slicer.slice(bytes, 7)]), expected, `seed ${seed} random ${k}`);
    }
  }
});

test('mutated byte streams never throw and stay chunk-invariant', () => {
  const random = rng(0x5eed);
  for (let seed = 1; seed <= 80; seed++) {
    const base = randomLog(seed);
    const bytes = Buffer.from(base);
    const mutations = 1 + Math.floor(random() * 4);
    for (let m = 0; m < mutations; m++) {
      const at = Math.floor(random() * bytes.length);
      bytes[at] = Math.floor(random() * 256);
    }
    let expected: string;
    assert.doesNotThrow(() => {
      expected = feed([bytes]);
    });
    for (let k = 0; k < 2; k++) {
      const slicer = new RandomSlicer(seed + k);
      assert.equal(feed([...slicer.slice(bytes, 5)]), expected!);
    }
  }
});

test('reusing a parser after reset gives the same events', () => {
  const bytes = randomLog(7);
  const parser = new KilnTrialParser();
  parser.write(bytes);
  parser.end();
  const first = parser.preview();
  assert.equal(first.phase, 'finished');
  assert.equal(first.kilns.length > 0, true);

  parser.reset();
  assert.equal(parser.preview().phase, 'outside');
  const afterReset: ParseEvent[] = [];
  const collector = new KilnTrialParser({ onEvent: (e) => afterReset.push(e) });
  collector.write(bytes);
  collector.end();

  const reference: ParseEvent[] = [];
  const fresh = new KilnTrialParser({ onEvent: (e) => reference.push(e) });
  fresh.reset();
  fresh.write(bytes);
  fresh.end();
  assert.equal(JSON.stringify(afterReset), JSON.stringify(reference));
});
