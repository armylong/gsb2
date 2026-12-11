import type {
  AttachTarget,
  CutLine,
  CutListEvent,
  DiagnosticContext,
  FirstInconsistency,
  NoteChunkEvent,
  NoteEndEvent,
  NoteStartEvent,
  ParseDiagnostic,
  ParseEndResult,
  ParserOptions,
  ParserSnapshot,
  PieceRef,
  PieceSummary,
  Severity,
  SurfaceRef,
  SurfaceSide,
  SurfaceSummary,
  TokenSpan,
} from './types.js';
import {
  CR,
  LF,
  copyBytes,
  isAsciiKeyword,
  parseFiniteNumber,
  parseNonNegativeInteger,
  scanTokens,
  type RawToken,
} from './util.js';

interface ResolvedOptions {
  inlineNoteBytes: number;
  noteChunkBytes: number;
  maxStructuralLineBytes: number;
  maxDiagnostics: number;
  validateCutSequence: boolean;
  collectEvents: boolean;
  onEvent: ((event: CutListEvent) => void) | null;
}

const DEFAULT_OPTIONS: ResolvedOptions = {
  inlineNoteBytes: 64 * 1024,
  noteChunkBytes: 64 * 1024,
  maxStructuralLineBytes: 64 * 1024,
  maxDiagnostics: 1000,
  validateCutSequence: true,
  collectEvents: true,
  onEvent: null,
};

const BYTE_RANGE = (start: number, end: number) => ({ start, end });

interface ActiveSurface {
  ref: SurfaceRef;
  cutLineCount: number;
  pieceCount: number;
  noteCount: number;
}

interface ActivePiece {
  ref: PieceRef;
  cutLineCount: number;
  noteCount: number;
  lastSegmentId: number | null;
  segmentIds: Set<number>;
  lastCut: CutLine | null;
}

interface ActiveNote {
  id: string;
  byteLength: number;
  headerStart: number;
  bodyStart: number;
  bodyEnd: number;
  received: number;
  attachedTo: AttachTarget;
  block: Uint8Array;
  blockLength: number;
  blockStart: number;
  /** Populated only when byteLength <= inlineNoteBytes. */
  textBuffer: Uint8Array | null;
}

interface ReportOptions {
  relatedRange?: { start: number; end: number };
  confirmedThrough: number;
}

const BOM = [0xef, 0xbb, 0xbf];
/** Per-piece duplicate-detection memory bound. */
const MAX_TRACKED_SEGMENTS = 100_000;
/** Closed-surface history bound; keeps snapshot() memory independent of page count. */
const MAX_SURFACE_SUMMARIES = 4096;
const UTF8 = new TextDecoder('utf-8', { fatal: false });
const ASCII = new TextDecoder('latin1');

/**
 * Incremental receiver for the cut-list text format.
 *
 * Feed it arbitrary chunks with {@link push} and finish with {@link end}.
 * Every offset is an absolute UTF-8 byte offset into the concatenation of all
 * chunks. For any complete input the emitted event sequence is identical no
 * matter how the input is split: structural lines are only interpreted once
 * their terminating LF has arrived, and note bodies are framed by their
 * declared byte length rather than by delimiter scanning.
 */
export class CutListParser {
  private readonly options: ResolvedOptions;

  private offset = 0;
  private ended = false;
  private lastEndResult: ParseEndResult | null = null;

  // Structural line assembly.
  private lineBuffer = new Uint8Array(1024);
  private lineLength = 0;
  private lineStart = 0;
  private discardingLine = false;
  private discardLineStart = 0;

  // Note body framing.
  private note: ActiveNote | null = null;

  // Document state.
  private documentStarted = false;
  private documentEnded = false;
  private documentStart: { start: number; end: number } | null = null;
  private version: string | null = null;
  private surface: ActiveSurface | null = null;
  private piece: ActivePiece | null = null;
  private lastConfirmedCut: CutLine | null = null;

  private confirmedThrough = 0;
  private noteSequence = 0;
  private readonly surfaces: SurfaceSummary[] = [];
  private readonly diagnosticsLog: ParseDiagnostic[] = [];
  private diagnosticsOmitted = 0;
  private firstIssue: ParseDiagnostic | null = null;
  /** End of the latest record, used to anchor end-of-input gaps. */
  private lastRecordEnd: number | null = null;
  /** Event sink for the push()/end() call currently in progress. */
  private currentEvents: CutListEvent[] | null = null;
  private counters = {
    surfaces: 0,
    pieces: 0,
    cutLines: 0,
    notes: 0,
    diagnostics: 0,
    diagnosticsOmitted: 0,
  };

  constructor(options: ParserOptions = {}) {
    this.options = {
      inlineNoteBytes: positiveOr(options.inlineNoteBytes, DEFAULT_OPTIONS.inlineNoteBytes),
      noteChunkBytes: positiveOr(options.noteChunkBytes, DEFAULT_OPTIONS.noteChunkBytes),
      maxStructuralLineBytes: positiveOr(
        options.maxStructuralLineBytes,
        DEFAULT_OPTIONS.maxStructuralLineBytes,
      ),
      maxDiagnostics: nonNegativeOr(options.maxDiagnostics, DEFAULT_OPTIONS.maxDiagnostics),
      validateCutSequence: options.validateCutSequence ?? DEFAULT_OPTIONS.validateCutSequence,
      collectEvents: options.collectEvents ?? DEFAULT_OPTIONS.collectEvents,
      onEvent: options.onEvent ?? null,
    };
  }

  /** Bytes consumed so far (absolute, UTF-8). */
  get consumed(): number {
    return this.offset;
  }

  /** End offset of the most recently accepted record. */
  get confirmed(): number {
    return this.confirmedThrough;
  }

  get finished(): boolean {
    return this.ended;
  }

  /** Feeds one chunk and returns the events confirmed by it. */
  push(chunk: Uint8Array): CutListEvent[] {
    if (this.ended) throw new Error('CutListParser.push() called after end()');
    if (!(chunk instanceof Uint8Array)) {
      throw new TypeError('CutListParser.push() expects a Uint8Array chunk');
    }
    const events: CutListEvent[] = [];
    this.currentEvents = events;
    const base = this.offset;

    try {
      this.consumeChunk(chunk, base, events);
    } finally {
      this.currentEvents = null;
    }
    return events;
  }

  private consumeChunk(chunk: Uint8Array, base: number, events: CutListEvent[]): void {
    let index = 0;

    while (index < chunk.length) {
      if (this.note) {
        index = this.consumeNote(chunk, index, base, events);
        if (!this.note) this.lineStart = base + index;
        continue;
      }

      if (this.discardingLine) {
        const lf = chunk.indexOf(LF, index);
        if (lf < 0) {
          index = chunk.length;
          break;
        }
        const lineEnd = base + lf + 1;
        const start = this.discardLineStart;
        this.discardingLine = false;
        this.discardLineStart = 0;
        this.report(
          'line.tooLong',
          'error',
          `Structural line starting at byte ${start} exceeded ${this.options.maxStructuralLineBytes} bytes and was discarded`,
          BYTE_RANGE(start, lineEnd),
          { lineStart: start },
          { confirmedThrough: this.confirmedThrough },
        );
        index = lf + 1;
        this.lineStart = base + index;
        continue;
      }

      const lf = chunk.indexOf(LF, index);
      if (lf < 0) {
        if (this.lineLength === 0) this.lineStart = base + index;
        this.appendLineTail(chunk, index, chunk.length);
        index = chunk.length;
        break;
      }

      const lineEnd = base + lf + 1;
      if (this.lineLength === 0) {
        if (lf - index > this.options.maxStructuralLineBytes) {
          this.report(
            'line.tooLong',
            'error',
            `Structural line starting at byte ${base + index} exceeded ${this.options.maxStructuralLineBytes} bytes and was discarded`,
            BYTE_RANGE(base + index, lineEnd),
            { lineStart: base + index },
            { confirmedThrough: this.confirmedThrough },
          );
        } else {
          // The whole line lives in this chunk, so it can be parsed in place.
          this.processLine(chunk.subarray(index, lf), base + index, lineEnd, events);
        }
      } else {
        this.appendLineTail(chunk, index, lf);
        if (this.discardingLine) {
          const start = this.discardLineStart;
          this.discardingLine = false;
          this.discardLineStart = 0;
          this.report(
            'line.tooLong',
            'error',
            `Structural line starting at byte ${start} exceeded ${this.options.maxStructuralLineBytes} bytes and was discarded`,
            BYTE_RANGE(start, lineEnd),
            { lineStart: start },
            { confirmedThrough: this.confirmedThrough },
          );
        } else {
          this.processLine(this.lineBuffer.subarray(0, this.lineLength), this.lineStart, lineEnd, events);
        }
        this.lineLength = 0;
      }
      index = lf + 1;
      this.lineStart = base + index;
    }

    this.offset = base + chunk.length;
  }

  /** Finishes the stream, accepting an unterminated final line if present. */
  end(): ParseEndResult {
    if (this.lastEndResult) return this.lastEndResult;
    const events: CutListEvent[] = [];
    this.currentEvents = events;
    const finalOffset = this.offset;

    // An unterminated final line (no trailing LF) may still be a complete
    // record, so parse it before deciding anything else. This can also open a
    // note whose body never arrives; the truncation branch below then fires.
    if (!this.note && this.discardingLine) {
      this.report(
        'line.tooLong',
        'error',
        `Final structural line starting at byte ${this.discardLineStart} exceeded ${this.options.maxStructuralLineBytes} bytes and was discarded`,
        BYTE_RANGE(this.discardLineStart, finalOffset),
        { lineStart: this.discardLineStart },
        { confirmedThrough: this.confirmedThrough },
      );
      this.discardingLine = false;
      this.lineLength = 0;
    } else if (!this.note && this.lineLength > 0) {
      let bytes: Uint8Array = this.lineBuffer.subarray(0, this.lineLength);
      if (bytes.length > 0 && bytes[bytes.length - 1] === CR) {
        bytes = bytes.subarray(0, bytes.length - 1);
      }
      this.processLine(bytes, this.lineStart, finalOffset, events);
      this.lineLength = 0;
    }

    if (this.note) {
      this.abortNote(events);
    }

    if (this.piece) {
      // A note that was still streaming already explained where the data ran
      // out; one missing-end report per level is enough.
      const gapStart = this.lastRecordEnd ?? finalOffset;
      this.report(
        'piece.missingEnd',
        'error',
        `Piece ${this.piece.ref.serial} was still open at end of input`,
        BYTE_RANGE(gapStart, finalOffset),
        {
          pieceSerial: this.piece.ref.serial,
          surface: this.surface?.ref.side,
          page: this.surface?.ref.page,
        },
        { confirmedThrough: gapStart, relatedRange: BYTE_RANGE(this.piece.ref.byteStart, this.piece.ref.byteEnd) },
      );
      this.closePiece('eof', finalOffset, events);
      this.lastRecordEnd = finalOffset;
    }
    if (this.surface) {
      const gapStart = this.lastRecordEnd ?? finalOffset;
      this.report(
        'surface.missingEnd',
        'error',
        `Surface ${this.surface.ref.side} page ${this.surface.ref.page} was never closed before end of input`,
        BYTE_RANGE(gapStart, finalOffset),
        {
          surface: this.surface.ref.side,
          page: this.surface.ref.page,
          lineStart: this.surface.ref.byteStart,
        },
        { confirmedThrough: gapStart, relatedRange: BYTE_RANGE(this.surface.ref.byteStart, this.surface.ref.byteEnd) },
      );
      this.closeSurface('eof', finalOffset, events, true);
      this.lastRecordEnd = finalOffset;
    }
    if (!this.documentEnded) {
      const gapStart = this.lastRecordEnd ?? finalOffset;
      this.report(
        'document.missingEnd',
        'error',
        'End of input reached before the END marker',
        BYTE_RANGE(gapStart, finalOffset),
        { lineStart: this.documentStart?.start },
        { confirmedThrough: this.confirmedThrough },
      );
      this.documentEnded = true;
      this.emit(events, {
        type: 'documentEnd',
        byteStart: this.documentStart?.start ?? finalOffset,
        byteEnd: finalOffset,
        reason: 'eof',
        pieceCount: this.counters.pieces,
        cutLineCount: this.counters.cutLines,
        noteCount: this.counters.notes,
      });
    }

    this.ended = true;
    this.currentEvents = null;
    this.lastEndResult = {
      events,
      summary: this.snapshot(),
      diagnostics: [...this.diagnosticsLog],
      firstInconsistency: this.firstInconsistency(),
      confirmedThrough: this.confirmedThrough,
    };
    return this.lastEndResult;
  }

  /** Lightweight live view; safe to call between pushes. */
  snapshot(): ParserSnapshot {
    return {
      offset: this.offset,
      confirmedThrough: this.confirmedThrough,
      documentStarted: this.documentStarted,
      documentEnded: this.documentEnded,
      activeSurface: this.surface ? this.surfaceSummary(this.surface) : null,
      activePiece: this.piece ? this.pieceSummary(this.piece) : null,
      lastCutLine: this.lastConfirmedCut,
      pendingNote: this.note
        ? {
            noteId: this.note.id,
            byteLength: this.note.byteLength,
            received: this.note.received,
            bodyStart: this.note.bodyStart,
            bodyEnd: this.note.bodyEnd,
          }
        : null,
      surfaces: this.surfaces.map((summary) => {
        const active = this.surface;
        if (
          active &&
          summary.byteStart === active.ref.byteStart &&
          summary.page === active.ref.page &&
          summary.side === active.ref.side
        ) {
          return this.surfaceSummary(active);
        }
        return { ...summary };
      }),
      counters: { ...this.counters },
    };
  }

  // -------------------------------------------------------------------------
  // Chunk assembly
  // -------------------------------------------------------------------------

  private appendLineTail(chunk: Uint8Array, from: number, to: number): void {
    const available = to - from;
    if (available <= 0) return;

    if (this.lineLength === 0) {
      // Nothing buffered yet: if the rest of the chunk cannot fit in one line,
      // discard it without copying.
      if (available > this.options.maxStructuralLineBytes) {
        this.discardingLine = true;
        this.discardLineStart = this.lineStart;
        return;
      }
    } else if (this.lineLength + available > this.options.maxStructuralLineBytes) {
      this.discardingLine = true;
      this.discardLineStart = this.lineStart;
      this.lineLength = 0;
      return;
    }

    this.ensureLineCapacity(this.lineLength + available);
    this.lineBuffer.set(chunk.subarray(from, to), this.lineLength);
    this.lineLength += available;
  }

  private ensureLineCapacity(needed: number): void {
    if (needed <= this.lineBuffer.length) return;
    let capacity = this.lineBuffer.length;
    while (capacity < needed) capacity *= 2;
    if (capacity > this.options.maxStructuralLineBytes) {
      capacity = this.options.maxStructuralLineBytes;
    }
    const next = new Uint8Array(capacity);
    next.set(this.lineBuffer.subarray(0, this.lineLength));
    this.lineBuffer = next;
  }

  // -------------------------------------------------------------------------
  // Note bodies
  // -------------------------------------------------------------------------

  private consumeNote(
    chunk: Uint8Array,
    from: number,
    base: number,
    events: CutListEvent[],
  ): number {
    const note = this.note!;
    const take = Math.min(note.byteLength - note.received, chunk.length - from);
    if (take > 0) {
      this.pumpNoteBytes(chunk, from, from + take, base, events);
      this.offset = base + from + take;
      // A partial note body is a confirmed byte prefix of the stream, but not
      // a confirmed record; `confirmedThrough` stays at the note header until
      // the whole body lands.
      this.lastRecordEnd = base + from + take;
    }
    if (note.received >= note.byteLength) {
      this.finishNote(events);
    }
    return from + take;
  }

  private pumpNoteBytes(
    chunk: Uint8Array,
    from: number,
    to: number,
    base: number,
    events: CutListEvent[],
  ): void {
    const note = this.note!;
    let cursor = from;
    while (cursor < to) {
      const available = to - cursor;
      // `block` is sized once for this note; a note shorter than the chunk
      // size gets a matching block so a body that spans chunks cannot
      // overflow it.
      const room = note.block.length - note.blockLength;
      const take = Math.min(room, available);
      if (note.blockLength === 0) note.blockStart = base + cursor;
      const piece = chunk.subarray(cursor, cursor + take);
      note.block.set(piece, note.blockLength);
      if (note.textBuffer) note.textBuffer.set(piece, note.received);
      note.blockLength += take;
      note.received += take;
      cursor += take;
      if (note.blockLength === note.block.length) {
        this.flushNoteBlock(events);
      }
    }
  }

  private flushNoteBlock(events: CutListEvent[]): void {
    const note = this.note;
    if (!note || note.blockLength === 0) return;
    const bytes = copyBytes(note.block.subarray(0, note.blockLength));
    const byteStart = note.blockStart;
    note.blockLength = 0;
    this.emitNoteBlock(events, bytes, byteStart);
  }

  private emitNoteBlock(events: CutListEvent[], bytes: Uint8Array, byteStart: number): void {
    const note = this.note;
    if (!note) return;
    const event: NoteChunkEvent = {
      type: 'noteChunk',
      noteId: note.id,
      bytes,
      byteStart,
      byteEnd: byteStart + bytes.length,
    };
    this.emit(events, event);
  }

  private finishNote(events: CutListEvent[]): void {
    // Emit the final partial block before detaching the note.
    this.flushNoteBlock(events);
    const [note, text] = this.takeNote();
    this.confirm(note.bodyEnd);
    const event: NoteEndEvent = {
      type: 'noteEnd',
      noteId: note.id,
      byteStart: note.headerStart,
      byteEnd: note.bodyEnd,
      bodyStart: note.bodyStart,
      bodyEnd: note.bodyEnd,
      byteLength: note.byteLength,
      attachedTo: note.attachedTo,
      ...(text === undefined ? {} : { text }),
    };
    this.emit(events, event);
  }

  /** Closes a note whose announced body never fully arrived. */
  private abortNote(events: CutListEvent[]): void {
    const note = this.note!;
    const receivedEnd = note.bodyStart + note.received;
    this.flushNoteBlock(events);
    this.report(
      'note.truncated',
      'error',
      `Note ended at byte ${receivedEnd}, but its header announced ${note.byteLength} body bytes (ending at byte ${note.bodyEnd})`,
      BYTE_RANGE(receivedEnd, note.bodyEnd),
      {
        surface: this.surface?.ref.side,
        page: this.surface?.ref.page,
        pieceSerial: this.piece?.ref.serial,
        cutSegmentId: this.piece?.lastCut?.segmentId,
        expectedBodyEnd: note.bodyEnd,
      },
      {
        confirmedThrough: note.bodyStart,
        relatedRange: BYTE_RANGE(note.headerStart, note.bodyStart),
      },
    );
    this.takeNote();
    this.emit(events, {
      type: 'noteEnd',
      noteId: note.id,
      byteStart: note.headerStart,
      // The note did not end where announced; report the bytes that exist.
      byteEnd: receivedEnd,
      bodyStart: note.bodyStart,
      bodyEnd: receivedEnd,
      byteLength: note.byteLength,
      attachedTo: note.attachedTo,
      truncated: true,
    });
  }

  /** Detaches the active note, updates counters, and returns it plus any text. */
  private takeNote(): [ActiveNote, string | undefined] {
    const note = this.note!;
    let text: string | undefined;
    if (note.textBuffer && note.received === note.byteLength) {
      text = UTF8.decode(note.textBuffer);
    }
    this.note = null;
    this.counters.notes += 1;
    if (this.piece) this.piece.noteCount += 1;
    if (this.surface) this.surface.noteCount += 1;
    if (note.attachedTo.kind === 'cut' && this.piece?.lastCut) {
      this.piece.lastCut.noteIds.push(note.id);
    } else if (note.attachedTo.kind === 'piece' && this.piece) {
      this.piece.ref.noteIds.push(note.id);
    } else if (note.attachedTo.kind === 'surface' && this.surface) {
      this.surface.ref.noteIds.push(note.id);
    }
    return [note, text];
  }

  // -------------------------------------------------------------------------
  // Structural lines
  // -------------------------------------------------------------------------

  private processLine(
    rawBytes: Uint8Array,
    lineStart: number,
    lineEnd: number,
    events: CutListEvent[],
  ): void {
    let bytes = rawBytes;
    let start = lineStart;
    if (bytes.length > 0 && bytes[bytes.length - 1] === CR) {
      bytes = bytes.subarray(0, bytes.length - 1);
    }
    if (start === 0 && bytes.length >= 3 && bytes[0] === BOM[0] && bytes[1] === BOM[1] && bytes[2] === BOM[2]) {
      bytes = bytes.subarray(3);
      start += 3;
    }
    if (bytes.length === 0) return;

    this.offset = lineEnd;
    const tokens = scanTokens(bytes);
    if (tokens.length === 0) return;
    const first = tokens[0]!;
    const keyword = tokenText(bytes, first).toUpperCase();

    if (this.documentEnded) {
      this.report(
        'document.afterEnd',
        'error',
        `Line "${truncate(keyword)}" appears after the END marker and was ignored`,
        BYTE_RANGE(lineStart, lineEnd),
        { lineStart },
        { confirmedThrough: this.confirmedThrough },
      );
      return;
    }

    if (!this.documentStarted && keyword !== 'CUTLIST') {
      this.report(
        'document.missingStart',
        'error',
        `First record is ${keyword}, not CUTLIST; an implicit document was started`,
        BYTE_RANGE(lineStart, lineEnd),
        { lineStart },
        { confirmedThrough: lineStart },
      );
      this.documentStarted = true;
      this.documentStart = { start: lineStart, end: lineStart };
      this.emit(events, {
        type: 'documentStart',
        version: null,
        byteStart: lineStart,
        byteEnd: lineStart,
      });
    }

    switch (keyword) {
      case 'CUTLIST':
        this.handleDocumentStart(tokens, bytes, lineStart, lineEnd, events);
        break;
      case 'SURFACE':
        this.handleSurface(tokens, bytes, start, lineStart, lineEnd, events);
        break;
      case 'PIECE':
        this.handlePiece(tokens, bytes, start, lineStart, lineEnd, events);
        break;
      case 'ENDPIECE':
        this.handleEndPiece(tokens, start, lineStart, lineEnd, events);
        break;
      case 'ENDSURFACE':
        this.handleEndSurface(tokens, start, lineStart, lineEnd, events);
        break;
      case 'CUT':
      case 'SEG':
        this.handleCut(tokens, bytes, start, lineStart, lineEnd, events);
        break;
      case 'NOTE':
        this.handleNote(tokens, bytes, start, lineStart, lineEnd, events);
        break;
      case 'END':
        this.handleDocumentEnd(tokens, start, lineStart, lineEnd, events);
        break;
      default:
        this.report(
          'line.unknown',
          'error',
          `Unrecognised structural line "${truncate(tokenText(bytes, first))}"`,
          BYTE_RANGE(lineStart, lineEnd),
          { lineStart },
          { confirmedThrough: this.confirmedThrough },
        );
        break;
    }
  }

  private handleDocumentStart(
    tokens: readonly RawToken[],
    bytes: Uint8Array,
    lineStart: number,
    lineEnd: number,
    events: CutListEvent[],
  ): void {
    if (this.documentStarted) {
      this.report(
        'document.duplicateStart',
        'warning',
        'A second CUTLIST header was ignored',
        BYTE_RANGE(lineStart, lineEnd),
        { lineStart },
        { confirmedThrough: lineEnd },
      );
      this.confirm(lineEnd);
      return;
    }
    this.documentStarted = true;
    this.documentStart = { start: lineStart, end: lineEnd };
    this.version = tokens[1] ? tokenText(bytes, tokens[1]) : null;
    this.confirm(lineEnd);
    this.emit(events, {
      type: 'documentStart',
      version: this.version,
      byteStart: lineStart,
      byteEnd: lineEnd,
    });
  }

  private handleSurface(
    tokens: readonly RawToken[],
    bytes: Uint8Array,
    start: number,
    lineStart: number,
    lineEnd: number,
    events: CutListEvent[],
  ): void {
    const spans = toSpans(bytes, tokens, start);
    const sideToken = spans[1];
    const side = sideToken ? parseSide(sideToken.text) : null;
    if (!side) {
      this.report(
        'surface.badSide',
        'error',
        'SURFACE header is missing a valid FRONT/BACK side',
        sideToken ? sideToken.range : BYTE_RANGE(lineStart, lineEnd),
        { lineStart },
        { confirmedThrough: this.confirmedThrough },
      );
      return;
    }

    // Everything confirmed before this header is trustworthy; the first byte
    // that cannot be accounted for is right after it. Capture it before any
    // repair work below can move the marker.
    const gapStart = this.confirmedThrough;
    let page = 1;
    let pageRange: { start: number; end: number } | null = null;
    let unit: string | null = null;
    let unitRange: { start: number; end: number } | null = null;
    const extras: TokenSpan[] = [];
    for (let i = 2; i < spans.length; i += 1) {
      const token = spans[i]!;
      if (isAsciiKeyword(token.text, 'PAGE')) {
        const value = spans[i + 1];
        const parsed = value ? parseNonNegativeInteger(value.text) : null;
        if (value && parsed !== null) {
          page = parsed;
          pageRange = value.range;
          i += 1;
        } else {
          this.report(
            'surface.badPage',
            'error',
            'SURFACE PAGE needs a non-negative integer; defaulted to 1',
            value ? value.range : token.range,
            { lineStart, surface: side },
            { confirmedThrough: this.confirmedThrough },
          );
          if (value) i += 1;
        }
      } else if (isAsciiKeyword(token.text, 'UNIT')) {
        const value = spans[i + 1];
        if (value) {
          unit = value.text;
          unitRange = value.range;
          i += 1;
        } else {
          this.report(
            'surface.badUnit',
            'error',
            'SURFACE UNIT is missing its value',
            token.range,
            { lineStart, surface: side },
            { confirmedThrough: this.confirmedThrough },
          );
        }
      } else {
        extras.push(token);
      }
    }
    if (extras.length > 0) {
      this.report(
        'surface.extraTokens',
        'warning',
        `SURFACE header has unrecognised token(s): ${extras.map((t) => t.text).join(' ')}`,
        BYTE_RANGE(extras[0]!.range.start, extras[extras.length - 1]!.range.end),
        { lineStart, surface: side },
        { confirmedThrough: lineEnd },
      );
    }

    if (this.piece) {
      const previousPiece = this.piece;
      if (previousPiece.cutLineCount > 0) {
        this.report(
          'piece.missingEnd',
          'warning',
          `Piece ${previousPiece.ref.serial} had no ENDPIECE before SURFACE ${side}`,
          BYTE_RANGE(this.confirmedThrough, lineEnd),
          {
            pieceSerial: previousPiece.ref.serial,
            surface: this.surface?.ref.side,
            page: this.surface?.ref.page,
            lineStart,
          },
          {
            confirmedThrough: this.confirmedThrough,
            relatedRange: BYTE_RANGE(previousPiece.ref.byteStart, previousPiece.ref.byteEnd),
          },
        );
      }
      this.closePiece('surface-end', lineStart, events);
    }
    if (this.surface) {
      const previous = this.surface;
      this.report(
        'surface.missingEnd',
        'error',
        `Surface ${previous.ref.side} page ${previous.ref.page} had no ENDSURFACE before the next SURFACE at byte ${lineStart}`,
        BYTE_RANGE(gapStart, lineEnd),
        {
          lineStart,
          surface: previous.ref.side,
          page: previous.ref.page,
        },
        {
          confirmedThrough: gapStart,
          relatedRange: BYTE_RANGE(previous.ref.byteStart, lineStart),
        },
      );
      this.closeSurface('recovered', lineStart, events);
    }

    const ref: SurfaceRef = {
      side,
      page,
      unit,
      unitRange,
      pageRange,
      byteStart: lineStart,
      byteEnd: lineEnd,
      noteIds: [],
    };
    this.surface = { ref, cutLineCount: 0, pieceCount: 0, noteCount: 0 };
    this.counters.surfaces += 1;
    this.appendSurfaceSummary({
      side,
      page,
      unit,
      byteStart: lineStart,
      byteEnd: lineEnd,
      pieceCount: 0,
      cutLineCount: 0,
      noteCount: 0,
      closed: false,
    });
    this.confirm(lineEnd);
    this.emit(events, { type: 'surfaceStart', surface: ref });
  }

  private handlePiece(
    tokens: readonly RawToken[],
    bytes: Uint8Array,
    start: number,
    lineStart: number,
    lineEnd: number,
    events: CutListEvent[],
  ): void {
    const spans = toSpans(bytes, tokens, start);
    const serialToken = spans[1];
    if (!serialToken) {
      this.report(
        'piece.badSerial',
        'error',
        'PIECE header is missing its serial number',
        BYTE_RANGE(lineStart, lineEnd),
        { lineStart },
        { confirmedThrough: this.confirmedThrough },
      );
      return;
    }

    let mirrored = false;
    let mirrorRange: { start: number; end: number } | null = null;
    let unit: string | null = null;
    let unitRange: { start: number; end: number } | null = null;
    const extras: TokenSpan[] = [];
    for (let i = 2; i < spans.length; i += 1) {
      const token = spans[i]!;
      if (isAsciiKeyword(token.text, 'MIRROR') || isAsciiKeyword(token.text, 'MIRRORED')) {
        mirrored = true;
        mirrorRange = token.range;
      } else if (isAsciiKeyword(token.text, 'UNIT')) {
        const value = spans[i + 1];
        if (value) {
          unit = value.text;
          unitRange = value.range;
          i += 1;
        } else {
          this.report(
            'piece.badUnit',
            'error',
            'PIECE UNIT is missing its value',
            token.range,
            { lineStart, pieceSerial: serialToken.text },
            { confirmedThrough: this.confirmedThrough },
          );
        }
      } else {
        extras.push(token);
      }
    }
    if (extras.length > 0) {
      this.report(
        'piece.extraTokens',
        'warning',
        `PIECE header has unrecognised token(s): ${extras.map((t) => t.text).join(' ')}`,
        BYTE_RANGE(extras[0]!.range.start, extras[extras.length - 1]!.range.end),
        { lineStart, pieceSerial: serialToken.text },
        { confirmedThrough: lineEnd },
      );
    }

    if (this.piece) {
      const previous = this.piece;
      if (previous.cutLineCount > 0) {
        this.report(
          'piece.missingEnd',
          'warning',
          `Piece ${previous.ref.serial} had no ENDPIECE before PIECE ${serialToken.text}`,
          BYTE_RANGE(this.confirmedThrough, lineEnd),
          {
            pieceSerial: previous.ref.serial,
            surface: this.surface?.ref.side,
            page: this.surface?.ref.page,
            lineStart,
          },
          {
            confirmedThrough: this.confirmedThrough,
            relatedRange: BYTE_RANGE(previous.ref.byteStart, previous.ref.byteEnd),
          },
        );
      }
      this.closePiece('new-piece', lineStart, events);
    }

    if (!this.surface) {
      this.report(
        'piece.noSurface',
        'error',
        `PIECE ${serialToken.text} appeared before any SURFACE; an implicit FRONT page 1 surface was opened`,
        BYTE_RANGE(lineStart, lineEnd),
        { lineStart, pieceSerial: serialToken.text },
        { confirmedThrough: lineStart },
      );
      const ref: SurfaceRef = {
        side: 'FRONT',
        page: 1,
        unit: null,
        unitRange: null,
        pageRange: null,
        byteStart: lineStart,
        byteEnd: lineStart,
        noteIds: [],
      };
      this.surface = { ref, cutLineCount: 0, pieceCount: 0, noteCount: 0 };
      this.counters.surfaces += 1;
      this.appendSurfaceSummary({
        side: 'FRONT',
        page: 1,
        unit: null,
        byteStart: lineStart,
        byteEnd: lineStart,
        pieceCount: 0,
        cutLineCount: 0,
        noteCount: 0,
        closed: false,
      });
      this.emit(events, { type: 'surfaceStart', surface: ref });
    }

    const ref: PieceRef = {
      serial: serialToken.text,
      serialRange: serialToken.range,
      mirrored,
      mirrorRange,
      unit,
      unitRange,
      byteStart: lineStart,
      byteEnd: lineEnd,
      noteIds: [],
    };
    this.piece = {
      ref,
      cutLineCount: 0,
      noteCount: 0,
      lastSegmentId: null,
      segmentIds: new Set(),
      lastCut: null,
    };
    this.surface!.pieceCount += 1;
    this.counters.pieces += 1;
    this.confirm(lineEnd);
    this.emit(events, { type: 'pieceStart', piece: ref });
  }

  private handleCut(
    tokens: readonly RawToken[],
    bytes: Uint8Array,
    start: number,
    lineStart: number,
    lineEnd: number,
    events: CutListEvent[],
  ): void {
    if (!this.piece || !this.surface) {
      this.report(
        'cut.noPiece',
        'error',
        'CUT line appeared outside any piece and was ignored',
        BYTE_RANGE(lineStart, lineEnd),
        { lineStart },
        { confirmedThrough: this.confirmedThrough },
      );
      return;
    }
    const surface = this.surface;
    const piece = this.piece;
    const spans = toSpans(bytes, tokens, start);
    const segmentToken = spans[1];
    const valueToken = spans[2];
    const context: DiagnosticContext = {
      lineStart,
      surface: surface.ref.side,
      page: surface.ref.page,
      pieceSerial: piece.ref.serial,
    };

    if (!segmentToken) {
      this.report(
        'cut.badSegment',
        'error',
        'CUT line is missing its segment number',
        BYTE_RANGE(lineStart, lineEnd),
        context,
        { confirmedThrough: this.confirmedThrough },
      );
      return;
    }
    const segmentId = parseNonNegativeInteger(segmentToken.text);
    if (segmentId === null) {
      this.report(
        'cut.badSegment',
        'error',
        `CUT segment number "${truncate(segmentToken.text)}" is not a non-negative integer`,
        segmentToken.range,
        context,
        { confirmedThrough: this.confirmedThrough },
      );
      return;
    }
    context.cutSegmentId = segmentId;
    if (!valueToken) {
      this.report(
        'cut.badNumber',
        'error',
        'CUT line is missing its numeric value',
        BYTE_RANGE(lineStart, lineEnd),
        context,
        { confirmedThrough: this.confirmedThrough },
      );
      return;
    }
    const value = parseFiniteNumber(valueToken.text);
    if (value === null) {
      this.report(
        'cut.badNumber',
        'error',
        `CUT value "${truncate(valueToken.text)}" is not a finite number`,
        valueToken.range,
        context,
        { confirmedThrough: this.confirmedThrough },
      );
      return;
    }

    let unit: string | null = null;
    let unitRange: { start: number; end: number } | null = null;
    let unitSource: CutLine['unitSource'] = 'none';
    const extras: TokenSpan[] = [];
    for (let i = 3; i < spans.length; i += 1) {
      const token = spans[i]!;
      if (isAsciiKeyword(token.text, 'UNIT')) {
        const valueSpan = spans[i + 1];
        if (valueSpan) {
          unit = valueSpan.text;
          unitRange = valueSpan.range;
          unitSource = 'explicit';
          i += 1;
        } else {
          this.report(
            'cut.badUnit',
            'error',
            'CUT UNIT is missing its value',
            token.range,
            context,
            { confirmedThrough: this.confirmedThrough },
          );
        }
      } else if (unit === null && extras.length === 0 && looksLikeUnit(token.text)) {
        // Tolerated shorthand: `CUT 4 120.5 mm`.
        unit = token.text;
        unitRange = token.range;
        unitSource = 'explicit';
      } else {
        extras.push(token);
      }
    }
    if (extras.length > 0) {
      this.report(
        'cut.extraTokens',
        'warning',
        `CUT line has unrecognised token(s): ${extras.map((t) => t.text).join(' ')}`,
        BYTE_RANGE(extras[0]!.range.start, extras[extras.length - 1]!.range.end),
        context,
        { confirmedThrough: lineEnd },
      );
    }
    if (unit === null) {
      if (piece.ref.unit !== null) {
        unit = piece.ref.unit;
        unitRange = piece.ref.unitRange;
        unitSource = 'piece';
      } else if (surface.ref.unit !== null) {
        unit = surface.ref.unit;
        unitRange = surface.ref.unitRange;
        unitSource = 'surface';
      }
    }
    if (unit === null) {
      this.report(
        'cut.unitMissing',
        'warning',
        'CUT line has no unit and neither its PIECE nor its SURFACE declares a default',
        BYTE_RANGE(lineStart, lineEnd),
        context,
        { confirmedThrough: this.confirmedThrough },
      );
    }

    if (piece.segmentIds.size < MAX_TRACKED_SEGMENTS && piece.segmentIds.has(segmentId)) {
      this.report(
        'cut.duplicateSegment',
        'warning',
        `Segment ${segmentId} repeats inside piece ${piece.ref.serial}; cut lines are counted per piece`,
        segmentToken.range,
        context,
        { confirmedThrough: lineEnd },
      );
    }
    if (this.options.validateCutSequence) this.checkSequence(segmentId, lineStart, lineEnd, context);

    const cut: CutLine = {
      surface: surface.ref.side,
      page: surface.ref.page,
      pieceSerial: piece.ref.serial,
      pieceByteStart: piece.ref.byteStart,
      mirrored: piece.ref.mirrored,
      index: piece.cutLineCount + 1,
      segmentId,
      segmentRange: segmentToken.range,
      value,
      valueText: valueToken.text,
      valueRange: valueToken.range,
      unit,
      unitRange,
      unitSource,
      byteStart: lineStart,
      byteEnd: lineEnd,
      noteIds: [],
    };

    if (piece.segmentIds.size < MAX_TRACKED_SEGMENTS) piece.segmentIds.add(segmentId);
    piece.lastSegmentId = segmentId;
    piece.lastCut = cut;
    piece.cutLineCount += 1;
    surface.cutLineCount += 1;
    this.counters.cutLines += 1;
    this.lastConfirmedCut = cut;
    this.confirm(lineEnd);
    this.emit(events, { type: 'cutLine', cut });
  }

  private checkSequence(
    segmentId: number,
    lineStart: number,
    lineEnd: number,
    context: DiagnosticContext,
  ): void {
    const piece = this.piece!;
    const previous = piece.lastSegmentId;
    if (previous === null) return; // the starting segment is a per-page choice
    // Mirrored pieces run downwards, ordinary ones upwards; either way a
    // well-formed piece advances by exactly one. Requiring |delta| === 1
    // catches gaps and jumps without assuming a direction or a start value.
    if (Math.abs(segmentId - previous) !== 1) {
      const expected =
        piece.ref.mirrored || segmentId < previous ? previous - 1 : previous + 1;
      this.report(
        'cut.sequence',
        'warning',
        `Segment ${segmentId} follows ${previous} in piece ${piece.ref.serial}; expected ${expected}`,
        BYTE_RANGE(lineStart, lineEnd),
        context,
        { confirmedThrough: lineEnd },
      );
    }
  }

  private handleNote(
    tokens: readonly RawToken[],
    bytes: Uint8Array,
    start: number,
    lineStart: number,
    lineEnd: number,
    events: CutListEvent[],
  ): void {
    const spans = toSpans(bytes, tokens, start);
    const lengthToken = spans[1];
    const byteLength = lengthToken ? parseNonNegativeInteger(lengthToken.text) : null;
    const context: DiagnosticContext = {
      lineStart,
      surface: this.surface?.ref.side,
      page: this.surface?.ref.page,
      pieceSerial: this.piece?.ref.serial,
      cutSegmentId: this.piece?.lastCut?.segmentId,
    };
    if (
      !lengthToken ||
      byteLength === null ||
      byteLength > Number.MAX_SAFE_INTEGER - lineEnd
    ) {
      this.report(
        'note.badHeader',
        'error',
        'NOTE header needs a non-negative byte length; the line was ignored',
        lengthToken ? lengthToken.range : BYTE_RANGE(lineStart, lineEnd),
        context,
        { confirmedThrough: this.confirmedThrough },
      );
      return;
    }
    if (spans.length > 2) {
      this.report(
        'note.extraTokens',
        'warning',
        `NOTE header has unrecognised token(s): ${spans
          .slice(2)
          .map((t) => t.text)
          .join(' ')}`,
        BYTE_RANGE(spans[2]!.range.start, spans[spans.length - 1]!.range.end),
        context,
        { confirmedThrough: lineEnd },
      );
    }

    this.noteSequence += 1;
    const id = `n${this.noteSequence}`;
    const attachedTo = this.currentAttachment();
    this.note = {
      id,
      byteLength,
      headerStart: lineStart,
      bodyStart: lineEnd,
      bodyEnd: lineEnd + byteLength,
      received: 0,
      attachedTo,
      block: new Uint8Array(Math.min(this.options.noteChunkBytes, Math.max(byteLength, 1))),
      blockLength: 0,
      blockStart: lineEnd,
      textBuffer: byteLength <= this.options.inlineNoteBytes ? new Uint8Array(byteLength) : null,
    };
    const startEvent: NoteStartEvent = {
      type: 'noteStart',
      noteId: id,
      byteLength,
      byteStart: lineStart,
      byteEnd: lineEnd,
      bodyStart: lineEnd,
      bodyEnd: lineEnd + byteLength,
      attachedTo,
    };
    this.confirm(lineEnd);
    this.emit(events, startEvent);
    if (byteLength === 0) this.finishNote(events);
  }

  private currentAttachment(): AttachTarget {
    const surface = this.surface?.ref;
    const piece = this.piece?.ref;
    const cut = this.piece?.lastCut;
    if (piece && cut) {
      return {
        kind: 'cut',
        surface: surface?.side,
        page: surface?.page,
        pieceSerial: piece.serial,
        cutSegmentId: cut.segmentId,
        cutByteStart: cut.byteStart,
      };
    }
    if (piece) {
      return { kind: 'piece', surface: surface?.side, page: surface?.page, pieceSerial: piece.serial };
    }
    if (surface) return { kind: 'surface', surface: surface.side, page: surface.page };
    return { kind: 'document' };
  }

  private handleEndPiece(
    tokens: readonly RawToken[],
    start: number,
    lineStart: number,
    lineEnd: number,
    events: CutListEvent[],
  ): void {
    if (tokens.length > 1) {
      this.report(
        'piece.extraTokens',
        'warning',
        'ENDPIECE does not take arguments',
        BYTE_RANGE(start + tokens[1]!.start, start + tokens[tokens.length - 1]!.end),
        { lineStart },
        { confirmedThrough: lineEnd },
      );
    }
    if (!this.piece) {
      this.report(
        'piece.endUnexpected',
        'warning',
        'ENDPIECE appeared without an open piece',
        BYTE_RANGE(lineStart, lineEnd),
        { lineStart },
        { confirmedThrough: lineEnd },
      );
      this.confirm(lineEnd);
      return;
    }
    this.closePiece('explicit', lineStart, events);
    this.confirm(lineEnd);
  }

  private handleEndSurface(
    tokens: readonly RawToken[],
    start: number,
    lineStart: number,
    lineEnd: number,
    events: CutListEvent[],
  ): void {
    if (tokens.length > 1) {
      this.report(
        'surface.extraTokens',
        'warning',
        'ENDSURFACE does not take arguments',
        BYTE_RANGE(start + tokens[1]!.start, start + tokens[tokens.length - 1]!.end),
        { lineStart },
        { confirmedThrough: lineEnd },
      );
    }
    if (!this.surface) {
      this.report(
        'surface.endUnexpected',
        'warning',
        'ENDSURFACE appeared without an open surface',
        BYTE_RANGE(lineStart, lineEnd),
        { lineStart },
        { confirmedThrough: lineEnd },
      );
      this.confirm(lineEnd);
      return;
    }
    if (this.piece) this.closePiece('surface-end', lineStart, events);
    this.closeSurface('explicit', lineEnd, events);
    this.confirm(lineEnd);
  }

  private handleDocumentEnd(
    tokens: readonly RawToken[],
    start: number,
    lineStart: number,
    lineEnd: number,
    events: CutListEvent[],
  ): void {
    if (tokens.length > 1) {
      this.report(
        'document.extraTokens',
        'warning',
        'END does not take arguments',
        BYTE_RANGE(start + tokens[1]!.start, start + tokens[tokens.length - 1]!.end),
        { lineStart },
        { confirmedThrough: lineEnd },
      );
    }
    // END is the document-level terminator; anything still open means the
    // explicit ENDPIECE / ENDSURFACE was omitted, which must be reported at
    // the point where it became knowable.
    if (this.piece) {
      this.report(
        'piece.missingEnd',
        'warning',
        `Piece ${this.piece.ref.serial} had no ENDPIECE before END`,
        BYTE_RANGE(this.confirmedThrough, lineEnd),
        {
          pieceSerial: this.piece.ref.serial,
          surface: this.surface?.ref.side,
          page: this.surface?.ref.page,
          lineStart,
        },
        {
          confirmedThrough: this.confirmedThrough,
          relatedRange: BYTE_RANGE(this.piece.ref.byteStart, this.piece.ref.byteEnd),
        },
      );
      this.closePiece('document-end', lineStart, events);
    }
    if (this.surface) {
      this.report(
        'surface.missingEnd',
        'error',
        `Surface ${this.surface.ref.side} page ${this.surface.ref.page} had no ENDSURFACE before END`,
        BYTE_RANGE(this.confirmedThrough, lineEnd),
        {
          surface: this.surface.ref.side,
          page: this.surface.ref.page,
          lineStart,
        },
        {
          confirmedThrough: this.confirmedThrough,
          relatedRange: BYTE_RANGE(this.surface.ref.byteStart, this.surface.ref.byteEnd),
        },
      );
      this.closeSurface('document-end', lineStart, events);
    }
    this.documentEnded = true;
    this.confirm(lineEnd);
    this.emit(events, {
      type: 'documentEnd',
      byteStart: this.documentStart?.start ?? lineStart,
      byteEnd: lineEnd,
      reason: 'explicit',
      pieceCount: this.counters.pieces,
      cutLineCount: this.counters.cutLines,
      noteCount: this.counters.notes,
    });
  }

  // -------------------------------------------------------------------------
  // Closing helpers
  // -------------------------------------------------------------------------

  private closePiece(
    reason: 'explicit' | 'new-piece' | 'surface-end' | 'document-end' | 'eof',
    closedAt: number,
    events: CutListEvent[],
  ): void {
    const piece = this.piece;
    if (!piece) return;
    this.piece = null;
    this.emit(events, {
      type: 'pieceEnd',
      piece: piece.ref,
      cutLineCount: piece.cutLineCount,
      noteCount: piece.noteCount,
      reason,
      byteStart: piece.ref.byteStart,
      byteEnd: piece.ref.byteEnd,
      closedAt,
    });
  }

  private closeSurface(
    reason: 'explicit' | 'recovered' | 'document-end' | 'eof',
    closedAt: number,
    events: CutListEvent[],
    keepOpen = false,
  ): void {
    const surface = this.surface;
    if (!surface) return;
    this.surface = null;
    const summary = this.surfaces[this.surfaces.length - 1];
    if (summary && summary.byteStart === surface.ref.byteStart) {
      summary.byteEnd = surface.ref.byteEnd;
      summary.pieceCount = surface.pieceCount;
      summary.cutLineCount = surface.cutLineCount;
      summary.noteCount = surface.noteCount;
      // Only an explicit ENDSURFACE counts as a clean close; a surface that
      // was closed implicitly or at EOF remains flagged so callers can see it.
      summary.closed = reason === 'explicit' && !keepOpen;
    }
    this.emit(events, {
      type: 'surfaceEnd',
      surface: surface.ref,
      cutLineCount: surface.cutLineCount,
      pieceCount: surface.pieceCount,
      noteCount: surface.noteCount,
      reason,
      byteStart: surface.ref.byteStart,
      byteEnd: surface.ref.byteEnd,
      closedAt,
    });
  }

  private appendSurfaceSummary(summary: SurfaceSummary): void {
    // Keep the newest records; a document with a pathological number of pages
    // must not grow parser memory without bound.
    if (this.surfaces.length >= MAX_SURFACE_SUMMARIES) this.surfaces.shift();
    this.surfaces.push(summary);
  }

  private surfaceSummary(surface: ActiveSurface): SurfaceSummary {
    return {
      side: surface.ref.side,
      page: surface.ref.page,
      unit: surface.ref.unit,
      byteStart: surface.ref.byteStart,
      byteEnd: surface.ref.byteEnd,
      pieceCount: surface.pieceCount,
      cutLineCount: surface.cutLineCount,
      noteCount: surface.noteCount,
      closed: false,
    };
  }

  private pieceSummary(piece: ActivePiece): PieceSummary {
    return {
      serial: piece.ref.serial,
      surface: this.surface?.ref.side ?? 'FRONT',
      page: this.surface?.ref.page ?? 1,
      mirrored: piece.ref.mirrored,
      byteStart: piece.ref.byteStart,
      byteEnd: piece.ref.byteEnd,
      cutLineCount: piece.cutLineCount,
      noteCount: piece.noteCount,
    };
  }

  // -------------------------------------------------------------------------
  // Bookkeeping
  // -------------------------------------------------------------------------

  private confirm(offset: number): void {
    if (offset > this.confirmedThrough) {
      this.confirmedThrough = offset;
      this.lastRecordEnd = offset;
    }
  }

  private emit(events: CutListEvent[], event: CutListEvent): void {
    if (this.options.collectEvents) events.push(event);
    this.options.onEvent?.(event);
  }

  private report(
    code: string,
    severity: Severity,
    message: string,
    range: { start: number; end: number },
    context: DiagnosticContext,
    options: ReportOptions,
  ): void {
    const diagnostic: ParseDiagnostic = {
      code,
      severity,
      message,
      range,
      confirmedThrough: options.confirmedThrough,
      ...(options.relatedRange ? { relatedRange: options.relatedRange } : {}),
      recovered: true,
      context,
    };
    this.counters.diagnostics += 1;
    if (this.diagnosticsLog.length < this.options.maxDiagnostics) {
      this.diagnosticsLog.push(diagnostic);
    } else {
      this.diagnosticsOmitted += 1;
      this.counters.diagnosticsOmitted = this.diagnosticsOmitted;
    }
    if (!this.firstIssue || diagnosticBefore(diagnostic, this.firstIssue)) {
      this.firstIssue = diagnostic;
    }
    this.emit(this.currentEvents ?? [], { type: 'diagnostic', diagnostic });
  }

  private firstInconsistency(): FirstInconsistency | null {
    const chosen = this.firstIssue;
    if (!chosen) return null;
    return {
      code: chosen.code,
      severity: chosen.severity,
      range: chosen.range,
      confirmedThrough: chosen.confirmedThrough,
    };
  }
}

function diagnosticBefore(a: ParseDiagnostic, b: ParseDiagnostic): boolean {
  if (a.range.start !== b.range.start) return a.range.start < b.range.start;
  if (a.range.end !== b.range.end) return a.range.end < b.range.end;
  // At the same location an error outranks a warning.
  return a.severity === 'error' && b.severity !== 'error';
}

function parseSide(text: string): SurfaceSide | null {
  const upper = text.toUpperCase();
  if (upper === 'FRONT') return 'FRONT';
  if (upper === 'BACK') return 'BACK';
  return null;
}

function positiveOr(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.floor(value);
}

function nonNegativeOr(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}

function looksLikeUnit(text: string): boolean {
  if (text.length === 0 || text.length > 12) return false;
  if (/^[+-]?\d/.test(text)) return false;
  return /^[A-Za-z\u00b0\u00b5%/^"'*\u4e00-\u9fff-]+$/u.test(text);
}

function truncate(text: string): string {
  return text.length <= 48 ? text : `${text.slice(0, 45)}...`;
}

function isAscii(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i]! >= 0x80) return false;
  }
  return true;
}

function tokenText(bytes: Uint8Array, token: RawToken): string {
  const slice = bytes.subarray(token.start, token.end);
  if (slice.length === 0) return '';
  if (isAscii(slice)) {
    // latin1 round-trips ASCII without allocation of a decoder state.
    return ASCII.decode(slice);
  }
  return UTF8.decode(slice);
}

function toSpans(bytes: Uint8Array, tokens: readonly RawToken[], offset: number): TokenSpan[] {
  return tokens.map((token) => ({
    text: tokenText(bytes, token),
    range: BYTE_RANGE(offset + token.start, offset + token.end),
  }));
}
