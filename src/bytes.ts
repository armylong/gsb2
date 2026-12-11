/**
 * Byte/column helpers. Byte offsets are always UTF-8 byte offsets; columns
 * count Unicode code points so a multi-byte character advances one column.
 */

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (isHighSurrogate(code) && i + 1 < text.length) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

export function codePointCount(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (isHighSurrogate(text.charCodeAt(i))) i++;
    count++;
  }
  return count;
}

export interface Pos {
  byteOffset: number;
  line: number;
  column: number;
}

/** Advance a position over `text`, which occupied `byteLength` source bytes. */
export function advancePosition(pos: Pos, text: string, byteLength: number): Pos {
  let line = pos.line;
  let column = pos.column;
  let newlines = 0;
  let last = -1;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
    newlines++;
    last = i;
  }
  if (newlines === 0) {
    column += codePointCount(text);
  } else {
    line += newlines;
    column = codePointCount(last + 1 === text.length ? '' : text.slice(last + 1)) + 1;
  }
  return { byteOffset: pos.byteOffset + byteLength, line, column };
}
