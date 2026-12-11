import type { Pos } from './types';

/** 1-based line, 1-based byte column, 0-based byte offset. */
export function startPos(): Pos {
  return { byteOffset: 0, line: 1, column: 1 };
}

/**
 * Advance a position across source bytes. LF and CRLF each start a new line; a
 * lone CR also starts a new line. Columns are 1-based and count bytes, so this
 * is exact even when a run ends in the middle of a UTF-8 sequence.
 */
export function advanceBytes(pos: Pos, bytes: Uint8Array): Pos {
  let { byteOffset, line, column } = pos;
  let i = 0;
  while (i < bytes.length) {
    const byte = bytes[i]!;
    if (byte === 0x0a) {
      byteOffset += 1;
      line += 1;
      column = 1;
      i += 1;
    } else if (byte === 0x0d) {
      if (bytes[i + 1] === 0x0a) {
        byteOffset += 2;
        i += 2;
      } else {
        byteOffset += 1;
        i += 1;
      }
      line += 1;
      column = 1;
    } else {
      byteOffset += 1;
      column += 1;
      i += 1;
    }
  }
  return { byteOffset, line, column };
}

/** Advance a position across arbitrary text, treating CR, LF and CRLF as breaks. */
export function advanceText(pos: Pos, text: string): Pos {
  return advanceBytes(pos, Buffer.from(text, 'utf8'));
}

export function clonePos(p: Pos): Pos {
  return { byteOffset: p.byteOffset, line: p.line, column: p.column };
}

/** The position one byte after `pos`, staying on the same line. */
export function nextColumn(p: Pos): Pos {
  return { byteOffset: p.byteOffset + 1, line: p.line, column: p.column + 1 };
}
