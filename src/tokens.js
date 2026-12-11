'use strict';

const SPACE = 32;
const TAB = 9;
const BACKSLASH = 92;

function isSpace(b) {
  return b === SPACE || b === TAB;
}

function skipSpace(bytes, i, end) {
  while (i < end && isSpace(bytes[i])) i++;
  return i;
}

// End offset of the token beginning at `i`. A backslash escapes the next
// byte, so escaped spaces stay inside the token; a trailing lone backslash is
// taken as a literal byte.
function tokenEnd(bytes, i, end) {
  while (i < end) {
    const b = bytes[i];
    if (isSpace(b)) break;
    if (b === BACKSLASH) {
      i += i + 1 < end ? 2 : 1;
      continue;
    }
    i++;
  }
  return i;
}

// True when bytes[s,e) contains an escape sequence.
function hasEscape(bytes, s, e) {
  for (let i = s; i < e; i++) {
    if (bytes[i] === BACKSLASH && i + 1 < e) return true;
  }
  return false;
}

// Copy bytes[s,e) with backslashes removed into dst (dst must be >= e-s).
// Returns bytes written.
function unescapeInto(dst, bytes, s, e) {
  let n = 0;
  for (let i = s; i < e; i++) {
    const b = bytes[i];
    if (b === BACKSLASH && i + 1 < e) {
      dst[n++] = bytes[i + 1];
      i++;
    } else {
      dst[n++] = b;
    }
  }
  return n;
}

// Number of Unicode code points in bytes[s,e). Continuation bytes (10xxxxxx)
// do not start a code point; everything else does. Structural parsing itself
// is ASCII-only, so this also holds for a line whose multibyte text was split
// across chunk boundaries.
function codePointLength(bytes, s, e) {
  let n = 0;
  for (let i = s; i < e; i++) {
    if ((bytes[i] & 0xc0) !== 0x80) n++;
  }
  return n;
}

module.exports = { isSpace, skipSpace, tokenEnd, hasEscape, unescapeInto, codePointLength };
