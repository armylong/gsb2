/**
 * Chunk-split-invariant UTF-8 decoding.
 *
 * The decoder never throws. An incomplete trailing byte sequence is held back
 * until enough bytes arrive to decide it, so the decoded text (and every
 * parser decision that follows from it) is identical for any byte slicing of
 * the same input.
 *
 * Malformed sequences follow a fixed policy: one U+FFFD per byte that starts
 * a sequence which cannot be completed, so both byte accounting and the
 * reported invalid-utf8 spans are exact.
 */

export interface InvalidSpan {
  /** Absolute byte offset of the first byte that was replaced. */
  byteOffset: number;
  /** Number of source bytes replaced by one U+FFFD. */
  byteLength: number;
}

export interface DecodedChunk {
  text: string;
  invalid: InvalidSpan[];
}

interface SequenceSpec {
  continuations: number;
  firstLow: number;
  firstHigh: number;
}

const EMPTY = new Uint8Array(0);

export class Utf8StreamDecoder {
  private carry: Uint8Array = EMPTY;
  /** Absolute byte offset of the first byte of `carry`. */
  private carryOffset = 0;

  reset(): void {
    this.carry = EMPTY;
    this.carryOffset = 0;
  }

  get pendingBytes(): number {
    return this.carry.length;
  }

  push(bytes: Uint8Array): DecodedChunk {
    const buffer: Uint8Array =
      this.carry.length === 0 ? bytes : concat(this.carry, bytes);
    const cut = safeCut(buffer);
    const body = buffer.subarray(0, cut);

    let text: string;
    const invalid: InvalidSpan[] = [];
    if (isFullyValid(body)) {
      text = decodeValid(body);
    } else {
      text = decodeLenient(body, this.carryOffset, invalid);
    }

    if (cut < buffer.length) {
      this.carry = buffer.slice(cut);
      this.carry = new Uint8Array(this.carry); // detach from caller memory
      this.carryOffset = this.carryOffset + cut;
    } else {
      this.carry = EMPTY;
      this.carryOffset = this.carryOffset + cut;
    }
    return { text, invalid };
  }

  /**
   * Flush held bytes at end of input. An incomplete sequence at EOF yields one
   * U+FFFD per remaining byte, matching the in-stream policy.
   */
  finish(): DecodedChunk {
    if (this.carry.length === 0) return { text: '', invalid: [] };
    const invalid: InvalidSpan[] = [];
    const text = decodeLenient(this.carry, this.carryOffset, invalid);
    this.carry = EMPTY;
    this.carryOffset = 0;
    return { text, invalid };
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function toBuffer(bytes: Uint8Array): Buffer {
  return Buffer.isBuffer(bytes)
    ? (bytes as Buffer)
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function decodeValid(bytes: Uint8Array): string {
  return toBuffer(bytes).toString('utf8');
}

function sequenceFor(b0: number): SequenceSpec | null {
  if (b0 < 0xc2) return null;
  if (b0 < 0xe0) return { continuations: 1, firstLow: 0x80, firstHigh: 0xbf };
  if (b0 === 0xe0) return { continuations: 2, firstLow: 0xa0, firstHigh: 0xbf };
  if (b0 === 0xed) return { continuations: 2, firstLow: 0x80, firstHigh: 0x9f };
  if (b0 < 0xf0) return { continuations: 2, firstLow: 0x80, firstHigh: 0xbf };
  if (b0 === 0xf0) return { continuations: 3, firstLow: 0x90, firstHigh: 0xbf };
  if (b0 === 0xf4) return { continuations: 3, firstLow: 0x80, firstHigh: 0x8f };
  if (b0 < 0xf4) return { continuations: 3, firstLow: 0x80, firstHigh: 0xbf };
  return null;
}

/** Length of the complete sequence starting at `i`, or 0 when invalid. */
function validSequenceLength(buffer: Uint8Array, i: number, end: number): number {
  const b0 = buffer[i] as number;
  if (b0 < 0x80) return 1;
  const spec = sequenceFor(b0);
  if (spec === null) return 0;
  if (i + spec.continuations >= end) return 0;
  for (let k = 1; k <= spec.continuations; k++) {
    const b = buffer[i + k] as number;
    const low = k === 1 ? spec.firstLow : 0x80;
    const high = k === 1 ? spec.firstHigh : 0xbf;
    if (b < low || b > high) return 0;
  }
  return spec.continuations + 1;
}

/**
 * Index at which the byte stream can be decoded without waiting for more
 * bytes: everything after it is a legal prefix of one incomplete sequence.
 */
function safeCut(buffer: Uint8Array): number {
  const end = buffer.length;
  if (end === 0) return 0;
  const last = buffer[end - 1] as number;
  if (last < 0x80) return end;

  // Walk back over at most three continuation bytes to a lead byte.
  let lead = end - 1;
  let steps = 0;
  while (lead >= 0 && (buffer[lead] as number) >= 0x80 && (buffer[lead] as number) <= 0xbf) {
    lead--;
    steps++;
    if (steps > 3) return end;
  }
  if (lead < 0) return end;
  const b0 = buffer[lead] as number;
  const spec = sequenceFor(b0);
  if (spec === null) return end;
  const present = end - lead;
  if (present > spec.continuations) return end;
  // Only hold bytes that are still a legal prefix.
  for (let k = 1; k < present; k++) {
    const b = buffer[lead + k] as number;
    const low = k === 1 ? spec.firstLow : 0x80;
    const high = k === 1 ? spec.firstHigh : 0xbf;
    if (b < low || b > high) return end;
  }
  return lead;
}

function isFullyValid(body: Uint8Array): boolean {
  const end = body.length;
  for (let i = 0; i < end; ) {
    const b0 = body[i] as number;
    if (b0 < 0x80) {
      i++;
      continue;
    }
    const length = validSequenceLength(body, i, end);
    if (length === 0) return false;
    i += length;
  }
  return true;
}

function decodeLenient(body: Uint8Array, base: number, invalid: InvalidSpan[]): string {
  const end = body.length;
  const parts: string[] = [];
  let i = 0;
  while (i < end) {
    const b0 = body[i] as number;
    if (b0 < 0x80) {
      // Fast path: gather a run of ASCII.
      let run = i + 1;
      while (run < end && (body[run] as number) < 0x80) run++;
      parts.push(toBuffer(body.subarray(i, run)).toString('utf8'));
      i = run;
      continue;
    }
    const length = validSequenceLength(body, i, end);
    if (length === 0) {
      parts.push('�');
      invalid.push({ byteOffset: base + i, byteLength: 1 });
      i++;
      continue;
    }
    parts.push(toBuffer(body.subarray(i, i + length)).toString('utf8'));
    i += length;
  }
  return parts.join('');
}

export { isFullyValid as _isFullyValid, decodeLenient as _decodeLenient };
