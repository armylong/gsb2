/**
 * Streaming parser for the kiln trial-log format.
 *
 * The parser is a resumable byte-level state machine over a segmented byte
 * queue. A step consumes only bytes whose interpretation is already settled;
 * when it needs more input it returns without consuming, and the next write
 * resumes at the same place. Feeding a log as one buffer, in arbitrary slices,
 * or one byte at a time therefore yields identical events, values, source text
 * and positions, whether lines end in LF or CRLF or a mix of both.
 *
 * A record is confirmed only once its terminating line break (or end of input)
 * has been seen and every field in it is valid. Notes are the only unbounded
 * field: a note larger than `noteInlineLimit` is announced with `note-open`,
 * handed to the caller in deterministic `note-chunk` pieces and closed. The
 * parser never holds a streamed note, and it releases its retention window as
 * soon as the note starts streaming, so a 20 MiB note costs no growing memory.
 */

import { advanceBytes, clonePos, nextColumn } from './bytes';
import { NoteAccumulator, type NotePiece } from './note';
import { ByteQueue } from './queue';
import {
  isBom,
  isLineBreak,
  isSpaceOrTab,
  parseRecipeRange,
  parseSampleNumber,
  parseTemperature,
  recipeCovers,
  type RecipeRange,
} from './format';
import { decodeAt, isContinuation, safeRunLength, sequenceLength } from './utf8';
import type {
  Diagnostic,
  DiagnosticCode,
  DuplicateKind,
  KilnPreview,
  NoteField,
  NoteKind,
  ParseEvent,
  ParserOptions,
  Pos,
  PreviewSnapshot,
  Severity,
} from './types';

export const DEFAULT_NOTE_INLINE_LIMIT = 64 * 1024;
export const DEFAULT_NOTE_PIECE_BYTES = 32 * 1024;
const MAX_TOKEN_BYTES = 256;
const SCAN_SLICE = 32 * 1024;
const ESCAPE_LOOKAHEAD = 10;

type State =
  | 'idle'
  | 'keyword'
  | 'after-keyword'
  | 'kiln-name'
  | 'end-name'
  | 'sample-no'
  | 'sample-temp'
  | 'recipe-range'
  | 'note-or-eol'
  | 'note-required'
  | 'note'
  | 'note-tail'
  | 'expect-eol'
  | 'discard'
  | 'junk';

type RecordKind = 'kiln' | 'end' | 'sample' | 'recipe' | 'unknown';
type Step = 'progress' | 'wait' | 'done';

interface KilnState {
  index: number;
  kilnNo: string;
  temperatures: number[];
  sampleCount: number;
  recipeCount: number;
  recipes: RecipeRange[];
  confirmedThrough: Pos;
  lastRecordEnd: Pos;
}

interface PendingDiag {
  code: DiagnosticCode;
  severity: Severity;
  message: string;
  /** Start of the rejected record; its end is the line's content end. */
  start: Pos;
}

interface EscapeResult {
  text: string;
  raw: string;
  bytes: number;
  bad: boolean;
}

export class KilnTrialParser {
  private readonly inlineLimit: number;
  private readonly pieceBytes: number;
  private readonly trackDuplicates: boolean;
  private readonly retainPreview: boolean;
  private readonly onEvent: ((event: ParseEvent) => void) | undefined;

  private readonly queue = new ByteQueue();
  /** Last kiln index in which each sample number was seen. */
  private readonly occurrences = new Map<number, number>();
  private previewKilns: KilnPreview[] = [];

  private finished = false;
  private bomChecked = false;
  private sawKiln = false;
  private batchClosed = false;

  private pos: Pos = { byteOffset: 0, line: 1, column: 1 };
  private state: State = 'idle';

  private kiln: KilnState | null = null;
  private kilnCounter = 0;
  private noteCounter = 0;

  private recordStart: Pos = { byteOffset: 0, line: 1, column: 1 };
  private recordStartOffset = 0;
  private contentEnd: Pos = { byteOffset: 0, line: 1, column: 1 };
  private contentEndOffset = 0;
  private rawAvailable = false;
  private recordKind: RecordKind = 'unknown';
  private pendingDiag: PendingDiag | null = null;

  private tokenBytes: number[] = [];
  private tokenOverflow = false;

  private pKilnName = '';
  private pEndName = '';
  private pSampleNo = '';
  private pSampleValue = 0;
  private pTempC = 0;
  private pTempRaw = '';
  private pRecipe: RecipeRange | null = null;
  private pNote: NoteField | null = null;
  private noteKind: NoteKind = 'sample-note';

  private note: NoteAccumulator | null = null;
  private noteId = -1;
  private noteOpenPos: Pos | null = null;
  private noteContentStart = -1;
  private noteChunkIndex = 0;
  private noteLineStart = false;

  private junkStart: Pos | null = null;

  constructor(options: ParserOptions = {}) {
    this.inlineLimit = Math.max(0, options.noteInlineLimit ?? DEFAULT_NOTE_INLINE_LIMIT);
    this.pieceBytes = Math.max(1, options.notePieceBytes ?? DEFAULT_NOTE_PIECE_BYTES);
    this.trackDuplicates = options.trackDuplicates !== false;
    this.retainPreview = options.retainPreview !== false;
    this.onEvent = options.onEvent;
  }

  // ------------------------------------------------------------------ public

  write(chunk: Uint8Array | string): void {
    if (this.finished) throw new Error('parser already ended; call reset()');
    this.queue.append(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    this.run();
  }

  end(): void {
    if (this.finished) return;
    this.finished = true;
    this.run();
    this.finishBatch();
  }

  reset(): void {
    this.queue.resetState();
    this.occurrences.clear();
    this.previewKilns = [];
    this.finished = false;
    this.bomChecked = false;
    this.sawKiln = false;
    this.batchClosed = false;
    this.pos = { byteOffset: 0, line: 1, column: 1 };
    this.state = 'idle';
    this.kiln = null;
    this.kilnCounter = 0;
    this.noteCounter = 0;
    this.recordKind = 'unknown';
    this.pendingDiag = null;
    this.pNote = null;
    this.pRecipe = null;
    this.note = null;
    this.noteId = -1;
    this.junkStart = null;
    this.resetToken();
  }

  /**
   * Bytes the parser is currently holding, including consumed bytes kept alive
   * so the record in progress can report its exact source. Exposed for memory
   * tests; normally this is one partial record plus the latest read.
   */
  retainedBytes(): number {
    return this.queue.retainedBytes();
  }

  preview(): PreviewSnapshot {
    return {
      phase: !this.sawKiln ? 'outside' : this.kiln ? 'in-kiln' : 'finished',
      kilns: this.retainPreview
        ? this.previewKilns.map((k) => ({
            ...k,
            confirmedTemperatures: k.confirmedTemperatures.slice(),
          }))
        : [],
      openKilnIndex: this.kiln ? this.kiln.index : null,
      inProgress: this.describeInProgress(),
    };
  }

  // ------------------------------------------------------------------ engine

  private run(): void {
    for (;;) {
      if (!this.bomChecked) {
        if (this.queue.length < 3 && !this.finished) return;
        this.bomChecked = true;
        if (isBom(this.queue.window(3))) this.consumePlain(3);
      }
      if (this.queue.length === 0 && !this.finished) return;
      const step = this.step();
      if (step !== 'progress') return;
    }
  }

  private step(): Step {
    if (this.queue.length === 0) return this.atEof();
    switch (this.state) {
      case 'idle':
        return this.stepIdle();
      case 'keyword':
        return this.stepKeyword();
      case 'after-keyword':
        return this.stepAfterKeyword();
      case 'kiln-name':
        return this.stepName('kiln');
      case 'end-name':
        return this.stepName('end');
      case 'sample-no':
        return this.stepSampleNo();
      case 'sample-temp':
        return this.stepSampleTemp();
      case 'recipe-range':
        return this.stepRecipeRange();
      case 'note-or-eol':
      case 'note-required':
        return this.stepNoteOrEol();
      case 'note':
        return this.stepNote();
      case 'note-tail':
        return this.stepNoteTail();
      case 'expect-eol':
        return this.stepExpectEol();
      case 'discard':
        return this.stepDiscard();
      case 'junk':
        return this.stepJunk();
    }
  }

  private atEof(): Step {
    switch (this.state) {
      case 'idle':
        return 'done';
      case 'keyword':
        return this.stepKeyword();
      case 'after-keyword':
        return this.stepAfterKeyword();
      case 'kiln-name':
        return this.stepName('kiln');
      case 'end-name':
        return this.stepName('end');
      case 'sample-no':
        return this.stepSampleNo();
      case 'sample-temp':
        return this.stepSampleTemp();
      case 'recipe-range':
        return this.stepRecipeRange();
      case 'note-or-eol':
      case 'note-required':
        return this.stepNoteOrEol();
      case 'note':
        return this.stepNote();
      case 'note-tail':
      case 'expect-eol':
        return this.finishRecord();
      case 'discard':
        this.completeDiscard(clonePos(this.contentEnd));
        return 'done';
      case 'junk':
        this.completeJunk(clonePos(this.pos));
        return 'done';
    }
  }

  // -------------------------------------------------------------------- idle

  private stepIdle(): Step {
    const head = this.queue.head();
    const byte = head[0]!;
    if (isSpaceOrTab(byte)) {
      let i = 0;
      while (i < head.length && isSpaceOrTab(head[i]!)) i += 1;
      this.consumePlain(i);
      return 'progress';
    }
    if (isLineBreak(byte)) {
      return this.consumeTerminator() === 'wait' ? 'wait' : 'progress';
    }
    this.beginRecord();
    return 'progress';
  }

  private beginRecord(): void {
    this.recordStart = clonePos(this.pos);
    this.recordStartOffset = this.queue.offset;
    this.contentEnd = clonePos(this.pos);
    this.contentEndOffset = this.queue.offset;
    this.rawAvailable = true;
    this.recordKind = 'unknown';
    this.pendingDiag = null;
    this.pNote = null;
    this.pRecipe = null;
    this.note = null;
    this.junkStart = null;
    this.queue.holdFrom(this.recordStartOffset);
    this.resetToken();
    this.state = 'keyword';
  }

  // ---------------------------------------------------------------- keywords

  private stepKeyword(): Step {
    const read = this.readToken();
    if (read === 'wait') return 'wait';
    if (read === 'overflow') {
      this.discardLine('unknown_line', 'error', 'line type is too long');
      return 'progress';
    }
    const keyword = this.tokenText();
    this.resetToken();
    this.recordKind =
      keyword === 'kiln' || keyword === 'end' || keyword === 'sample' || keyword === 'recipe'
        ? keyword
        : 'unknown';
    this.state = 'after-keyword';
    return 'progress';
  }

  private stepAfterKeyword(): Step {
    this.skipSpaces();
    switch (this.recordKind) {
      case 'kiln':
        this.state = 'kiln-name';
        return 'progress';
      case 'end':
        this.state = 'end-name';
        return 'progress';
      case 'sample':
        if (!this.kiln) {
          this.discardLine('record_outside_kiln', 'error', 'sample line outside a kiln');
          return 'progress';
        }
        this.state = 'sample-no';
        return 'progress';
      case 'recipe':
        if (!this.kiln) {
          this.discardLine('record_outside_kiln', 'error', 'recipe line outside a kiln');
          return 'progress';
        }
        this.state = 'recipe-range';
        return 'progress';
      default:
        this.discardLine('unknown_line', 'error', 'unknown line type');
        return 'progress';
    }
  }

  private stepName(kind: 'kiln' | 'end'): Step {
    const read = this.readToken();
    if (read === 'wait') return 'wait';
    if (read === 'overflow') {
      this.discardLine(
        kind === 'kiln' ? 'malformed_header' : 'malformed_end',
        'error',
        kind === 'kiln' ? 'kiln number is too long' : 'end number is too long',
      );
      return 'progress';
    }
    const name = this.tokenText();
    this.resetToken();
    if (!isBareToken(name)) {
      this.discardLine(
        kind === 'kiln' ? 'malformed_header' : 'malformed_end',
        'error',
        kind === 'kiln' ? 'kiln line must be `kiln <number>`' : 'end line must be `end <number>`',
      );
      return 'progress';
    }
    if (kind === 'kiln') this.pKilnName = name;
    else this.pEndName = name;
    this.state = 'expect-eol';
    return 'progress';
  }

  private stepSampleNo(): Step {
    const read = this.readToken();
    if (read === 'wait') return 'wait';
    if (read === 'overflow') {
      this.discardLine('malformed_sample', 'error', 'sample number is too long');
      return 'progress';
    }
    const raw = this.tokenText();
    this.resetToken();
    const value = parseSampleNumber(raw);
    if (value === null) {
      this.discardLine('bad_sample_number', 'error', `invalid sample number: ${raw}`);
      return 'progress';
    }
    this.pSampleNo = raw;
    this.pSampleValue = value;
    this.skipSpaces();
    this.state = 'sample-temp';
    return 'progress';
  }

  private stepSampleTemp(): Step {
    const read = this.readToken();
    if (read === 'wait') return 'wait';
    if (read === 'overflow') {
      this.discardLine('malformed_sample', 'error', 'temperature is too long');
      return 'progress';
    }
    const raw = this.tokenText();
    this.resetToken();
    const value = parseTemperature(raw);
    if (value === null) {
      this.discardLine('bad_temperature', 'error', `invalid temperature: ${raw}`);
      return 'progress';
    }
    this.pTempC = value;
    this.pTempRaw = raw;
    this.skipSpaces();
    this.noteKind = 'sample-note';
    this.state = 'note-or-eol';
    return 'progress';
  }

  private stepRecipeRange(): Step {
    const read = this.readToken();
    if (read === 'wait') return 'wait';
    if (read === 'overflow') {
      this.discardLine('malformed_recipe', 'error', 'recipe range is too long');
      return 'progress';
    }
    const raw = this.tokenText();
    this.resetToken();
    const effective = parseRecipeRange(raw);
    if (!effective) {
      this.discardLine('bad_recipe_range', 'error', `invalid recipe range: ${raw}`);
      return 'progress';
    }
    this.pRecipe = effective;
    this.skipSpaces();
    this.noteKind = 'recipe-body';
    this.state = 'note-required';
    return 'progress';
  }

  // ------------------------------------------------------- note-or-eol states

  private stepNoteOrEol(): Step {
    const required = this.state === 'note-required';
    // Separator whitespace may be split across chunks; consume it here so the
    // decision below always looks at a meaningful byte.
    this.skipSpaces();
    const byte = this.queue.peek(0);
    if (byte === -1) {
      if (!this.finished) return 'wait';
      if (required) {
        this.discardLine('malformed_recipe', 'error', 'recipe needs a quoted body');
        return 'progress';
      }
      return this.finishRecord();
    }
    if (byte === 0x22) {
      this.openNote();
      return 'progress';
    }
    if (isLineBreak(byte)) {
      if (required) {
        this.discardLine('malformed_recipe', 'error', 'recipe needs a quoted body');
        return 'progress';
      }
      return this.consumeTerminator() === 'wait' ? 'wait' : this.finishRecord();
    }
    if (required) {
      this.discardLine('malformed_recipe', 'error', 'recipe needs a quoted body');
      return 'progress';
    }
    this.discardLine('malformed_sample', 'error', 'unexpected text after the temperature');
    return 'progress';
  }

  private stepExpectEol(): Step {
    this.skipSpaces();
    const byte = this.queue.peek(0);
    if (byte === -1) {
      if (!this.finished) return 'wait';
      return this.finishRecord();
    }
    if (isLineBreak(byte)) {
      return this.consumeTerminator() === 'wait' ? 'wait' : this.finishRecord();
    }
    const code: DiagnosticCode =
      this.recordKind === 'kiln'
        ? 'malformed_header'
        : this.recordKind === 'end'
          ? 'malformed_end'
          : this.recordKind === 'sample'
            ? 'malformed_sample'
            : 'malformed_recipe';
    this.discardLine(code, 'error', 'unexpected text at the end of the line');
    return 'progress';
  }

  // -------------------------------------------------------------------- note

  private openNote(): void {
    const openOffset = this.queue.offset;
    this.noteOpenPos = clonePos(this.pos);
    this.noteContentStart = openOffset + 1;
    this.noteId = this.noteCounter++;
    this.noteChunkIndex = 0;
    this.noteLineStart = false;
    this.note = new NoteAccumulator({
      inlineLimit: this.inlineLimit,
      pieceBytes: this.pieceBytes,
      openOffset,
      callbacks: {
        onOpen: (offset) => {
          this.rawAvailable = false;
          this.queue.holdFrom(null);
          const kiln = this.kiln;
          const start = this.noteOpenPos!;
          this.emit({
            type: 'note-open',
            noteId: this.noteId,
            kind: this.noteKind,
            kilnIndex: kiln ? kiln.index : -1,
            byteOffset: offset,
            range: { start: clonePos(start), end: nextColumn(start) },
          });
        },
        onChunk: (piece: NotePiece) => {
          this.emit({
            type: 'note-chunk',
            noteId: this.noteId,
            index: this.noteChunkIndex++,
            text: piece.text,
            raw: piece.raw,
            sourceRange: { start: piece.start, end: piece.end },
          });
        },
        onClose: (status, rawBytes) => {
          this.emit({ type: 'note-close', noteId: this.noteId, status, rawBytes });
        },
      },
    });
    this.consumeContent(1);
    this.state = 'note';
  }

  private stepNote(): Step {
    if (this.noteLineStart) {
      const recovery = this.peekRecovery();
      if (recovery === 'wait') return 'wait';
      if (recovery === 'kiln') {
        this.abortNote('unterminated_note', 'note was not closed before the next kiln line');
        return 'progress';
      }
      this.noteLineStart = false;
    }

    if (this.queue.length === 0) {
      if (!this.finished) return 'wait';
      return this.noteAtEof();
    }

    // Scan the contiguous segment first; only a byte-level construct (escape,
    // doubled quote, line break) needs a window that may cross segments, and
    // those need at most a handful of bytes.
    const head = this.queue.head();
    const byte = head[0]!;

    if (byte === 0x22) {
      const next = this.queue.peek(1);
      if (next === 0x22) {
        this.addNoteAtom('"', '""', 2);
        return 'progress';
      }
      if (next === -1 && !this.finished) return 'wait';
      return this.closeNote();
    }
    if (byte === 0x5c) {
      // The longest escape is `\u{10FFFF}` (10 bytes); a window this wide
      // resolves it even when the input splits right after the backslash.
      const view = head.length >= ESCAPE_LOOKAHEAD ? head : this.queue.window(ESCAPE_LOOKAHEAD);
      const escape = this.parseEscape(view, 0);
      if (escape === null) return 'wait';
      this.addNoteAtom(escape.text, escape.raw, escape.bytes, escape.bad);
      return 'progress';
    }
    if (byte === 0x0a) {
      this.addNoteAtom('\n', '\n', 1);
      this.noteLineStart = true;
      return 'progress';
    }
    if (byte === 0x0d) {
      const next = this.queue.peek(1);
      if (next === -1 && !this.finished) return 'wait';
      if (next === 0x0a) {
        this.addNoteAtom('\n', '\r\n', 2);
      } else {
        this.addNoteAtom('\n', '\r', 1);
      }
      this.noteLineStart = true;
      return 'progress';
    }

    const run = safeRunLength(head, 0, SCAN_SLICE, isNoteSpecial);
    if (run > 0) {
      this.addNotePlain(run);
      return 'progress';
    }
    // Invalid or incomplete UTF-8 at the head of the queue. When the head is
    // only a fragment, widen the window so a sequence split across segments is
    // decoded as one code point rather than a replacement.
    const view = head.length >= 4 ? head : this.queue.window(4);
    if (!this.finished) {
      const need = sequenceLength(view[0]!);
      if (need > view.length) return 'wait';
    }
    const cp = decodeAt(view, 0);
    const text = cp ? cp.text : '�';
    const bytes = cp ? cp.bytes : 1;
    this.note!.addAtom(text, text, this.queue.offset, bytes);
    this.consumeContent(bytes);
    return 'progress';
  }

  private addNotePlain(length: number): void {
    const start = this.queue.offset;
    const head = this.queue.head();
    const bytes = length <= head.length ? head.subarray(0, length) : this.queue.bytesFrom(start, start + length);
    this.note!.addPlain(Buffer.from(bytes).toString('utf8'), start, length);
    this.consumeContent(length);
  }

  private addNoteAtom(text: string, raw: string, bytes: number, bad = false): void {
    const start = this.queue.offset;
    const startPos = clonePos(this.pos);
    this.note!.addAtom(text, raw, start, bytes);
    this.consumeContent(bytes);
    if (bad) {
      const end = this.pos;
      this.emitDiagnostic(
        'bad_escape',
        'warning',
        'unknown escape in note, kept verbatim',
        startPos,
        end,
        this.kiln,
      );
    }
  }

  private closeNote(): Step {
    const quoteOffset = this.queue.offset;
    this.consumeContent(1);
    const acc = this.note!;
    const result = acc.finish('ok');
    const rawBytes = quoteOffset - this.noteContentStart;
    let field: NoteField;
    if (result.streamed) {
      field = { streamed: true, kind: this.noteKind, id: this.noteId, rawBytes };
    } else {
      const raw = this.rawAvailable
        ? this.queue.textFrom(this.noteContentStart, quoteOffset)
        : '';
      field = { streamed: false, kind: this.noteKind, raw, value: result.value, rawBytes };
    }
    this.pNote = field;
    this.note = null;
    this.noteLineStart = false;
    this.state = 'note-tail';
    return 'progress';
  }

  private noteAtEof(): Step {
    this.abortNote('unterminated_note', 'note is not closed before end of input');
    return 'done';
  }

  private abortNote(code: DiagnosticCode, message: string): void {
    if (!this.note) return;
    const rawBytes = Math.max(0, this.queue.offset - this.noteContentStart);
    this.note.finish('error', rawBytes);
    this.note = null;
    if (!this.rawAvailable) {
      // The note was streamed; its pieces are already delivered.
    }
    const end = clonePos(this.pos);
    this.emitDiagnostic(code, 'error', message, this.noteOpenPos ?? this.recordStart, end, this.kiln);
    this.dropRecord();
    this.state = 'idle';
  }

  private stepNoteTail(): Step {
    this.skipSpaces();
    const byte = this.queue.peek(0);
    if (byte === -1) {
      if (!this.finished) return 'wait';
      return this.finishRecord();
    }
    if (isLineBreak(byte)) {
      return this.consumeTerminator() === 'wait' ? 'wait' : this.finishRecord();
    }
    this.junkStart = clonePos(this.pos);
    this.finishRecord();
    this.state = 'junk';
    return 'progress';
  }

  private stepJunk(): Step {
    const head = this.queue.head();
    let i = 0;
    while (i < head.length && !isLineBreak(head[i]!)) i += 1;
    if (i > 0) this.consumePlain(i);
    if (i < head.length) {
      // Record the end of the stray text before the terminator is consumed.
      const end = clonePos(this.pos);
      if (this.consumeTerminator() === 'wait') return 'wait';
      this.completeJunk(end);
      return 'progress';
    }
    return 'progress';
  }

  private completeJunk(end: Pos): void {
    const start = this.junkStart;
    this.junkStart = null;
    if (start) {
      this.emitDiagnostic(
        'junk_after_note',
        'warning',
        'text after the closing quote is not part of the note',
        start,
        end,
        this.kiln,
      );
    }
    this.state = 'idle';
  }

  // ----------------------------------------------------------------- discard

  private discardLine(code: DiagnosticCode, severity: Severity, message: string): void {
    this.pendingDiag = {
      code,
      severity,
      message,
      start: clonePos(this.recordStart),
    };
    this.rawAvailable = false;
    this.queue.holdFrom(null);
    this.state = 'discard';
  }

  private stepDiscard(): Step {
    const head = this.queue.head();
    let i = 0;
    while (i < head.length && !isLineBreak(head[i]!)) i += 1;
    if (i > 0) this.consumeContent(i);
    if (i < head.length) {
      const end = clonePos(this.pos);
      if (this.consumeTerminator() === 'wait') return 'wait';
      this.completeDiscard(end);
      return 'progress';
    }
    return 'progress';
  }

  private completeDiscard(end: Pos): void {
    const diag = this.pendingDiag;
    this.pendingDiag = null;
    this.state = 'idle';
    if (diag) {
      this.emitDiagnostic(diag.code, diag.severity, diag.message, diag.start, end, this.kiln);
    }
    this.dropRecord();
  }

  // ------------------------------------------------------------- record ends

  private finishRecord(): Step {
    this.finishRecordNow();
    this.state = 'idle';
    return 'progress';
  }

  private finishRecordNow(): void {
    const raw = this.rawAvailable
      ? this.queue.textFrom(this.recordStartOffset, this.contentEndOffset)
      : null;
    const rawBytes = this.contentEndOffset - this.recordStartOffset;
    const range = { start: clonePos(this.recordStart), end: clonePos(this.contentEnd) };

    switch (this.recordKind) {
      case 'kiln':
        this.confirmKiln(raw, range);
        break;
      case 'end':
        this.confirmEnd(raw, range);
        break;
      case 'sample':
        this.confirmSample(raw, rawBytes, range);
        break;
      case 'recipe':
        this.confirmRecipe(raw, rawBytes, range);
        break;
      default:
        break;
    }
    this.dropRecord();
  }

  private confirmKiln(raw: string | null, range: { start: Pos; end: Pos }): void {
    if (this.kiln) {
      const previous = this.kiln;
      this.emitDiagnostic(
        'missing_kiln_end',
        'error',
        `kiln ${previous.kilnNo} was not closed before kiln ${this.pKilnName}`,
        previous.lastRecordEnd,
        this.recordStart,
        previous,
      );
      this.closeKiln(previous, 'damaged');
      this.kiln = null;
    }
    const temperatures: number[] = [];
    const kiln: KilnState = {
      index: this.kilnCounter++,
      kilnNo: this.pKilnName,
      temperatures,
      sampleCount: 0,
      recipeCount: 0,
      recipes: [],
      confirmedThrough: clonePos(this.contentEnd),
      lastRecordEnd: clonePos(this.contentEnd),
    };
    this.kiln = kiln;
    this.sawKiln = true;
    if (this.retainPreview) {
      this.previewKilns.push({
        index: kiln.index,
        kilnNo: kiln.kilnNo,
        status: 'open',
        confirmedTemperatures: temperatures,
        sampleCount: 0,
        recipeCount: 0,
      });
    }
    this.emit({
      type: 'kiln-start',
      kilnIndex: kiln.index,
      kilnNo: kiln.kilnNo,
      range,
      raw: raw ?? '',
    });
  }

  private confirmEnd(raw: string | null, range: { start: Pos; end: Pos }): void {
    const kiln = this.kiln;
    if (!kiln) {
      this.emitDiagnostic(
        'stray_kiln_end',
        'warning',
        'end line without an open kiln',
        this.recordStart,
        this.contentEnd,
        null,
      );
      return;
    }
    if (this.pEndName !== kiln.kilnNo) {
      this.emitDiagnostic(
        'kiln_end_mismatch',
        'error',
        `end line ${this.pEndName || '(missing)'} does not match open kiln ${kiln.kilnNo}`,
        this.recordStart,
        this.contentEnd,
        kiln,
      );
      this.closeKiln(kiln, 'damaged');
      this.kiln = null;
      return;
    }
    kiln.confirmedThrough = clonePos(this.contentEnd);
    kiln.lastRecordEnd = clonePos(this.contentEnd);
    this.closeKiln(kiln, 'ok', { range, raw: raw ?? '' });
    this.kiln = null;
  }

  private confirmSample(
    raw: string | null,
    rawBytes: number,
    range: { start: Pos; end: Pos },
  ): void {
    const kiln = this.kiln;
    if (!kiln) return;
    const duplicate = this.classifyDuplicate(kiln, this.pSampleValue);
    const recipes = this.matchingRecipes(kiln, this.pSampleValue);
    const index = kiln.sampleCount;
    kiln.sampleCount += 1;
    kiln.temperatures.push(this.pTempC);
    kiln.confirmedThrough = clonePos(this.contentEnd);
    kiln.lastRecordEnd = clonePos(this.contentEnd);
    if (this.retainPreview) {
      const preview = this.previewKilns[kiln.index];
      if (preview) preview.sampleCount = kiln.sampleCount;
    }
    this.emit({
      type: 'sample',
      kilnIndex: kiln.index,
      kilnNo: kiln.kilnNo,
      index,
      sampleNo: this.pSampleNo,
      sampleValue: this.pSampleValue,
      tempC: this.pTempC,
      tempRaw: this.pTempRaw,
      note: this.pNote ?? {
        streamed: false,
        kind: 'sample-note',
        raw: '',
        value: '',
        rawBytes: 0,
      },
      duplicate: duplicate.kind,
      duplicateOfKilnIndex: duplicate.kilnIndex,
      recipes,
      range,
      raw,
      rawBytes,
      line: this.recordStart.line,
    });
  }

  private confirmRecipe(
    raw: string | null,
    rawBytes: number,
    range: { start: Pos; end: Pos },
  ): void {
    const kiln = this.kiln;
    if (!kiln || !this.pRecipe) return;
    const index = kiln.recipeCount;
    kiln.recipeCount += 1;
    kiln.recipes.push(this.pRecipe);
    kiln.confirmedThrough = clonePos(this.contentEnd);
    kiln.lastRecordEnd = clonePos(this.contentEnd);
    if (this.retainPreview) {
      const preview = this.previewKilns[kiln.index];
      if (preview) preview.recipeCount = kiln.recipeCount;
    }
    this.emit({
      type: 'recipe',
      kilnIndex: kiln.index,
      kilnNo: kiln.kilnNo,
      index,
      effective: this.pRecipe,
      body: this.pNote ?? {
        streamed: false,
        kind: 'recipe-body',
        raw: '',
        value: '',
        rawBytes: 0,
      },
      range,
      raw,
      rawBytes,
    });
  }

  private dropRecord(): void {
    this.queue.holdFrom(null);
    this.rawAvailable = false;
    this.pNote = null;
    this.pRecipe = null;
    this.pendingDiag = null;
    this.state = 'idle';
  }

  private finishBatch(): void {
    if (this.batchClosed) return;
    this.batchClosed = true;
    if (this.kiln) {
      const kiln = this.kiln;
      this.emitDiagnostic(
        'missing_kiln_end',
        'error',
        `kiln ${kiln.kilnNo} has no end line before end of input`,
        kiln.lastRecordEnd,
        this.pos,
        kiln,
      );
      this.closeKiln(kiln, 'missing');
      this.kiln = null;
    }
  }

  // ---------------------------------------------------------------- helpers

  /**
   * Read one token. Leading spaces and tabs are skipped first, so callers can
   * move straight from one field to the next. Both the skipping and the token
   * itself may straddle any number of chunk boundaries; the method only waits
   * when the next byte is genuinely unknown.
   */
  private readToken(): 'done' | 'wait' | 'overflow' {
    for (;;) {
      const head = this.queue.head();
      if (head.length === 0) {
        if (!this.finished) return 'wait';
        return this.tokenOverflow ? 'overflow' : 'done';
      }
      let skip = 0;
      if (this.tokenBytes.length === 0) {
        while (skip < head.length && isSpaceOrTab(head[skip]!)) skip += 1;
        if (skip > 0) {
          this.consumePlain(skip);
          continue;
        }
      }
      let i = 0;
      while (i < head.length && !isTokenDelimiter(head[i]!)) {
        if (this.tokenBytes.length < MAX_TOKEN_BYTES) {
          this.tokenBytes.push(head[i]!);
        } else if (!this.tokenOverflow) {
          this.tokenOverflow = true;
          this.rawAvailable = false;
          this.queue.holdFrom(null);
        }
        i += 1;
      }
      if (i > 0) this.consumeContent(i);
      if (i < head.length) {
        // The delimiter is inside this segment: the token is complete.
        return this.tokenOverflow ? 'overflow' : 'done';
      }
      // The whole segment was token bytes; check the next segment.
    }
  }

  private tokenText(): string {
    return Buffer.from(this.tokenBytes).toString('utf8');
  }

  private resetToken(): void {
    this.tokenBytes = [];
    this.tokenOverflow = false;
  }

  /**
   * Consume spaces and tabs across segment boundaries. Never waits: the caller
   * moves to the next state and that state handles an empty queue, so a chunk
   * boundary inside a whitespace run cannot strand a partially advanced record.
   */
  private skipSpaces(): void {
    for (;;) {
      const head = this.queue.head();
      if (head.length === 0) return;
      let i = 0;
      while (i < head.length && isSpaceOrTab(head[i]!)) i += 1;
      if (i === 0) return;
      this.consumePlain(i);
      if (i < head.length) return;
    }
  }

  /** Consume one LF, CRLF or lone CR. */
  private consumeTerminator(): 'progress' | 'wait' {
    const byte = this.queue.peek(0);
    if (byte === -1) return 'wait';
    if (byte === 0x0a) {
      this.consumePlain(1);
      return 'progress';
    }
    if (byte === 0x0d) {
      const next = this.queue.peek(1);
      if (next === 0x0a) {
        this.consumePlain(2);
        return 'progress';
      }
      if (next === -1 && !this.finished) return 'wait';
      this.consumePlain(1);
      return 'progress';
    }
    return 'progress';
  }

  /** Consume bytes, advancing the position, across segment boundaries. */
  private consumePlain(length: number): void {
    if (length <= 0) return;
    const head = this.queue.head();
    // A run crossing segments is copied so a CR and its LF are never counted
    // as two separate line breaks.
    const bytes = length <= head.length ? head.subarray(0, length) : this.queue.window(length);
    this.pos = advanceBytes(this.pos, bytes);
    this.queue.consume(bytes.length);
  }

  /** Consume bytes and extend the record's confirmed content end. */
  private consumeContent(length: number): void {
    this.consumePlain(length);
    this.contentEnd = clonePos(this.pos);
    this.contentEndOffset = this.queue.offset;
  }

  private emit(event: ParseEvent): void {
    if (this.onEvent) this.onEvent(event);
  }

  private emitDiagnostic(
    code: DiagnosticCode,
    severity: Severity,
    message: string,
    start: Pos,
    end: Pos,
    kiln: KilnState | null,
  ): void {
    const diagnostic: Diagnostic = {
      code,
      severity,
      message,
      range: { start: clonePos(start), end: clonePos(end) },
      confirmedThrough: clonePos(kiln ? kiln.confirmedThrough : start),
      kilnIndex: kiln ? kiln.index : null,
      kilnNo: kiln ? kiln.kilnNo : null,
    };
    this.emit({ type: 'diagnostic', diagnostic });
  }

  private closeKiln(
    kiln: KilnState,
    status: 'ok' | 'damaged' | 'missing',
    endInfo?: { range: { start: Pos; end: Pos }; raw: string },
  ): void {
    if (this.retainPreview) {
      const preview = this.previewKilns[kiln.index];
      if (preview) preview.status = status;
    }
    this.emit({
      type: 'kiln-end',
      kilnIndex: kiln.index,
      kilnNo: kiln.kilnNo,
      status,
      range: endInfo ? endInfo.range : null,
      raw: endInfo ? endInfo.raw : null,
      confirmedTemperatures: kiln.temperatures.slice(),
      sampleCount: kiln.sampleCount,
      recipeCount: kiln.recipeCount,
    });
  }

  private classifyDuplicate(
    kiln: KilnState,
    sampleValue: number,
  ): { kind: DuplicateKind; kilnIndex: number | null } {
    if (!this.trackDuplicates) return { kind: 'none', kilnIndex: null };
    const lastKiln = this.occurrences.get(sampleValue);
    this.occurrences.set(sampleValue, kiln.index);
    if (lastKiln === undefined) return { kind: 'none', kilnIndex: null };
    return {
      kind: lastKiln === kiln.index ? 'same-kiln' : 'other-kiln',
      kilnIndex: lastKiln,
    };
  }

  private matchingRecipes(kiln: KilnState, sampleValue: number): number[] {
    const matches: number[] = [];
    for (let i = 0; i < kiln.recipes.length; i++) {
      if (recipeCovers(kiln.recipes[i]!, sampleValue)) matches.push(i);
    }
    return matches;
  }

  /**
   * Inside a note that reached the start of a new line, decide whether the line
   * is exactly a `kiln <number>` header. A well-formed note closes with a quote
   * before any such line, so this only fires for a note missing its closing
   * quote and gives it a deterministic point to resume from.
   *
   * The test is deliberately strict — exactly two tokens, nothing else on the
   * line — so note text such as `kiln 5 speed` stays data. An `end` line is
   * never a resume point: an end marker inside a note is data, which is the
   * whole reason records used to leak into the previous kiln.
   */
  private peekRecovery(): 'kiln' | null | 'wait' {
    let i = 0;
    /** Peek the byte at the cursor without advancing. */
    const at = (): number => this.queue.peek(i);

    const word = 'kiln';
    for (let k = 0; k < word.length; k++, i++) {
      const byte = at();
      if (byte === -1) return this.finished ? null : 'wait';
      if (byte !== word.charCodeAt(k)) return null;
    }
    // At least one space or tab.
    let spaces = 0;
    for (;; i++) {
      const byte = at();
      if (byte === -1) return this.finished ? null : 'wait';
      if (isSpaceOrTab(byte)) {
        spaces += 1;
        if (spaces > 16) return null;
        continue;
      }
      if (byte === 0x22 || isLineBreak(byte)) return null;
      break;
    }
    // A bare number token, at most a short header's worth of bytes.
    let nameBytes = 0;
    for (;; i++) {
      const byte = at();
      if (byte === -1) {
        if (!this.finished) return 'wait';
        return nameBytes > 0 ? 'kiln' : null;
      }
      if (isSpaceOrTab(byte)) break;
      if (byte === 0x22) return null;
      if (isLineBreak(byte)) return nameBytes > 0 ? 'kiln' : null;
      nameBytes += 1;
      if (nameBytes > 64) return null;
    }
    // Only trailing whitespace may follow before the line break.
    for (;; i++) {
      const byte = at();
      if (byte === -1) return this.finished ? 'kiln' : 'wait';
      if (isSpaceOrTab(byte)) continue;
      if (isLineBreak(byte)) return 'kiln';
      return null;
    }
  }

  private describeInProgress(): PreviewSnapshot['inProgress'] {
    if (!this.kiln) return null;
    if (this.state === 'note') {
      return {
        kind: 'note',
        sampleNo: this.recordKind === 'sample' ? this.pSampleNo || null : null,
        temperature: this.recordKind === 'sample' ? this.pTempC : null,
        noteKind: this.noteKind,
      };
    }
    if (this.state === 'sample-no' || this.state === 'sample-temp' || this.state === 'note-or-eol') {
      return {
        kind: 'sample',
        sampleNo: this.pSampleNo || null,
        temperature: this.state === 'note-or-eol' ? this.pTempC : null,
        noteKind: null,
      };
    }
    if (this.state === 'recipe-range' || this.state === 'note-required') {
      return { kind: 'recipe', sampleNo: null, temperature: null, noteKind: null };
    }
    return { kind: 'kiln-header', sampleNo: null, temperature: null, noteKind: null };
  }

  // --------------------------------------------------------------- escapes

  private parseEscape(head: Uint8Array, index: number): EscapeResult | null {
    const avail = head.length - index;
    if (avail < 2) {
      if (!this.finished) return null;
      return { text: '\\', raw: '\\', bytes: 1, bad: true };
    }
    const kind = head[index + 1]!;
    switch (kind) {
      case 0x6e:
        return atom('\n', head, index, 2);
      case 0x72:
        return atom('\r', head, index, 2);
      case 0x74:
        return atom('\t', head, index, 2);
      case 0x22:
        return atom('"', head, index, 2);
      case 0x5c:
        return atom('\\', head, index, 2);
      case 0x2f:
        return atom('/', head, index, 2);
      case 0x30:
        return atom('\0', head, index, 2);
      case 0x75:
        return this.parseUnicodeEscape(head, index);
      default:
        return this.parseUnknownEscape(head, index);
    }
  }

  private parseUnknownEscape(head: Uint8Array, index: number): EscapeResult | null {
    const next = head[index + 1]!;
    if (next < 0x80) {
      const raw = Buffer.from(head.subarray(index, index + 2)).toString('utf8');
      return { text: raw, raw, bytes: 2, bad: true };
    }
    const need = sequenceLength(next);
    if (need === 0) return { text: '\\', raw: '\\', bytes: 1, bad: true };
    if (index + 1 + need > head.length) {
      if (!this.finished) return null;
      return { text: '\\', raw: '\\', bytes: 1, bad: true };
    }
    for (let i = 1; i < need; i++) {
      if (!isContinuation(head[index + 1 + i]!)) {
        return { text: '\\', raw: '\\', bytes: 1, bad: true };
      }
    }
    const raw = Buffer.from(head.subarray(index, index + 1 + need)).toString('utf8');
    return { text: raw, raw, bytes: 1 + need, bad: true };
  }

  private parseUnicodeEscape(head: Uint8Array, index: number): EscapeResult | null {
    if (index + 2 >= head.length) {
      if (!this.finished) return null;
      return { text: '\\', raw: '\\', bytes: 1, bad: true };
    }
    const brace = head[index + 2]!;
    if (brace === 0x7b /* { */) {
      const maxEnd = index + 3 + 6;
      let end = index + 3;
      while (end < head.length && end <= maxEnd && head[end] !== 0x7d) end += 1;
      if (end >= head.length || head[end] !== 0x7d) {
        // Not resolvable yet if the brace form might still complete.
        if (end >= head.length && !this.finished && end <= maxEnd + 1) return null;
        if (end > maxEnd) return { text: '\\', raw: '\\', bytes: 1, bad: true };
        return { text: '\\', raw: '\\', bytes: 1, bad: true };
      }
      const hex = Buffer.from(head.subarray(index + 3, end)).toString('utf8');
      const raw = Buffer.from(head.subarray(index, end + 1)).toString('utf8');
      if (/^[0-9a-fA-F]{1,6}$/.test(hex)) {
        const code = parseInt(hex, 16);
        if (code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
          return { text: String.fromCodePoint(code), raw, bytes: end + 1 - index, bad: false };
        }
      }
      return { text: raw, raw, bytes: end + 1 - index, bad: true };
    }
    if (index + 6 > head.length) {
      if (!this.finished) return null;
      return { text: '\\', raw: '\\', bytes: 1, bad: true };
    }
    const hex = Buffer.from(head.subarray(index + 2, index + 6)).toString('utf8');
    if (/^[0-9a-fA-F]{4}$/.test(hex)) {
      const code = parseInt(hex, 16);
      if (!(code >= 0xd800 && code <= 0xdfff)) {
        const raw = Buffer.from(head.subarray(index, index + 6)).toString('utf8');
        return { text: String.fromCharCode(code), raw, bytes: 6, bad: false };
      }
    }
    return { text: '\\', raw: '\\', bytes: 2, bad: true };
  }
}

function atom(text: string, head: Uint8Array, index: number, bytes: number): EscapeResult {
  const raw = Buffer.from(head.subarray(index, index + bytes)).toString('utf8');
  return { text, raw, bytes, bad: false };
}

function isTokenDelimiter(byte: number): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0d || byte === 0x0a;
}

function isNoteSpecial(byte: number): boolean {
  return byte === 0x22 || byte === 0x5c || byte === 0x0a || byte === 0x0d;
}

function isBareToken(text: string): boolean {
  return text.length > 0 && !/[\s"]/.test(text);
}
