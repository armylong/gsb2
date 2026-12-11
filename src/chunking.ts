/**
 * Utilities for feeding a stream in controlled pieces, used by the CLI, the
 * benchmarks and the tests.
 */

export function chunkBytes(bytes: Uint8Array, size: number): Uint8Array[] {
  if (size <= 0) throw new Error('chunk size must be positive');
  const chunks: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at += size) {
    chunks.push(bytes.subarray(at, Math.min(bytes.length, at + size)));
  }
  return chunks;
}

/** Deterministic pseudo-random chunk sizes from a small LCG. */
export class RandomSlicer {
  private state: number;

  constructor(seed = 0x2f6e2b1) {
    this.state = seed >>> 0;
  }

  next(max: number): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return (this.state % max) + 1;
  }

  *slice(bytes: Uint8Array, maxChunk = 97): Generator<Uint8Array> {
    let at = 0;
    while (at < bytes.length) {
      const size = this.next(maxChunk);
      yield bytes.subarray(at, Math.min(bytes.length, at + size));
      at += size;
    }
  }
}

/** Feed every byte as its own chunk. */
export function byteByByte(bytes: Uint8Array): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i++) chunks.push(bytes.subarray(i, i + 1));
  return chunks;
}

/** All two-chunk splits of `bytes`, for exhaustive partition checks. */
export function* allTwoWaySplits(bytes: Uint8Array): Generator<Uint8Array[]> {
  for (let at = 0; at <= bytes.length; at++) {
    yield [bytes.subarray(0, at), bytes.subarray(at)];
  }
}

/** All three-chunk splits of a short string, for exhaustive partition checks. */
export function* allThreeWaySplits(bytes: Uint8Array): Generator<Uint8Array[]> {
  const n = bytes.length;
  for (let a = 0; a <= n; a++) {
    for (let b = a; b <= n; b++) {
      yield [bytes.subarray(0, a), bytes.subarray(a, b), bytes.subarray(b)];
    }
  }
}
