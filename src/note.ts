import { utf8ByteLength } from './utf8';

export interface NotePiece {
  /** Decoded text of this piece. */
  text: string;
  /** Exact source text of this piece, escapes and doubled quotes intact. */
  raw: string;
  /** Absolute source offset of the first byte of this piece. */
  start: number;
  /** Absolute source offset just past the last byte of this piece. */
  end: number;
}

export interface NoteCallbacks {
  /** The note outgrew the inline limit; from now on pieces arrive. */
  onOpen: (openOffset: number) => void;
  onChunk: (piece: NotePiece) => void;
  onClose: (status: 'ok' | 'error', rawBytes: number) => void;
}

export interface NoteAccumulatorOptions {
  /** Decoded bytes at which a piece is cut. */
  pieceBytes: number;
  /** Decoded bytes up to which the whole note is kept inline. */
  inlineLimit: number;
  /** Absolute offset of the note's opening quote. */
  openOffset: number;
  callbacks: NoteCallbacks;
}

export interface NoteResult {
  streamed: boolean;
  /** Decoded value; empty when the note was streamed. */
  value: string;
  /** Source bytes between the quotes. */
  rawBytes: number;
}

/**
 * Accumulates one quoted note.
 *
 * Content is cut into pieces at `pieceBytes` decoded bytes, always on a code
 * point boundary, so piece boundaries depend only on the decoded content and
 * never on how the input was chunked. Escapes, doubled quotes and line breaks
 * are atomic and are never split. A note whose decoded size stays at or below
 * `inlineLimit` is returned whole as a value; a larger note is announced with
 * `onOpen`, its buffered pieces and every later piece are handed to
 * `onChunk`, and it is closed with `onClose`.
 */
export class NoteAccumulator {
  private readonly opts: NoteAccumulatorOptions;
  private buffered: NotePiece[] = [];
  private text = '';
  private raw = '';
  private textBytes = 0;
  private pieceStart = -1;
  private pieceEnd = -1;
  private decodedTotal = 0;
  private streamed = false;
  private opened = false;
  private closed = false;
  private rawBytes = 0;

  constructor(opts: NoteAccumulatorOptions) {
    this.opts = opts;
  }

  get isStreamed(): boolean {
    return this.streamed;
  }

  /** Add a run of plain decoded text that occupies `sourceBytes` in the source. */
  addPlain(text: string, sourceStart: number, sourceBytes: number): void {
    this.rawBytes += sourceBytes;
    this.decodedTotal += utf8ByteLength(text);
    let rest = text;
    let restStart = sourceStart;
    while (rest.length > 0) {
      const room = this.opts.pieceBytes - this.textBytes;
      if (room <= 0) {
        this.flushPiece();
        continue;
      }
      const cut = cutOnCodePoint(rest, room);
      if (cut === 0) {
        if (this.textBytes > 0) {
          // The next code point does not fit in the remaining room: start a
          // fresh piece so pieces never exceed `pieceBytes`.
          this.flushPiece();
          continue;
        }
        // The piece is empty and one code point is wider than a whole piece:
        // give it its own piece rather than splitting it.
        const width = codePointWidth(rest);
        const head = rest.slice(0, width);
        const bytes = utf8ByteLength(head);
        this.take(head, head, restStart, restStart + bytes);
        restStart += bytes;
        rest = rest.slice(width);
        this.flushPiece();
        continue;
      }
      const head = rest.slice(0, cut);
      const bytes = utf8ByteLength(head);
      this.take(head, head, restStart, restStart + bytes);
      restStart += bytes;
      rest = rest.slice(cut);
      if (this.textBytes >= this.opts.pieceBytes) this.flushPiece();
    }
    this.maybeStream();
  }

  /** Add one atomic decoded item, e.g. an escape, a doubled quote or a line break. */
  addAtom(text: string, raw: string, sourceStart: number, sourceBytes: number): void {
    this.rawBytes += sourceBytes;
    this.decodedTotal += utf8ByteLength(text);
    if (this.textBytes > 0 && this.textBytes + utf8ByteLength(text) > this.opts.pieceBytes) {
      this.flushPiece();
    }
    this.take(text, raw, sourceStart, sourceStart + sourceBytes);
    if (this.textBytes >= this.opts.pieceBytes) this.flushPiece();
    this.maybeStream();
  }

  /**
   * Finish the note. `status` is `error` for a note cut off by end of input or
   * by the start of a new kiln.
   */
  finish(status: 'ok' | 'error', rawBytes = this.rawBytes): NoteResult {
    if (this.textBytes > 0) this.flushPiece();
    if (this.streamed) {
      if (!this.closed) {
        this.closed = true;
        this.opts.callbacks.onClose(status, rawBytes);
      }
      return { streamed: true, value: '', rawBytes };
    }
    let value = '';
    for (const piece of this.buffered) value += piece.text;
    value += this.text;
    this.text = '';
    return { streamed: false, value, rawBytes };
  }

  private take(text: string, raw: string, sourceStart: number, sourceEnd: number): void {
    if (sourceStart >= 0) {
      if (this.pieceStart < 0) this.pieceStart = sourceStart;
      this.pieceEnd = sourceEnd;
    }
    this.text += text;
    this.raw += raw;
    this.textBytes += utf8ByteLength(text);
  }

  private flushPiece(): void {
    if (this.text.length === 0) return;
    const piece: NotePiece = {
      text: this.text,
      raw: this.raw,
      start: this.pieceStart,
      end: this.pieceEnd,
    };
    this.text = '';
    this.raw = '';
    this.textBytes = 0;
    this.pieceStart = -1;
    this.pieceEnd = -1;
    if (this.streamed) this.opts.callbacks.onChunk(piece);
    else this.buffered.push(piece);
  }

  private maybeStream(): void {
    if (this.streamed || this.decodedTotal <= this.opts.inlineLimit) return;
    this.streamed = true;
    if (!this.opened) {
      this.opened = true;
      this.opts.callbacks.onOpen(this.opts.openOffset);
    }
    for (const piece of this.buffered) this.opts.callbacks.onChunk(piece);
    this.buffered = [];
  }
}

/** Number of JS characters of `text` whose UTF-8 encoding fits in `maxBytes`. */
export function cutOnCodePoint(text: string, maxBytes: number): number {
  if (maxBytes <= 0) return 0;
  let bytes = 0;
  let i = 0;
  while (i < text.length) {
    const width = codePointWidth(text.slice(i));
    const size = utf8ByteLength(text.slice(i, i + width));
    if (bytes + size > maxBytes) break;
    bytes += size;
    i += width;
    if (bytes >= maxBytes) break;
  }
  return i;
}

function codePointWidth(text: string): number {
  return (text.codePointAt(0) ?? 0) > 0xffff ? 2 : 1;
}
