/**
 * UTF-8 helpers that work on a byte window without allocating a string per
 * code point for the common ASCII case.
 */

export interface CodePoint {
  text: string;
  /** Number of source bytes consumed. */
  bytes: number;
  /** True when the bytes form a valid UTF-8 sequence. */
  valid: boolean;
}

/** Expected length of a UTF-8 sequence from its first byte, or 0 if invalid. */
export function sequenceLength(first: number): number {
  if (first < 0x80) return 1;
  if (first >= 0xc2 && first <= 0xdf) return 2;
  if (first >= 0xe0 && first <= 0xef) return 3;
  if (first >= 0xf0 && first <= 0xf4) return 4;
  return 0;
}

export function isContinuation(byte: number): boolean {
  return byte >= 0x80 && byte <= 0xbf;
}

/**
 * Decode one code point from `bytes` at `index`. Returns null when the
 * sequence is not fully buffered yet (and no bytes were consumed).
 */
export function decodeAt(bytes: Uint8Array, index: number): CodePoint | null {
  const first = bytes[index];
  if (first === undefined) return null;
  if (first < 0x80) return { text: String.fromCharCode(first), bytes: 1, valid: true };

  const need = sequenceLength(first);
  if (need === 0) return { text: '�', bytes: 1, valid: false };
  if (index + need > bytes.length) return null;

  for (let i = 1; i < need; i++) {
    if (!isContinuation(bytes[index + i]!)) {
      return { text: '�', bytes: 1, valid: false };
    }
  }

  // Reject overlong/surrogate/out-of-range forms.
  let code: number;
  if (need === 2) {
    code = ((first & 0x1f) << 6) | (bytes[index + 1]! & 0x3f);
  } else if (need === 3) {
    code =
      ((first & 0x0f) << 12) |
      ((bytes[index + 1]! & 0x3f) << 6) |
      (bytes[index + 2]! & 0x3f);
    if (code < 0x800 || (code >= 0xd800 && code <= 0xdfff)) {
      return { text: '�', bytes: 1, valid: false };
    }
  } else {
    code =
      ((first & 0x07) << 18) |
      ((bytes[index + 1]! & 0x3f) << 12) |
      ((bytes[index + 2]! & 0x3f) << 6) |
      (bytes[index + 3]! & 0x3f);
    if (code < 0x10000 || code > 0x10ffff) {
      return { text: '�', bytes: 1, valid: false };
    }
  }
  return { text: String.fromCodePoint(code), bytes: need, valid: true };
}

/** UTF-8 byte length of a JS string. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Length of the longest prefix of `bytes` (from `index`, bounded by
 * `maxBytes`) that can be decoded and ends on a code-point boundary. Invalid
 * leading bytes and special bytes are left for the caller.
 */
export function safeRunLength(
  bytes: Uint8Array,
  index: number,
  maxBytes: number,
  isSpecial: (byte: number) => boolean,
): number {
  let end = index;
  const limit = Math.min(bytes.length, index + maxBytes);
  while (end < limit) {
    const first = bytes[end]!;
    if (isSpecial(first)) break;
    if (first < 0x80) {
      end += 1;
      continue;
    }
    const need = sequenceLength(first);
    if (need === 0) break;
    if (end + need > bytes.length) break; // partial tail: wait for more
    if (end + need > limit) break; // would exceed this piece's budget
    let valid = true;
    for (let i = 1; i < need; i++) {
      if (!isContinuation(bytes[end + i]!)) {
        valid = false;
        break;
      }
    }
    if (!valid) break;
    // Reject overlong/surrogate forms by reusing decodeAt.
    if (!decodeAt(bytes, end)!.valid) break;
    end += need;
  }
  return end - index;
}
