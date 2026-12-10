/** Small helpers shared by the sanitizer modules. No third-party code. */

export const SVG_NS = 'http://www.w3.org/2000/svg';
export const SVG_NAMESPACES = new Set(['http://www.w3.org/2000/svg']);
export const XLINK_NS = 'http://www.w3.org/1999/xlink';

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/**
 * Decode only the five XML entities (plus a couple of harmless HTML ones).
 * Numeric references are decoded; named references outside the whitelist are
 * left visible as text rather than resolved, so a `&xxe;` entity can never
 * expand into markup.
 */
export function decodeEntities(input: string, maxLength = 50000): string {
  if (!input || !input.includes('&')) return input;
  if (input.length > maxLength * 4) return input.replace(/&/g, '&');
  let out = '';
  let i = 0;
  let budget = maxLength;
  while (i < input.length) {
    const amp = input.indexOf('&', i);
    if (amp < 0) {
      out += input.slice(i);
      break;
    }
    out += input.slice(i, amp);
    const semi = input.indexOf(';', amp + 1);
    if (semi < 0 || semi - amp > 32) {
      out += '&';
      i = amp + 1;
      continue;
    }
    const body = input.slice(amp + 1, semi);
    let decoded: string | null = null;
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      if (Number.isFinite(code) && code > 0 && code < 0x110000) decoded = String.fromCodePoint(code);
    } else if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code < 0x110000) decoded = String.fromCodePoint(code);
    } else if (Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, body)) {
      decoded = NAMED_ENTITIES[body];
    }
    if (decoded === null) {
      out += input.slice(amp, semi + 1);
      i = semi + 1;
      continue;
    }
    if (budget < decoded.length) {
      out += '&';
      i = amp + 1;
      continue;
    }
    budget -= decoded.length;
    out += decoded;
    i = semi + 1;
  }
  return out;
}

/** Remove comments and processing instructions before tokenizing. */
export function stripCommentsAndPIs(xml: string): { text: string; hadComment: boolean; hadPI: boolean } {
  let hadComment = false;
  let hadPI = false;
  const text = xml.replace(/<!--([\s\S]*?)-->/g, () => {
    hadComment = true;
    return '';
  }).replace(/<\?([^?]|\?(?!>))*\?>/g, () => {
    hadPI = true;
    return '';
  });
  return { text, hadComment, hadPI };
}

/** A cheap, stable 32-bit string hash used for generating uids. */
export function hashString(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function shortSnippet(value: string, max = 96): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Truncate text on a UTF-8 byte budget without breaking surrogate pairs. */
export function truncateBytes(value: string, maxBytes: number): string {
  if (value.length * 4 <= maxBytes) return value;
  let low = 0;
  let high = value.length;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    let bytes = 0;
    for (let i = 0; i < mid; i++) {
      const code = value.charCodeAt(i);
      bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0xd800 || code > 0xdfff ? 3 : 4;
    }
    if (bytes <= maxBytes) low = mid;
    else high = mid - 1;
  }
  const sliced = value.slice(0, low);
  return sliced.replace(/[\ud800-\udbff]$/, '');
}

/** Collapse whitespace in attribute lists. */
export function normalizeSpace(value: string): string {
  return value.replace(/[\t\n\r ]+/g, ' ').trim();
}

/** Split a token list (space separated) on whitespace. */
export function tokenList(value: string): string[] {
  return normalizeSpace(value).split(' ').filter(Boolean);
}

/** UTF-8 byte length of a string, without allocating an encoder. */
export function utf8Length(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code < 0xd800 || code > 0xdfff) bytes += 3;
    else {
      bytes += 4;
      i++;
    }
  }
  return bytes;
}
