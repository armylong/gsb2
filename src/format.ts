/**
 * Format constants and small value parsers for the kiln trial-log format.
 * The grammar itself is documented in FORMAT.md and summarised at the top of
 * parser.ts.
 */

/** Strip a UTF-8 byte-order mark at the very start of the stream. */
export function isBom(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

export function isSpaceOrTab(byte: number): boolean {
  return byte === 0x20 || byte === 0x09;
}

export function isLineBreak(byte: number): boolean {
  return byte === 0x0a || byte === 0x0d;
}

/** Parse an unsigned decimal sample number. Returns null when invalid. */
export function parseSampleNumber(text: string): number | null {
  if (!/^[0-9]+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}

/** Parse a temperature in degrees Celsius. Returns null when invalid. */
export function parseTemperature(text: string): number | null {
  if (!/^[+-]?[0-9]+(?:\.[0-9]+)?$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

export interface RecipeRange {
  /** First sample number as written, leading zeros preserved; `*` if unbounded. */
  from: string;
  /** Last sample number as written, leading zeros preserved; `*` if unbounded. */
  to: string;
  /** Numeric first sample, or null when unbounded. */
  fromValue: number | null;
  /** Numeric last sample, or null when unbounded. */
  toValue: number | null;
}

/** Parse `from..to`, where `*` on either side means unbounded. */
export function parseRecipeRange(raw: string): RecipeRange | null {
  const parts = raw.split('..');
  if (parts.length !== 2) return null;
  const fromText = parts[0]!;
  const toText = parts[1]!;
  const fromValue = fromText === '*' ? null : parseSampleNumber(fromText);
  const toValue = toText === '*' ? null : parseSampleNumber(toText);
  if (fromValue === null && fromText !== '*') return null;
  if (toValue === null && toText !== '*') return null;
  if (fromValue !== null && toValue !== null && fromValue > toValue) return null;
  return { from: fromText, to: toText, fromValue, toValue };
}

/** True when `sample` falls inside a recipe's declared effective range. */
export function recipeCovers(range: RecipeRange, sample: number): boolean {
  if (range.fromValue !== null && sample < range.fromValue) return false;
  if (range.toValue !== null && sample > range.toValue) return false;
  return true;
}
