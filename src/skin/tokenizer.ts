// CSS tokenizer (a defensive subset of CSS Syntax Level 3).
// Comments are dropped entirely (never joined into identifiers, so `exp/**/ression`
// stays two separate idents and cannot smuggle a property name past the allowlist).
// All escapes are decoded while scanning, so `u\72 l(` and `c\6f lor` produce the
// same token values as their plain spellings.

type RawToken =
  | { t: 'ws'; raw: string }
  | { t: 'ident'; v: string; raw: string }
  | { t: 'function'; v: string; raw: string }
  | { t: 'at'; v: string; raw: string }
  | { t: 'hash'; v: string; raw: string; id: boolean }
  | { t: 'string'; v: string; raw: string }
  | { t: 'url'; v: string; raw: string; bad: boolean }
  | { t: 'number'; v: number; raw: string }
  | { t: 'dimension'; v: number; unit: string; raw: string }
  | { t: 'percentage'; v: number; raw: string }
  | { t: 'delim'; v: string; raw: string }
  | { t: 'colon'; raw: string }
  | { t: 'semicolon'; raw: string }
  | { t: 'comma'; raw: string }
  | { t: '('; raw: string }
  | { t: ')'; raw: string }
  | { t: '{'; raw: string }
  | { t: '}'; raw: string }
  | { t: '['; raw: string }
  | { t: ']'; raw: string }
  | { t: 'cdo' | 'cdc'; raw: string }
  | { t: 'eof'; raw: '' };

export type Token = RawToken & { s?: number; e?: number };

const EOF = '\u0000';

/** CSS "preprocessing" of the input stream (CSS Syntax 3.3). */
export function preprocess(input: string): string {
  return input.replace(/\r\n?|\f/g, '\n').replace(/\u0000/g, '�');
}

function isDigit(c: string): boolean {
  return c >= '0' && c <= '9';
}
function isHex(c: string): boolean {
  return /[0-9a-fA-F]/.test(c);
}
function isNameStart(c: string): boolean {
  if (c === EOF) return false;
  if (/[A-Za-z_]/.test(c)) return true;
  if (c.charCodeAt(0) >= 0x80) return true;
  return false;
}
function isName(c: string): boolean {
  return isNameStart(c) || isDigit(c) || c === '-';
}
function isWs(c: string): boolean {
  return c === ' ' || c === '\n' || c === '\t';
}

export interface TokenizeResult {
  tokens: Token[];
  /** Source text after preprocessing and control-character scrubbing. */
  clean: string;
  /** Number of null bytes / control characters scrubbed before tokenizing. */
  controlChars: number;
}

/** Add source offsets to every token, skipping comments (which emit no tokens). */
function attachOffsets(clean: string, tokens: Token[]): void {
  let cursor = 0;
  for (const tok of tokens) {
    if (tok.t === 'eof') {
      tok.s = clean.length;
      tok.e = clean.length;
      continue;
    }
    while (cursor < clean.length && clean[cursor] === '/' && clean[cursor + 1] === '*') {
      const close = clean.indexOf('*/', cursor + 2);
      cursor = close < 0 ? clean.length : close + 2;
    }
    const raw = tok.raw;
    let found = clean.startsWith(raw, cursor) ? cursor : clean.indexOf(raw, cursor);
    if (found < 0) found = cursor;
    tok.s = found;
    tok.e = found + raw.length;
    cursor = tok.e;
  }
}


export function tokenize(input: string): TokenizeResult {
  const src = preprocess(input);
  const SCRUB_RE = /[\u0000-\u0008\u000B\u000E-\u001F\u007F\u200B-\u200F\u2060-\u2064\uFEFF]/g;
  const controlChars = (src.match(SCRUB_RE) ?? []).length;
  // Per CSS Syntax preprocessing NUL becomes U+FFFD. Other control and
  // zero-width characters are treated the same way instead of being deleted:
  // deleting them could turn `co\x01lor` into `color`, i.e. make a hostile
  // spelling *more* acceptable than the plain one. Replacing them keeps every
  // affected token an invalid identifier/name so it fails the allowlists.
  const clean = src.replace(SCRUB_RE, '\uFFFD');
  const tokens: Token[] = [];
  let i = 0;
  const n = clean.length;
  const at = (k: number): string => (k < 0 || k >= n ? EOF : clean[k]);

  // Consume one CSS escape starting at the backslash index; returns [decoded, nextIndex].
  function consumeEscape(start: number): [string, number] {
    // start points at the backslash
    let j = start + 1;
    if (j >= n) return ['�', j];
    if (at(j) === '\n') return ['', j + 1]; // escaped newline: line continuation
    if (isHex(at(j))) {
      let hex = '';
      while (j < n && hex.length < 6 && isHex(at(j))) hex += at(j++);
      if (isWs(at(j))) j++;
      const cp = parseInt(hex, 16);
      if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return ['�', j];
      return [String.fromCodePoint(cp), j];
    }
    const ch = String.fromCodePoint(clean.codePointAt(j) ?? 0xfffd);
    return [ch, j + ch.length];
  }

  function consumeName(): string {
    let out = '';
    while (i < n) {
      const c = at(i);
      if (isName(c)) {
        out += c;
        i++;
      } else if (c === '\\') {
        const [dec, next] = consumeEscape(i);
        out += dec;
        i = next;
      } else break;
    }
    return out;
  }

  while (i < n) {
    const c = at(i);
    const start = i;
    if (isWs(c)) {
      while (i < n && isWs(at(i))) i++;
      tokens.push({ t: 'ws', raw: clean.slice(start, i) });
      continue;
    }
    if (c === '/' && at(i + 1) === '*') {
      i += 2;
      while (i < n && !(at(i) === '*' && at(i + 1) === '/')) i++;
      if (i < n) i += 2; // unterminated comment swallows everything to EOF
      continue; // comments produce no token at all
    }
    if (c === '"' || c === "'") {
      const quote = c;
      i++;
      let value = '';
      while (i < n) {
        const d = at(i);
        if (d === quote) {
          i++;
          break;
        }
        if (d === '\n') {
          break; // bad string: terminated before the newline
        }
        if (d === '\\') {
          const [dec, next] = consumeEscape(i);
          if (dec === '' && next > i + 1 && at(next - 1) === '\n') {
            i = next; // escaped newline inside string: no character
            continue;
          }
          value += dec;
          i = next;
          continue;
        }
        value += d;
        i++;
      }
      tokens.push({ t: 'string', v: value, raw: clean.slice(start, i) });
      continue;
    }
    if (c === '#') {
      if (isName(at(i + 1)) || at(i + 1) === '\\') {
        i++;
        const name = consumeName();
        tokens.push({ t: 'hash', v: name, raw: clean.slice(start, i), id: true });
      } else {
        i++;
        tokens.push({ t: 'delim', v: '#', raw: '#' });
      }
      continue;
    }
    if (c === '@') {
      if (isNameStart(at(i + 1)) || at(i + 1) === '\\' || (at(i + 1) === '-' && isNameStart(at(i + 2)))) {
        i++;
        const name = consumeName();
        tokens.push({ t: 'at', v: name, raw: clean.slice(start, i) });
      } else {
        i++;
        tokens.push({ t: 'delim', v: '@', raw: '@' });
      }
      continue;
    }
    if (c === ':' || c === ';' || c === ',' || c === '(' || c === ')' || c === '{' || c === '}' || c === '[' || c === ']') {
      i++;
      const map: Record<string, Token> = {
        ':': { t: 'colon', raw: ':' },
        ';': { t: 'semicolon', raw: ';' },
        ',': { t: 'comma', raw: ',' },
        '(': { t: '(', raw: '(' },
        ')': { t: ')', raw: ')' },
        '{': { t: '{', raw: '{' },
        '}': { t: '}', raw: '}' },
        '[': { t: '[', raw: '[' },
        ']': { t: ']', raw: ']' },
      };
      tokens.push(map[c]);
      continue;
    }
    if (c === '<' && clean.slice(i, i + 4) === '<!--') {
      i += 4;
      tokens.push({ t: 'cdo', raw: '<!--' });
      continue;
    }
    if (c === '-' && at(i + 1) === '-' && at(i + 2) === '>') {
      i += 3;
      tokens.push({ t: 'cdc', raw: '-->' });
      continue;
    }
    // number
    if (isDigit(c) || (c === '.' && isDigit(at(i + 1))) || ((c === '+' || c === '-') && (isDigit(at(i + 1)) || (at(i + 1) === '.' && isDigit(at(i + 2)))))) {
      let repr = '';
      if (c === '+' || c === '-') {
        repr += c;
        i++;
      }
      while (isDigit(at(i))) repr += at(i++);
      if (at(i) === '.' && isDigit(at(i + 1))) {
        repr += '.';
        i++;
        while (isDigit(at(i))) repr += at(i++);
      }
      if ((at(i) === 'e' || at(i) === 'E') && (isDigit(at(i + 1)) || ((at(i + 1) === '+' || at(i + 1) === '-') && isDigit(at(i + 2))))) {
        repr += at(i++);
        if (at(i) === '+' || at(i) === '-') repr += at(i++);
        while (isDigit(at(i))) repr += at(i++);
      }
      const num = Number(repr);
      if (at(i) === '%') {
        i++;
        tokens.push({ t: 'percentage', v: num, raw: clean.slice(start, i) });
      } else if (isNameStart(at(i)) || at(i) === '\\' || (at(i) === '-' && (isNameStart(at(i + 1)) || at(i + 1) === '\\'))) {
        const unit = consumeName();
        tokens.push({ t: 'dimension', v: num, unit, raw: clean.slice(start, i) });
      } else {
        tokens.push({ t: 'number', v: num, raw: repr });
      }
      continue;
    }
    // ident / function / url
    if (isNameStart(c) || (c === '-' && (isNameStart(at(i + 1)) || at(i + 1) === '-' || at(i + 1) === '\\')) || c === '\\') {
      const name = consumeName();
      if (at(i) === '(') {
        i++;
        if (name.toLowerCase() === 'url') {
          // Special URL token per spec. Never accepted by the sanitizer.
          while (i < n && isWs(at(i))) i++;
          const q = at(i);
          if (q === '"' || q === "'") {
            // string form: reuse string parsing by re-entering the main loop path
            const quote = q;
            i++;
            let value = '';
            let bad = false;
            while (i < n) {
              const d = at(i);
              if (d === quote) {
                i++;
                break;
              }
              if (d === '\n') {
                bad = true;
                break;
              }
              if (d === '\\') {
                const [dec, next] = consumeEscape(i);
                value += dec;
                i = next;
                continue;
              }
              value += d;
              i++;
            }
            while (i < n && isWs(at(i))) i++;
            let badUrl = bad;
            if (at(i) === ')') i++;
            else badUrl = true;
            tokens.push({ t: 'url', v: value, raw: clean.slice(start, i), bad: badUrl });
          } else {
            let value = '';
            let bad = false;
            while (i < n) {
              const d = at(i);
              if (d === ')') {
                i++;
                break;
              }
              if (isWs(d)) {
                while (i < n && isWs(at(i))) i++;
                if (at(i) === ')') {
                  i++;
                  break;
                }
                bad = true;
                while (i < n && at(i) !== ')') {
                  if (at(i) === '\\') i = consumeEscape(i)[1];
                  else i++;
                }
                if (at(i) === ')') i++;
                break;
              }
              if (d === '"' || d === "'" || d === '(') {
                bad = true;
              }
              if (d === '\\') {
                const [dec, next] = consumeEscape(i);
                value += dec;
                i = next;
                continue;
              }
              value += d;
              i++;
            }
            tokens.push({ t: 'url', v: value, raw: clean.slice(start, i), bad });
          }
          continue;
        }
        tokens.push({ t: 'function', v: name, raw: clean.slice(start, i) });
        continue;
      }
      tokens.push({ t: 'ident', v: name, raw: clean.slice(start, i) });
      continue;
    }
    // anything else (including lone backslash that did not start a name)
    const ch = String.fromCodePoint(clean.codePointAt(i) ?? 0x2f);
    i += ch.length;
    tokens.push({ t: 'delim', v: ch, raw: ch });
  }
  tokens.push({ t: 'eof', raw: '' });
  attachOffsets(clean, tokens);
  return { tokens, clean, controlChars };
}

/** Serialize an identifier safely (CSSOM `serializeIdentifier`). */
export function serializeIdent(value: string): string {
  let out = '';
  for (let k = 0; k < value.length; k++) {
    const c = value[k];
    if (c === '\u0000') {
      out += '�';
    } else if (isDigit(c) && k === 0) {
      out += `\\${c.charCodeAt(0).toString(16)} `;
    } else if (
      isDigit(c) ||
      (/[A-Za-z_-]/.test(c) && c !== '-') ||
      c.charCodeAt(0) >= 0x80
    ) {
      out += c;
    } else if (c === '-') {
      out += k === 0 && value.length === 1 ? '\\-' : '-';
    } else {
      out += `\\${c.charCodeAt(0).toString(16)} `;
    }
  }
  return out;
}

/** Serialize a string token safely. */
export function serializeString(value: string): string {
  let out = '"';
  for (const c of value) {
    const code = c.codePointAt(0) ?? 0;
    if (c === '"' || c === '\\') out += `\\${c}`;
    else if (code < 0x20 || code === 0x7f) out += `\\${code.toString(16)} `;
    else out += c;
  }
  return out + '"';
}

/** Canonical number output (never verbose exponential forms). */
export function serializeNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 1e6) / 1e6;
  return String(rounded);
}
