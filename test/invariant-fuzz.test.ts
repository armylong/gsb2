import test from 'node:test';
import assert from 'node:assert/strict';
import { AnnotationParser } from '../src/parser';

/**
 * Randomized invariance: for arbitrary byte strings (including invalid UTF-8),
 * every chunking must produce the same event stream.
 *
 * Seeded, so failures are reproducible.
 */

class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0 || 1;
  }

  next(): number {
    let x = this.state;
    x ^= x << 13;
    x >>>= 0;
    x ^= x >> 17;
    x ^= x << 5;
    x >>>= 0;
    this.state = x;
    return x / 0x100000000;
  }

  int(max: number): number {
    return Math.floor(this.next() * max);
  }

  pick<T>(items: readonly T[]): T {
    return items[this.int(items.length)] as T;
  }
}

function signature(bytes: Uint8Array, sizes: number[] | null): string {
  const events: unknown[] = [];
  const parser = new AnnotationParser({ onEvent: (event) => events.push(event) });
  if (sizes === null) {
    parser.write(bytes);
  } else {
    let offset = 0;
    let index = 0;
    while (offset < bytes.length) {
      const size = sizes[index % sizes.length] as number;
      parser.write(bytes.subarray(offset, offset + size));
      offset += size;
      index++;
    }
  }
  parser.end();
  return JSON.stringify(events);
}

function randomDocument(rng: Rng): Buffer {
  const ids = ['A', '图1', 'F-2', 'x_y', '様', '😀id'];
  const values = ['"q \\"x\\" 中"', "'s'", 'bare', '<<-T\nline "x"\n##end T\n  T\n'];
  const parts: string[] = [];
  const sections = 1 + rng.int(4);
  for (let s = 0; s < sections; s++) {
    const id = rng.pick(ids);
    parts.push(`##figure ${id}\n`);
    const records = rng.int(5);
    for (let r = 0; r < records; r++) {
      switch (rng.int(4)) {
        case 0:
          parts.push(`${rng.pick(['a', 'b', '标题', 'x y'])} = ${rng.pick(values)}\n`);
          break;
        case 1:
          parts.push(`@ ${rng.pick(['"note"', 'bare', `"##end ${id}"`])}\n`);
          break;
        case 2:
          parts.push(
            `revision ${rng.pick(['r1', 'v2', '版本3'])} ${rng.pick(['', '2026-01-01 '])}: ${rng.pick(['"x"', 'y'])}\n`,
          );
          break;
        default:
          parts.push('# comment\n');
      }
    }
    parts.push(rng.next() < 0.9 ? `##end ${id}\n` : '##end WRONG\n');
  }
  return Buffer.from(parts.join(''), 'utf8');
}

function randomBytes(rng: Rng): Buffer {
  const length = 1 + rng.int(300);
  const bytes = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; i++) {
    const r = rng.next();
    if (r < 0.5) bytes[i] = 0x20 + rng.int(95);
    else if (r < 0.7) {
      bytes[i] = 0xe4 + rng.int(3);
      if (i + 1 < length) bytes[++i] = 0x80 + rng.int(64);
    } else bytes[i] = rng.int(256);
  }
  return bytes;
}

const CHUNK_PATTERNS: number[][] = [[1], [2], [3], [5, 7, 2], [1, 1, 4, 9]];

test('well-formed random documents are chunk-split invariant', () => {
  const rng = new Rng(12345);
  for (let trial = 0; trial < 250; trial++) {
    const doc = randomDocument(rng);
    const whole = signature(doc, null);
    for (const pattern of CHUNK_PATTERNS) {
      assert.equal(
        signature(doc, pattern),
        whole,
        `trial ${trial}, pattern ${pattern.join(',')}: ${JSON.stringify(doc.toString('utf8'))}`,
      );
    }
  }
});

test('arbitrary bytes, including invalid UTF-8, are chunk-split invariant', () => {
  const rng = new Rng(999);
  for (let trial = 0; trial < 500; trial++) {
    const bytes = randomBytes(rng);
    const whole = signature(bytes, null);
    for (const pattern of CHUNK_PATTERNS) {
      assert.equal(
        signature(bytes, pattern),
        whole,
        `trial ${trial}, pattern ${pattern.join(',')}: ${bytes.toString('hex')}`,
      );
    }
  }
});

test('a parser fed every single byte never throws', () => {
  const rng = new Rng(7);
  for (let trial = 0; trial < 100; trial++) {
    const bytes = randomBytes(rng);
    const parser = new AnnotationParser();
    for (let i = 0; i < bytes.length; i++) parser.write(bytes.subarray(i, i + 1));
    parser.end();
  }
});
