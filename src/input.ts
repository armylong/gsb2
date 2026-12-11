/**
 * Resumable character cursor with exact source positions.
 *
 * The parser never consumes a character it cannot act on yet. That is the trick
 * behind chunk-split invariance: when one more byte could change the decision
 * (a partial keyword, half a CRLF pair, an unfinished escape), the cursor stays
 * put and the parser is resumed on the next push.
 *
 * Byte offsets remain exact for malformed UTF-8: the decoder reports each byte
 * it replaced, and the cursor attributes the original byte width to the U+FFFD
 * that stands in for it.
 */

import type { InvalidSpan } from './utf8';
import { Pos, utf8ByteLength } from './bytes';

export type { Pos } from './bytes';

const LF = 0x0a;
const CR = 0x0d;

export interface InvalidReport {
  span: InvalidSpan;
  start: Pos;
}

export class Cursor {
  private text = '';
  private pos = 0;
  private offset = 0;
  private line = 1;
  private column = 1;
  private eof = false;
  private spans: InvalidSpan[] = [];
  private spanIndex = 0;

  onInvalid: ((report: InvalidReport) => void) | null = null;

  reset(): void {
    this.text = '';
    this.pos = 0;
    this.offset = 0;
    this.line = 1;
    this.column = 1;
    this.eof = false;
    this.spans = [];
    this.spanIndex = 0;
  }

  append(text: string, invalid: readonly InvalidSpan[]): void {
    if (this.pos > 0) {
      this.text = this.text.slice(this.pos);
      this.pos = 0;
    }
    if (text.length > 0) this.text += text;
    for (const span of invalid) this.spans.push(span);
    this.pruneSpans();
  }

  markEof(): void {
    this.eof = true;
  }

  get isEof(): boolean {
    return this.eof;
  }

  /** No buffered characters left. */
  get atEnd(): boolean {
    return this.pos >= this.text.length;
  }

  /** End of input and buffer drained. */
  get done(): boolean {
    return this.eof && this.pos >= this.text.length;
  }

  get offsetNow(): number {
    return this.offset;
  }

  position(): Pos {
    return { byteOffset: this.offset, line: this.line, column: this.column };
  }

  /** UTF-16 index of the cursor inside the buffered text. */
  get bufferIndex(): number {
    return this.pos;
  }

  /** Number of buffered UTF-16 units from the cursor. */
  get bufferedUnits(): number {
    return this.text.length - this.pos;
  }

  /** Remaining buffered text (copy). Prefer the scanning helpers when hot. */
  tail(): string {
    return this.pos === 0 ? this.text : this.text.slice(this.pos);
  }

  peek(k = 0): string | null {
    let index = this.pos;
    for (let n = 0; n < k; n++) {
      if (index >= this.text.length) return null;
      index += (this.text.codePointAt(index) as number) > 0xffff ? 2 : 1;
    }
    if (index >= this.text.length) return null;
    return String.fromCodePoint(this.text.codePointAt(index) as number);
  }

  peekCodePoint(k = 0): number {
    let index = this.pos;
    for (let n = 0; n < k; n++) {
      if (index >= this.text.length) return -1;
      index += (this.text.codePointAt(index) as number) > 0xffff ? 2 : 1;
    }
    if (index >= this.text.length) return -1;
    return this.text.codePointAt(index) as number;
  }

  /**
   * Compare upcoming characters with an ASCII keyword. 'partial' means the
   * buffer ran out while still matching; wait for more input unless EOF.
   */
  startsWith(keyword: string): 'yes' | 'no' | 'partial' {
    const available = this.text.length - this.pos;
    const compare = Math.min(available, keyword.length);
    for (let i = 0; i < compare; i++) {
      if (this.text[this.pos + i] !== keyword[i]) return 'no';
    }
    if (available >= keyword.length) return 'yes';
    return this.eof ? 'no' : 'partial';
  }

  /**
   * Line terminator at the cursor:
   * 1 = LF, 2 = CRLF, 0 = none, -1 = CR at a chunk end that may pair later.
   * A lone CR at EOF counts as a terminator.
   */
  lineBreak(): 0 | 1 | 2 | -1 {
    const index = this.pos;
    if (index >= this.text.length) return 0;
    const code = this.text.charCodeAt(index);
    if (code === LF) return 1;
    if (code !== CR) return 0;
    if (index + 1 < this.text.length) {
      return this.text.charCodeAt(index + 1) === LF ? 2 : 0;
    }
    return this.eof ? 1 : -1;
  }

  /** Consume a line terminator when one is fully available. */
  consumeLineBreak(): boolean {
    const kind = this.lineBreak();
    if (kind === 1) {
      this.consumeUnits(1);
      return true;
    }
    if (kind === 2) {
      this.consumeUnits(2);
      return true;
    }
    return false;
  }

  /**
   * Relative UTF-16 index of the first line terminator, or -1.
   *
   * LF always ends a line. CR ends a line only when followed by LF, or when it
   * is the final character at end of input. A lone CR is ordinary content, and
   * a CR at the end of a chunk is undecided: -1 tells the caller to wait, so a
   * CRLF split across two pushes still behaves as one line break.
   */
  findLineBreak(from = 0): number {
    const base = this.pos + from;
    for (let i = base; i < this.text.length; i++) {
      const code = this.text.charCodeAt(i);
      if (code === LF) return i - this.pos;
      if (code !== CR) continue;
      if (i + 1 < this.text.length) {
        if (this.text.charCodeAt(i + 1) === LF) return i - this.pos;
        continue;
      }
      return this.eof ? i - this.pos : -1;
    }
    return -1;
  }

  /** True when the last buffered character is a CR whose role is undecided. */
  get trailingCRUndecided(): boolean {
    return (
      !this.eof &&
      this.text.length > this.pos &&
      this.text.charCodeAt(this.text.length - 1) === CR
    );
  }

  /** True when the cursor sits on a bare CR that is ordinary content. */
  loneCR(): boolean {
    if (this.text.charCodeAt(this.pos) !== CR) return false;
    if (this.pos + 1 >= this.text.length) return false;
    return this.text.charCodeAt(this.pos + 1) !== LF;
  }

  /** Consume `count` UTF-16 units; callers stay on code point boundaries. */
  consumeUnits(count: number): number {
    return this.consumeTo(this.pos + count);
  }

  consumeChars(count = 1): number {
    let index = this.pos;
    for (let i = 0; i < count && index < this.text.length; i++) {
      index += (this.text.codePointAt(index) as number) > 0xffff ? 2 : 1;
    }
    return this.consumeTo(index);
  }

  consumeOne(): { text: string; bytes: number } {
    if (this.pos >= this.text.length) return { text: '', bytes: 0 };
    const cp = this.text.codePointAt(this.pos) as number;
    const units = cp > 0xffff ? 2 : 1;
    const startOffset = this.offset;
    const startPos = this.pos;
    this.consumeTo(this.pos + units);
    return { text: this.text.slice(startPos, startPos + units), bytes: this.offset - startOffset };
  }

  /** Consume up to an absolute UTF-16 index into the buffer. */
  consumeTo(target: number): number {
    const end = Math.min(Math.max(target, this.pos), this.text.length);
    if (end === this.pos) return 0;
    const startOffset = this.offset;
    const nextSpan = this.spans[this.spanIndex];
    const slice = this.text.slice(this.pos, end);
    if (!nextSpan || nextSpan.byteOffset >= startOffset + utf8ByteLength(slice)) {
      this.consumePlainInPlace(end);
      return this.offset - startOffset;
    }
    let o = this.offset;
    let line = this.line;
    let column = this.column;
    for (let i = this.pos; i < end; ) {
      const cp = this.text.codePointAt(i) as number;
      const units = cp > 0xffff ? 2 : 1;
      const span = this.spans[this.spanIndex];
      let length: number;
      if (span && span.byteOffset === o) {
        length = span.byteLength;
        this.spanIndex += 1;
        if (this.onInvalid) {
          this.onInvalid({ span, start: { byteOffset: o, line, column } });
        }
      } else {
        length = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
      }
      o += length;
      if (cp === LF) {
        line += 1;
        column = 1;
      } else {
        column += 1;
      }
      i += units;
    }
    this.pos = end;
    this.offset = o;
    this.line = line;
    this.column = column;
    return o - startOffset;
  }

  /**
   * Advance over text[pos, end) without allocating a substring. This is the
   * hot path for every literal run, so it scans the buffer in place.
   */
  private consumePlainInPlace(end: number): void {
    const start = this.pos;
    let bytes = 0;
    let newlines = 0;
    let lastNewline = -1;
    for (let i = start; i < end; i++) {
      const code = this.text.charCodeAt(i);
      if (code < 0x80) {
        bytes += 1;
        if (code === 0x0a) {
          newlines++;
          lastNewline = i;
        }
      } else if (code < 0x800) {
        bytes += 2;
      } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < end) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    }
    this.pos = end;
    this.offset += bytes;
    if (newlines === 0) {
      let cps = 0;
      for (let i = start; i < end; i++) {
        if (this.text.charCodeAt(i) >= 0xd800 && this.text.charCodeAt(i) <= 0xdbff) i++;
        cps++;
      }
      this.column += cps;
    } else {
      this.line += newlines;
      let cps = 0;
      for (let i = lastNewline + 1; i < end; i++) {
        if (this.text.charCodeAt(i) >= 0xd800 && this.text.charCodeAt(i) <= 0xdbff) i++;
        cps++;
      }
      this.column = cps + 1;
    }
  }

  private pruneSpans(): void {
    while (this.spanIndex < this.spans.length) {
      const span = this.spans[this.spanIndex] as InvalidSpan;
      if (span.byteOffset < this.offset) this.spanIndex += 1;
      else break;
    }
  }
}
