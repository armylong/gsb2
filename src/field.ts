/**
 * Value assembly shared by attributes, notes, and revisions.
 *
 * A field buffers its content as a queue of atomic units: a run of literal
 * characters or one escape sequence. Chunk boundaries come only from the
 * buffered content (the first unit boundary at or beyond `chunkBytes`), never
 * from how the bytes arrived, so streamed chunking is chunk-split invariant.
 *
 * Fields whose content is at most `inlineLimit` bytes are returned inline with
 * both the exact source (escape sequences and delimiters preserved) and the
 * decoded value. Larger fields are streamed: field-open, field-chunk*,
 * field-close, and only a descriptor with the raw byte count is retained.
 * Nothing larger than about inlineLimit + chunkBytes is ever held.
 */

import type {
  FieldChunkEvent,
  FieldCloseEvent,
  FieldOpenEvent,
  FieldRole,
  InlineText,
  ParseEvent,
  Pos,
  StreamedText,
  TextField,
  ValueKind,
} from './types';
import { advancePosition, utf8ByteLength } from './bytes';

const UNDEFINED_UNIT = null as unknown as Unit;

interface Unit {
  raw: string;
  value: string;
  bytes: number;
  atomic: boolean;
}

export interface FieldContext {
  role: FieldRole;
  sectionIndex: number;
  imageNo: string | null;
  /** Position of the first content byte (after any opening delimiter). */
  contentStart: Pos;
  quote: '"' | "'" | null;
  heredocTag: string | null;
}

export interface FieldLimits {
  inlineLimit: number;
  chunkBytes: number;
  emit: (event: ParseEvent) => void;
  /** Allocates the field id used by field-open/chunk/close. */
  allocateFieldId: () => number;
}

export class FieldWriter {
  readonly context: FieldContext;
  private units: Unit[] = [];
  private head = 0;
  private bufferedBytes = 0;
  private streamedFieldId = -1;
  private chunkSequence = 0;
  private chunkPos: Pos;
  private totalBytes = 0;
  private finished = false;

  constructor(
    context: FieldContext,
    private readonly limits: FieldLimits,
  ) {
    this.context = context;
    this.chunkPos = { ...context.contentStart };
  }

  get kind(): ValueKind {
    if (this.context.heredocTag !== null) return 'heredoc';
    if (this.context.quote === '"') return 'double';
    if (this.context.quote === "'") return 'single';
    return 'bare';
  }

  get isStreaming(): boolean {
    return this.streamedFieldId >= 0;
  }

  get byteCount(): number {
    return this.totalBytes;
  }

  pushLiteral(text: string): void {
    if (text.length === 0) return;
    this.accept({ raw: text, value: text, bytes: utf8ByteLength(text), atomic: false });
  }

  pushEscape(raw: string, value: string): void {
    this.accept({ raw, value, bytes: utf8ByteLength(raw), atomic: true });
  }

  pushChar(ch: string): void {
    if (ch.length === 0) return;
    this.accept({ raw: ch, value: ch, bytes: utf8ByteLength(ch), atomic: false });
  }

  private accept(unit: Unit): void {
    this.units.push(unit);
    this.bufferedBytes += unit.bytes;
    this.totalBytes += unit.bytes;
    if (this.streamedFieldId < 0 && this.bufferedBytes > this.limits.inlineLimit) {
      this.beginStreaming();
    }
    if (this.streamedFieldId >= 0) this.flush(false);
  }

  private beginStreaming(): void {
    this.streamedFieldId = this.limits.allocateFieldId();
    const event: FieldOpenEvent = {
      type: 'field-open',
      id: this.streamedFieldId,
      role: this.context.role,
      kind: this.kind,
      sectionIndex: this.context.sectionIndex,
      imageNo: this.context.imageNo,
      position: { ...this.context.contentStart },
    };
    this.limits.emit(event);
  }

  private flush(force: boolean): void {
    const target = this.limits.chunkBytes;
    while (this.bufferedBytes >= target) this.emitChunk(target);
    if (force) {
      while (this.head < this.units.length) {
        this.emitChunk(Number.POSITIVE_INFINITY);
        if (this.bufferedBytes === 0) break;
      }
    }
  }

  /**
   * Emit one deterministic chunk.
   *
   * A chunk contains whole escape sequences and whole code points, chosen in
   * source order until adding the next one would exceed `target`. Atomic
   * escapes are never split; a code point that would overshoot the target ends
   * the chunk first (unless the chunk is empty, where progress is mandatory).
   * The result depends only on the field content, never on push boundaries.
   */
  private emitChunk(target: number): void {
    let raw = '';
    let value = '';
    let bytes = 0;
    while (this.head < this.units.length) {
      const unit = this.units[this.head] as Unit;
      if (unit.atomic) {
        if (bytes > 0 && bytes + unit.bytes > target) break;
        raw += unit.raw;
        value += unit.value;
        bytes += unit.bytes;
        this.releaseHead();
        continue;
      }
      let consumed = 0;
      while (consumed < unit.raw.length) {
        const code = unit.raw.codePointAt(consumed) as number;
        const width = utf8ByteLength(String.fromCodePoint(code));
        const charUnits = code > 0xffff ? 2 : 1;
        if (bytes > 0 && bytes + width > target) break;
        raw += unit.raw.slice(consumed, consumed + charUnits);
        bytes += width;
        consumed += charUnits;
        if (width >= target) break;
      }
      if (consumed === 0) break;
      if (consumed === unit.raw.length) {
        value += unit.value;
        this.releaseHead();
      } else {
        value += unit.value.slice(0, consumed);
        this.units[this.head] = {
          raw: unit.raw.slice(consumed),
          value: unit.value.slice(consumed),
          bytes: unit.bytes - bytes,
          atomic: false,
        };
        break;
      }
      if (bytes >= target) break;
    }
    this.compact();
    if (bytes === 0) return;
    this.bufferedBytes -= bytes;
    const end = advancePosition(this.chunkPos, raw, bytes);
    const event: FieldChunkEvent = {
      type: 'field-chunk',
      id: this.streamedFieldId,
      sequence: this.chunkSequence++,
      raw,
      value,
      rawBytes: bytes,
      range: { start: { ...this.chunkPos }, end },
    };
    this.chunkPos = end;
    this.limits.emit(event);
  }

  /** Drop the reference to a fully consumed unit so it can be collected. */
  private releaseHead(): void {
    this.units[this.head] = UNDEFINED_UNIT;
    this.head += 1;
  }

  private compact(): void {
    if (this.head === 0) return;
    if (this.head >= this.units.length) {
      this.units = [];
      this.head = 0;
      return;
    }
    if (this.head > 8) {
      this.units = this.units.slice(this.head);
      this.head = 0;
    }
  }

  /** Finish the field. `complete` is false only when end of input cut it off. */
  finish(complete: boolean): TextField {
    if (this.finished) throw new Error('field already finished');
    this.finished = true;
    if (this.streamedFieldId >= 0) {
      this.flush(true);
      const close: FieldCloseEvent = {
        type: 'field-close',
        id: this.streamedFieldId,
        rawBytes: this.totalBytes,
        complete,
        range: { start: { ...this.chunkPos }, end: { ...this.chunkPos } },
      };
      this.limits.emit(close);
      const descriptor: StreamedText = {
        streamed: true,
        id: this.streamedFieldId,
        kind: this.kind,
        quote: this.context.quote,
        heredocTag: this.context.heredocTag,
        rawBytes: this.totalBytes,
      };
      return descriptor;
    }
    let raw = '';
    let value = '';
    for (let i = this.head; i < this.units.length; i++) {
      const unit = this.units[i] as Unit;
      raw += unit.raw;
      value += unit.value;
    }
    this.units = [];
    this.head = 0;
    const inline: InlineText = {
      streamed: false,
      kind: this.kind,
      quote: this.context.quote,
      heredocTag: this.context.heredocTag,
      raw,
      source: this.buildSource(raw, complete),
      value,
      rawBytes: this.totalBytes,
    };
    return inline;
  }

  /**
   * Exact source text including delimiters. An unterminated value keeps its
   * opening delimiter and gets no invented closing one.
   */
  private buildSource(raw: string, complete: boolean): string {
    if (this.context.heredocTag !== null) {
      const opening = `<<-${this.context.heredocTag}\n`;
      if (!complete) return opening + raw;
      // `raw` already carries the line break before the closing tag (if any).
      const separator = raw.length > 0 && !raw.endsWith('\n') ? '\n' : '';
      return `${opening}${raw}${separator}${this.context.heredocTag}`;
    }
    if (this.context.quote !== null) {
      return complete
        ? `${this.context.quote}${raw}${this.context.quote}`
        : `${this.context.quote}${raw}`;
    }
    return raw;
  }
}
