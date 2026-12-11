/** Byte values treated as separators inside a structural line (newline excluded). */
export const TAB = 0x09;
export const LF = 0x0a;
export const VT = 0x0b;
export const FF = 0x0c;
export const CR = 0x0d;
export const SPACE = 0x20;

export function isSpaceByte(byte: number): boolean {
  return byte === SPACE || byte === TAB || byte === CR || byte === VT || byte === FF;
}

/**
 * A token of a structural line. Offsets are relative to the first byte of the
 * line; callers add the line's absolute start when building byte ranges.
 */
export interface RawToken {
  start: number;
  end: number;
}

/** Splits one line (without its trailing newline) into whitespace separated tokens. */
export function scanTokens(line: Uint8Array): RawToken[] {
  const tokens: RawToken[] = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && isSpaceByte(line[i]!)) i += 1;
    if (i >= line.length) break;
    const start = i;
    while (i < line.length && !isSpaceByte(line[i]!)) i += 1;
    tokens.push({ start, end: i });
  }
  return tokens;
}

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const UNSIGNED_INTEGER = /^\d+$/;

export function parseFiniteNumber(text: string): number | null {
  if (!DECIMAL.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

export function parseNonNegativeInteger(text: string): number | null {
  if (!UNSIGNED_INTEGER.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}

export function isAsciiKeyword(text: string, keyword: string): boolean {
  return text.length === keyword.length && text.toUpperCase() === keyword;
}

/** Copies a byte slice into a standalone Uint8Array. */
export function copyBytes(bytes: Uint8Array): Uint8Array {
  return bytes.slice();
}
