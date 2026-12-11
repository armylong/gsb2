/**
 * Character classification and escape decoding.
 *
 * The format is line oriented: a value never contains a raw line break except
 * a heredoc body, which is scanned line by line. Everything >= U+0080 counts
 * as ordinary content (CJK, emoji, ...), so multi-byte text needs no special
 * handling beyond byte accounting.
 */

const BACKSLASH = 0x5c;
const LF = 0x0a;
const CR = 0x0d;

/** Characters that end an unquoted token. */
export function isBareDelimiter(code: number, stopAtNewline: boolean): boolean {
  if (code === 0x20 || code === 0x09) return true;
  if (stopAtNewline && (code === LF || code === CR)) return true;
  switch (code) {
    case 0x22: // "
    case 0x27: // '
    case 0x60: // `
    case 0x3d: // =
    case 0x23: // #
    case 0x40: // @
    case BACKSLASH:
      return true;
    default:
      return false;
  }
}

export function isSpace(code: number): boolean {
  return code === 0x20 || code === 0x09;
}

export interface EscapeResult {
  /** Source text of the escape (including the backslash). */
  raw: string;
  /** Decoded text. */
  value: string;
  /** True when the escape is not recognized and was kept verbatim. */
  bad: boolean;
}

/**
 * Read the escape sequence starting at `text[0] === '\\'`.
 * Returns null when the buffer ends before the escape can be decided (the
 * caller must wait for more bytes unless at end of input, in which case the
 * caller reports the truncation).
 */
export function readEscape(text: string, eof: boolean): EscapeResult | null {
  if (text.length < 2) {
    return eof ? { raw: '\\', value: '\\', bad: true } : null;
  }
  const ch = text[1] as string;
  switch (ch) {
    case 'n':
      return { raw: '\\n', value: '\n', bad: false };
    case 'r':
      return { raw: '\\r', value: '\r', bad: false };
    case 't':
      return { raw: '\\t', value: '\t', bad: false };
    case '0':
      return { raw: '\\0', value: '\0', bad: false };
    case '\\':
    case '"':
    case "'":
    case '`':
    case '/':
      return { raw: `\\${ch}`, value: ch, bad: false };
    case 'u':
      return readUnicodeEscape(text, eof);
    case 'x': {
      if (text.length < 4) {
        return eof ? { raw: text.slice(0, 4), value: text.slice(0, 4), bad: true } : null;
      }
      const hex = text.slice(2, 4);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
        return { raw: '\\x', value: '\\x', bad: true };
      }
      return { raw: text.slice(0, 4), value: String.fromCharCode(parseInt(hex, 16)), bad: false };
    }
    default:
      return { raw: `\\${ch}`, value: `\\${ch}`, bad: true };
  }
}

function readUnicodeEscape(text: string, eof: boolean): EscapeResult | null {
  if (text.length < 3) return eof ? { raw: text, value: text, bad: true } : null;
  if (text[2] === '{') {
    const close = text.indexOf('}', 3);
    if (close === -1) {
      return eof ? { raw: '\\u', value: '\\u', bad: true } : null;
    }
    const hex = text.slice(3, close);
    if (close - 3 > 6 || hex.length === 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
      return { raw: '\\u', value: '\\u', bad: true };
    }
    const cp = parseInt(hex, 16);
    if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
      return { raw: '\\u', value: '\\u', bad: true };
    }
    return { raw: text.slice(0, close + 1), value: String.fromCodePoint(cp), bad: false };
  }
  if (text.length < 6) {
    return eof ? { raw: text.slice(0, 6), value: text.slice(0, 6), bad: true } : null;
  }
  const hex = text.slice(2, 6);
  if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
    return { raw: '\\u', value: '\\u', bad: true };
  }
  const unit = parseInt(hex, 16);
  // A surrogate pair written as two \uXXXX escapes is combined.
  if (unit >= 0xd800 && unit <= 0xdbff) {
    if (text.length < 12) {
      if (!eof) return null;
    } else if (text[6] === '\\' && text[7] === 'u') {
      const lowHex = text.slice(8, 12);
      if (/^[0-9a-fA-F]{4}$/.test(lowHex)) {
        const low = parseInt(lowHex, 16);
        if (low >= 0xdc00 && low <= 0xdfff) {
          const cp = 0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00);
          return { raw: text.slice(0, 12), value: String.fromCodePoint(cp), bad: false };
        }
      }
    }
  }
  return { raw: text.slice(0, 6), value: String.fromCharCode(unit), bad: false };
}

/** True when `text` (starting at 0) is a prefix of the ASCII `keyword`. */
export function partialKeyword(text: string, keyword: string): boolean {
  const length = Math.min(text.length, keyword.length);
  for (let i = 0; i < length; i++) {
    if (text[i] !== keyword[i]) return false;
  }
  return text.length < keyword.length;
}

/** The keyword `keyword` followed by a token boundary (space, tab, EOL). */
export function keywordAt(text: string, keyword: string): boolean {
  if (!text.startsWith(keyword)) return false;
  const next = text[keyword.length];
  return next === undefined || next === ' ' || next === '\t' || next === '\n' || next === '\r';
}
