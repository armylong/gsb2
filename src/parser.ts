/**
 * Streaming parser for illustration annotation sections.
 *
 * The parser is a resumable state machine over a Cursor. A step consumes only
 * characters whose interpretation is already settled by buffered bytes; when a
 * decision needs more input it returns without consuming, and the next push
 * resumes at exactly the same point. This is what makes any byte slicing of a
 * valid input produce identical records, positions and final revisions.
 *
 * One section:
 *
 *     ##figure FIG-12
 *     title = "冬夜海报"
 *     @ "作者备注……"
 *     revision r2 2026-01-04: "调整了光源"
 *     ##end FIG-12
 *
 * Values may be quoted, bare, or heredocs (`<<-TAG`). Text inside a value that
 * happens to look like a marker is data. An end line must repeat the image
 * number of its header; if it does not, the first contradicting range is
 * reported, earlier records are kept, and parsing resumes at the next
 * `##figure`, which is independent.
 */

import { Cursor } from './input';
import { Utf8StreamDecoder } from './utf8';
import { FieldWriter, FieldContext } from './field';
import { readEscape, isBareDelimiter, isSpace } from './scanner';
import { advancePosition, utf8ByteLength } from './bytes';
import type {
  Diagnostic,
  DiagnosticCode,
  FieldRole,
  OpenSegment,
  ParseEvent,
  ParserOptions,
  Pos,
  PreviewSnapshot,
  Range,
  RevisionEvent,
  RevisionRef,
  SectionEndEvent,
  SectionEndStatus,
  Severity,
  TextField,
} from './types';

export const DEFAULT_INLINE_LIMIT = 64 * 1024;
export const DEFAULT_CHUNK_BYTES = 16 * 1024;
const MAX_TOKEN_BYTES = 1024;
const MAX_CAPTURED_DIAGNOSTICS = 100;

type StepResult = 'progress' | 'wait';

type State =
  | 'top'
  | 'header-id'
  | 'body'
  | 'attribute-key'
  | 'attribute-after-key'
  | 'value-start'
  | 'value'
  | 'heredoc-header'
  | 'heredoc-body'
  | 'revision-version'
  | 'revision-after-version'
  | 'revision-colon'
  | 'end-marker'
  | 'after-record'
  | 'discard-line';

interface DiscardAction {
  then: 'body' | 'top' | 'damaged-end';
  marker?: Pos;
  markerRange?: Range;
  message?: string;
}

interface SectionState {
  index: number;
  imageNo: string;
  start: Pos;
  counts: { attributes: number; notes: number; revisions: number };
  finalRevision: RevisionRef | null;
  /** End of the last successfully completed record (or the header). */
  lastRecordEnd: Pos;
}

interface PendingRecord {
  role: FieldRole;
  lineStart: Pos;
  key: string;
  version: string | null;
  timestamp: string | null;
  valueStart: Pos;
  writer: FieldWriter | null;
}

type Toast =
  | { status: 'ok'; text: string; start: Pos; end: Pos; units: number }
  | { status: 'wait' }
  | { status: 'too-long'; start: Pos };

export class AnnotationParser {
  private readonly decoder = new Utf8StreamDecoder();
  private readonly cursor = new Cursor();
  private readonly inlineLimit: number;
  private readonly chunkBytes: number;
  private readonly onEvent: ((event: ParseEvent) => void) | undefined;
  private readonly captureDiagnostics: boolean;

  private state: State = 'top';
  private section: SectionState | null = null;
  private pending: PendingRecord | null = null;
  private sectionCounter = 0;
  private lineStart: Pos | null = null;
  private headerStart: Pos | null = null;
  private headerId: string | null = null;
  private endMarkerStart: Pos | null = null;
  private heredocTag = '';
  private heredocMidLine = false;
  private discardAction: DiscardAction | null = null;
  private discardEndMessage = '';

  private lastClosedSection: PreviewSnapshot['lastClosedSection'] = null;
  private closedSectionCount = 0;
  private errorCount = 0;
  private warningCount = 0;
  private capturedDiagnostics: Diagnostic[] = [];
  private fieldIdCounter = 0;
  private finished = false;
  private sawSection = false;
  private bomChecked = false;

  constructor(options: ParserOptions = {}) {
    this.inlineLimit = Math.max(0, options.inlineLimit ?? DEFAULT_INLINE_LIMIT);
    this.chunkBytes = Math.max(1, options.chunkBytes ?? DEFAULT_CHUNK_BYTES);
    this.onEvent = options.onEvent;
    this.captureDiagnostics = options.captureDiagnostics === true;
    this.fieldIdCounter = 0;
    this.cursor.onInvalid = (report) => {
      const start = report.start;
      const end = advancePosition(start, '�', report.span.byteLength);
      this.emitDiagnostic('invalid-utf8', 'error', 'invalid UTF-8 byte replaced with U+FFFD', {
        start: { ...start },
        end,
      });
    };
  }

  reset(): void {
    this.decoder.reset();
    this.cursor.reset();
    this.state = 'top';
    this.section = null;
    this.pending = null;
    this.sectionCounter = 0;
    this.lineStart = null;
    this.headerStart = null;
    this.headerId = null;
    this.endMarkerStart = null;
    this.heredocTag = '';
    this.heredocMidLine = false;
    this.lastClosedSection = null;
    this.closedSectionCount = 0;
    this.errorCount = 0;
    this.warningCount = 0;
    this.capturedDiagnostics = [];
    this.finished = false;
    this.sawSection = false;
    this.bomChecked = false;
    this.fieldIdCounter = 0;
  }

  write(chunk: Uint8Array | string): void {
    if (this.finished) throw new Error('parser already ended; call reset()');
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    const decoded = this.decoder.push(bytes);
    this.cursor.append(decoded.text, decoded.invalid);
    this.run();
  }

  end(): void {
    if (this.finished) return;
    this.finished = true;
    const decoded = this.decoder.finish();
    if (decoded.text.length > 0 || decoded.invalid.length > 0) {
      this.cursor.append(decoded.text, decoded.invalid);
    }
    this.cursor.markEof();
    this.run();
  }

  preview(): PreviewSnapshot {
    let phase: PreviewSnapshot['phase'];
    if (this.section) phase = 'in-section';
    else if (this.finished && this.sawSection) phase = 'finished';
    else phase = 'outside';
    const current = this.section
      ? {
          imageNo: this.section.imageNo as string | null,
          sectionIndex: this.section.index,
          attributes: this.section.counts.attributes,
          notes: this.section.counts.notes,
          revisions: this.section.counts.revisions,
          finalRevision: cloneRevision(this.section.finalRevision),
          openSegment: this.openSegment(),
          start: { ...this.section.start },
        }
      : null;
    return {
      phase,
      currentSection: current,
      closedSections: this.closedSectionCount,
      lastClosedSection: this.lastClosedSection
        ? {
            ...this.lastClosedSection,
            counts: { ...this.lastClosedSection.counts },
            finalRevision: cloneRevision(this.lastClosedSection.finalRevision),
          }
        : null,
      errorCount: this.errorCount,
      warningCount: this.warningCount,
      bytesConsumed: this.cursor.offsetNow,
    };
  }

  diagnostics(): Diagnostic[] {
    return this.capturedDiagnostics;
  }

  // --- driver ------------------------------------------------------------

  private run(): void {
    for (;;) {
      if (!this.bomChecked && this.cursor.offsetNow === 0) {
        if (this.cursor.peek() === '\uFEFF') this.cursor.consumeChars(1);
        this.bomChecked = true;
      }
      if (this.cursor.done) {
        this.handleInputEnd();
        return;
      }
      const beforeOffset = this.cursor.offsetNow;
      const beforeUnits = this.cursor.bufferedUnits;
      const beforeState = this.state;
      const result = this.step();
      if (result === 'wait') {
        // A step may have consumed the last buffered character and only then
        // discovered it needs more. At end of input there is no more.
        if (this.cursor.done) {
          this.handleInputEnd();
        }
        return;
      }
      if (
        this.cursor.offsetNow === beforeOffset &&
        this.cursor.bufferedUnits === beforeUnits &&
        this.state === beforeState
      ) {
        // Defensive: a step that reports progress without consuming anything
        // and without changing state would spin forever. Fail loudly instead.
        throw new Error(`parser made no progress in state "${beforeState}"`);
      }
    }
  }

  private step(): StepResult {
    switch (this.state) {
      case 'top':
        return this.stepTop();
      case 'header-id':
        return this.stepHeaderId();
      case 'body':
        return this.stepBody();
      case 'attribute-key':
        return this.stepAttributeKey();
      case 'attribute-after-key':
        return this.stepAttributeAfterKey();
      case 'value-start':
        return this.stepValueStart();
      case 'value':
        return this.stepValue();
      case 'heredoc-header':
        return this.stepHeredocHeader();
      case 'heredoc-body':
        return this.stepHeredocBody();
      case 'revision-version':
        return this.stepRevisionVersion();
      case 'revision-after-version':
        return this.stepRevisionAfterVersion();
      case 'revision-colon':
        return this.stepRevisionColon();
      case 'end-marker':
        return this.stepEndMarker();
      case 'after-record':
        return this.stepAfterRecord();
      case 'discard-line':
        return this.stepDiscardLine();
    }
  }

  // --- outside a section -------------------------------------------------

  private stepTop(): StepResult {
    this.skipSpaces();
    if (this.cursor.atEnd) return 'wait';
    const topBreak = this.cursor.lineBreak();
    if (topBreak === -1) return 'wait';
    if (topBreak !== 0) {
      this.cursor.consumeLineBreak();
      this.lineStart = null;
      return 'progress';
    }
    const figure = this.matchKeyword('##figure');
    if (figure === 'partial') return 'wait';
    if (figure === 'yes') {
      const boundary = this.keywordBoundary('##figure');
      if (boundary === 'wait') return 'wait';
      if (boundary === 'yes') {
        this.headerStart = this.cursor.position();
        this.cursor.consumeUnits('##figure'.length);
        this.state = 'header-id';
        return 'progress';
      }
      // "##figureX": not a header; fall through and skip the line.
    }
    // Comment or unrecognised line outside a section.
    this.beginDiscardLine({ then: 'top' });
    return 'progress';
  }

  private stepHeaderId(): StepResult {
    const start = this.headerStart;
    if (!start) throw new Error('header state without header start');
    this.skipSpaces();
    if (this.cursor.atEnd) return 'wait';
    const headerBreak = this.cursor.lineBreak();
    if (headerBreak === -1) return 'wait';
    if (headerBreak !== 0) {
      this.diagnostic('malformed-header', 'error', 'section header has no image number', this.rangeFrom(start));
      this.cursor.consumeLineBreak();
      this.headerStart = null;
      this.state = 'top';
      this.lineStart = null;
      return 'progress';
    }
    const token = this.readToken(MAX_TOKEN_BYTES);
    if (token.status === 'wait') return 'wait';
    if (token.status === 'too-long') {
      this.diagnostic('malformed-header', 'error', 'image number is too long', this.rangeFrom(start));
      this.headerStart = null;
      this.beginDiscardLine({ then: 'top' });
      return 'progress';
    }
    this.headerId = token.text;
    this.skipSpaces();
    if (this.cursor.done) {
      // A header line without a trailing newline is still a header.
      const headerStart = this.headerStart as Pos;
      this.headerStart = null;
      this.headerId = null;
      this.startSection(token.text, headerStart);
      return 'progress';
    }
    if (this.cursor.atEnd) return 'wait';
    const breakKind = this.cursor.lineBreak();
    if (breakKind === -1) return 'wait';
    if (breakKind === 0) {
      this.diagnostic(
        'malformed-header',
        'warning',
        'unexpected content after the image number; it was ignored',
        this.rangeFrom(this.cursor.position()),
      );
      this.headerStart = null;
      this.beginDiscardLine({ then: 'top' });
      return 'progress';
    }
    this.cursor.consumeLineBreak();
    const headerStart = this.headerStart as Pos;
    this.headerStart = null;
    this.headerId = null;
    this.startSection(token.text, headerStart);
    return 'progress';
  }

  private startSection(imageNo: string, start: Pos): void {
    this.section = {
      index: this.sectionCounter++,
      imageNo,
      start: { ...start },
      counts: { attributes: 0, notes: 0, revisions: 0 },
      finalRevision: null,
      lastRecordEnd: { ...start },
    };
    this.lineStart = null;
    this.sawSection = true;
    this.state = 'body';
    this.emit({
      type: 'section-start',
      sectionIndex: this.section.index,
      imageNo,
      position: { ...start },
      range: { start: { ...start }, end: this.cursor.position() },
    });
  }

  // --- at a line start inside a section ---------------------------------

  private stepBody(): StepResult {
    if (!this.lineStart) this.lineStart = this.cursor.position();
    const lineStart = this.lineStart;
    this.skipSpaces();
    if (this.cursor.atEnd) return 'wait';
    const bodyBreak = this.cursor.lineBreak();
    if (bodyBreak === -1) return 'wait';
    if (bodyBreak !== 0) {
      this.cursor.consumeLineBreak();
      this.lineStart = null;
      return 'progress';
    }

    const ch = this.cursor.peek() as string;
    if (ch === '#') {
      const figure = this.matchKeyword('##figure');
      if (figure === 'partial') return 'wait';
      if (figure === 'yes') {
        const boundary = this.keywordBoundary('##figure');
        if (boundary === 'wait') return 'wait';
        if (boundary === 'yes') {
          this.closeSection(
            'damaged-end',
            'missing-end-marker',
            `expected "##end ${this.section?.imageNo ?? ''}" but the next section header starts here`,
            lineStart,
            { start: { ...lineStart }, end: this.cursor.position() },
          );
          return 'progress';
        }
      }
      const end = this.matchKeyword('##end');
      if (end === 'partial') return 'wait';
      if (end === 'yes') {
        this.endMarkerStart = this.cursor.position();
        this.cursor.consumeUnits('##end'.length);
        this.state = 'end-marker';
        return 'progress';
      }
      this.beginDiscardLine({ then: 'body' });
      return 'progress';
    }

    if (ch === '@') {
      this.cursor.consumeUnits(1);
      this.skipSpaces();
      this.pending = {
        role: 'note',
        lineStart: { ...lineStart },
        key: '',
        version: null,
        timestamp: null,
        valueStart: this.cursor.position(),
        writer: null,
      };
      this.state = 'value-start';
      return 'progress';
    }

    const revision = this.matchKeyword('revision');
    if (revision === 'partial') return 'wait';
    if (revision === 'yes') {
      const boundary = this.keywordBoundary('revision');
      if (boundary === 'wait') return 'wait';
      if (boundary === 'yes') {
        this.cursor.consumeUnits('revision'.length);
        this.pending = {
          role: 'revision',
          lineStart: { ...lineStart },
          key: '',
          version: null,
          timestamp: null,
          valueStart: this.cursor.position(),
          writer: null,
        };
        this.state = 'revision-version';
        return 'progress';
      }
    }

    this.pending = {
      role: 'attribute',
      lineStart: { ...lineStart },
      key: '',
      version: null,
      timestamp: null,
      valueStart: this.cursor.position(),
      writer: null,
    };
    this.state = 'attribute-key';
    return 'progress';
  }

  private stepAttributeKey(): StepResult {
    const pending = this.requirePending();
    const keyScan = this.scanKey();
    if (keyScan.status === 'wait') return 'wait';
    if (keyScan.status === 'empty') {
      this.failRecord('malformed-attribute', 'expected an attribute, note, or revision');
      return 'progress';
    }
    pending.key = keyScan.text;
    if (keyScan.status === 'too-long') {
      this.failRecord('malformed-attribute', 'attribute name is too long');
      return 'progress';
    }
    if (keyScan.stop === 'equals') {
      // scanKey leaves the '=' at the cursor.
      this.cursor.consumeUnits(1);
      this.skipSpaces();
      pending.valueStart = this.cursor.position();
      this.state = 'value-start';
      return 'progress';
    }
    if (keyScan.stop === 'space') {
      this.state = 'attribute-after-key';
      return 'progress';
    }
    this.failRecord('malformed-attribute', 'attribute line ended without "="');
    return 'progress';
  }

  private stepAttributeAfterKey(): StepResult {
    const pending = this.requirePending();
    this.skipSpaces();
    if (this.cursor.atEnd) return 'wait';
    const afterKeyBreak = this.cursor.lineBreak();
    if (afterKeyBreak === -1) return 'wait';
    if (afterKeyBreak !== 0 || this.cursor.peek() !== '=') {
      this.failRecord('malformed-attribute', 'expected "=" after the attribute name');
      return 'progress';
    }
    this.cursor.consumeUnits(1);
    this.skipSpaces();
    pending.valueStart = this.cursor.position();
    this.state = 'value-start';
    return 'progress';
  }

  // --- value start -------------------------------------------------------

  private stepValueStart(): StepResult {
    const pending = this.requirePending();
    // Leading spaces belong to the syntax, not the value. Doing this here
    // keeps the state resumable when the line was cut right after "=".
    this.skipSpaces();
    pending.valueStart = this.cursor.position();
    if (this.cursor.atEnd) return 'wait';
    const breakKind = this.cursor.lineBreak();
    if (breakKind === -1) return 'wait';
    if (breakKind !== 0) {
      this.beginWriter(null);
      this.finishValue(true);
      this.state = 'body';
      this.lineStart = null;
      return 'progress';
    }
    const ch = this.cursor.peek() as string;
    if (ch === '"' || ch === "'") {
      this.beginWriter(ch as '"' | "'");
      this.cursor.consumeUnits(1);
      this.state = 'value';
      return 'progress';
    }
    const heredoc = this.matchKeyword('<<-');
    if (heredoc === 'partial') return 'wait';
    if (heredoc === 'yes') {
      this.beginWriter(null);
      this.cursor.consumeUnits(3);
      this.skipSpaces();
      this.state = 'heredoc-header';
      return 'progress';
    }
    this.beginWriter(null);
    this.state = 'value';
    return 'progress';
  }

  private beginWriter(quote: '"' | "'" | null): void {
    const pending = this.requirePending();
    const context: FieldContext = {
      role: pending.role,
      sectionIndex: this.section ? this.section.index : -1,
      imageNo: this.section ? this.section.imageNo : null,
      contentStart: this.cursor.position(),
      quote,
      heredocTag: null,
    };
    pending.valueStart = this.cursor.position();
    pending.writer = new FieldWriter(context, {
      inlineLimit: this.inlineLimit,
      chunkBytes: this.chunkBytes,
      emit: (event) => this.emit(event),
      allocateFieldId: () => this.fieldIdCounter++,
    });
  }

  private stepValue(): StepResult {
    const pending = this.requirePending();
    const writer = pending.writer;
    if (!writer) throw new Error('value state without writer');
    if (writer.kind === 'double' || writer.kind === 'single') {
      return this.scanQuoted(writer, writer.kind === 'double' ? '"' : "'");
    }
    return this.scanBare(writer);
  }

  private scanQuoted(writer: FieldWriter, quote: string): StepResult {
    for (;;) {
      if (this.cursor.atEnd) {
        if (this.cursor.isEof) {
          this.diagnostic(
            'unterminated-value',
            'error',
            'quoted value is not closed',
            { start: { ...this.requirePending().valueStart }, end: this.cursor.position() },
          );
          this.finishValue(false);
          return 'progress';
        }
        return 'wait';
      }
      const breakIndex = this.cursor.findLineBreak();
      let limit = breakIndex === -1 ? this.cursor.bufferedUnits : breakIndex;
      const tail = this.cursor.tail();
      // A trailing CR may be half of a CRLF; leave it for the next push.
      if (breakIndex === -1 && this.cursor.trailingCRUndecided && limit > 0) limit -= 1;
      const segment = tail.slice(0, limit);
      const stop = firstOf(segment, quote, '\\');
      if (stop === -1) {
        if (segment.length > 0) {
          writer.pushLiteral(segment);
          this.cursor.consumeUnits(segment.length);
          continue;
        }
        if (this.cursor.isEof) {
          this.diagnostic(
            'unterminated-value',
            'error',
            'quoted value is not closed',
            { start: { ...this.requirePending().valueStart }, end: this.cursor.position() },
          );
          this.finishValue(false);
          return 'progress';
        }
        return 'wait';
      }
      if (stop > 0) {
        writer.pushLiteral(segment.slice(0, stop));
        this.cursor.consumeUnits(stop);
        continue;
      }
      if (this.cursor.peek() === quote) {
        this.cursor.consumeUnits(1);
        this.finishValue(true);
        return 'progress';
      }
      const esc = readEscape(this.cursor.tail(), this.cursor.isEof);
      if (esc === null) return 'wait';
      if (esc.bad) {
        this.diagnostic('invalid-escape', 'warning', `unknown escape "${esc.raw}" kept verbatim`, this.escapeRange(esc.raw));
      }
      writer.pushEscape(esc.raw, esc.value);
      this.cursor.consumeUnits(esc.raw.length);
    }
  }

  private scanBare(writer: FieldWriter): StepResult {
    for (;;) {
      if (this.cursor.atEnd) return 'wait';
      const breakKind = this.cursor.lineBreak();
      if (breakKind === -1) return 'wait';
      if (breakKind !== 0) {
        this.finishValue(true);
        return 'progress';
      }
      if (this.cursor.peekCodePoint() === 0x5c) {
        const esc = readEscape(this.cursor.tail(), this.cursor.isEof);
        if (esc === null) return 'wait';
        if (esc.bad) {
          this.diagnostic('invalid-escape', 'warning', `unknown escape "${esc.raw}" kept verbatim`, this.escapeRange(esc.raw));
        }
        writer.pushEscape(esc.raw, esc.value);
        this.cursor.consumeUnits(esc.raw.length);
        continue;
      }
      const tail = this.cursor.tail();
      let i = 0;
      while (i < tail.length) {
        const code = tail.charCodeAt(i);
        if (code === 0x0a || code === 0x5c || isBareDelimiter(code, false)) break;
        if (code === 0x0d) {
          // A lone CR is content; CRLF ends the line.
          if (i + 1 < tail.length) {
            if (tail.charCodeAt(i + 1) === 0x0a) break;
          } else if (!this.cursor.isEof) {
            return 'wait';
          } else {
            break;
          }
        }
        i++;
      }
      if (i > 0) {
        writer.pushLiteral(tail.slice(0, i));
        this.cursor.consumeUnits(i);
        continue;
      }
      // Delimiter such as whitespace ends the value.
      this.finishValue(true);
      return 'progress';
    }
  }

  // --- heredocs ----------------------------------------------------------

  private stepHeredocHeader(): StepResult {
    if (this.cursor.atEnd) return 'wait';
    const heredocBreak = this.cursor.lineBreak();
    if (heredocBreak === -1) return 'wait';
    if (heredocBreak !== 0) {
      this.failRecord('malformed-heredoc', 'heredoc header has no tag');
      return 'progress';
    }
    const token = this.readToken(MAX_TOKEN_BYTES);
    if (token.status === 'wait') return 'wait';
    if (token.status === 'too-long' || token.text.length === 0) {
      this.failRecord('malformed-heredoc', 'heredoc tag is invalid');
      return 'progress';
    }
    this.skipSpaces();
    if (this.cursor.atEnd) return 'wait';
    const breakKind = this.cursor.lineBreak();
    if (breakKind === -1) return 'wait';
    if (breakKind === 0) {
      this.failRecord('malformed-heredoc', 'unexpected content after the heredoc tag');
      return 'progress';
    }
    this.cursor.consumeLineBreak();
    const pending = this.requirePending();
    const writer = pending.writer;
    if (!writer) throw new Error('heredoc without writer');
    (writer.context as { heredocTag: string | null }).heredocTag = token.text;
    this.heredocTag = token.text;
    this.heredocMidLine = false;
    this.lineStart = null;
    this.state = 'heredoc-body';
    return 'progress';
  }

  private stepHeredocBody(): StepResult {
    const writer = this.requirePending().writer;
    if (!writer) throw new Error('heredoc body without writer');
    const tag = this.heredocTag;
    const breakIndex = this.cursor.findLineBreak();

    if (this.heredocMidLine) {
      // Part of this physical line was already consumed as body text, so the
      // remainder can never be the closing tag. Only look for the terminator.
      if (breakIndex === -1) {
        let usable = this.cursor.bufferedUnits;
        if (this.cursor.trailingCRUndecided) usable -= 1;
        if (usable > 0) {
          writer.pushLiteral(this.cursor.tail().slice(0, usable));
          this.cursor.consumeUnits(usable);
        }
        if (this.cursor.isEof) {
          this.heredocUnterminated();
          return 'progress';
        }
        return 'wait';
      }
      const piece = this.cursor.tail().slice(0, breakIndex);
      if (piece.length > 0) {
        writer.pushLiteral(piece);
        this.cursor.consumeUnits(piece.length);
      }
      const kind = this.cursor.lineBreak();
      if (kind === -1) return 'wait';
      this.consumeBreakText(writer, kind);
      this.heredocMidLine = false;
      return 'progress';
    }

    if (breakIndex === -1) {
      const rest = this.cursor.tail();
      if (this.cursor.isEof) {
        if (isClosingTag(rest, tag)) {
          this.cursor.consumeUnits(rest.length);
          this.finishValue(true);
          return 'progress';
        }
        if (rest.length > 0) {
          writer.pushLiteral(rest);
          this.cursor.consumeUnits(rest.length);
        }
        this.heredocUnterminated();
        return 'progress';
      }
      let usable = rest;
      if (this.cursor.trailingCRUndecided && usable.endsWith('\r')) {
        usable = usable.slice(0, -1);
      }
      // An unfinished line can only become the closing tag if it is a prefix.
      if (couldBeClosingTag(usable, tag)) return 'wait';
      if (usable.length > 0) {
        writer.pushLiteral(usable);
        this.cursor.consumeUnits(usable.length);
        this.heredocMidLine = true;
      }
      return 'wait';
    }

    const lineText = this.cursor.tail().slice(0, breakIndex);
    if (isClosingTag(lineText, tag)) {
      this.cursor.consumeUnits(lineText.length);
      this.cursor.consumeLineBreak();
      this.finishValue(true);
      return 'progress';
    }
    if (lineText.length > 0) {
      writer.pushLiteral(lineText);
      this.cursor.consumeUnits(lineText.length);
    }
    const kind = this.cursor.lineBreak();
    if (kind === -1) return 'wait';
    this.consumeBreakText(writer, kind);
    return 'progress';
  }

  private consumeBreakText(writer: FieldWriter, kind: 0 | 1 | 2): void {
    if (kind === 1) {
      writer.pushLiteral('\n');
      this.cursor.consumeUnits(1);
    } else if (kind === 2) {
      writer.pushLiteral('\r\n');
      this.cursor.consumeUnits(2);
    } else {
      this.cursor.consumeUnits(1);
      writer.pushLiteral('\r');
    }
  }

  private heredocUnterminated(): void {
    const pending = this.requirePending();
    this.diagnostic(
      'unterminated-heredoc',
      'error',
      `heredoc is not closed by a line containing only "${this.heredocTag}"`,
      { start: { ...pending.valueStart }, end: this.cursor.position() },
    );
    this.finishValue(false);
  }

  // --- revisions ---------------------------------------------------------

  private stepRevisionVersion(): StepResult {
    this.skipSpaces();
    if (this.cursor.atEnd) return 'wait';
    const versionBreak = this.cursor.lineBreak();
    if (versionBreak === -1) return 'wait';
    if (versionBreak !== 0) {
      this.failRecord('malformed-revision', 'revision line has no version');
      return 'progress';
    }
    const token = this.readToken(MAX_TOKEN_BYTES);
    if (token.status === 'wait') return 'wait';
    if (token.status === 'too-long' || token.text.length === 0) {
      this.failRecord('malformed-revision', 'revision version is invalid');
      return 'progress';
    }
    this.requirePending().version = token.text;
    this.state = 'revision-after-version';
    return 'progress';
  }

  private stepRevisionAfterVersion(): StepResult {
    this.skipSpaces();
    if (this.cursor.atEnd) return 'wait';
    const breakKind = this.cursor.lineBreak();
    if (breakKind === -1) return 'wait';
    if (breakKind !== 0) {
      this.failRecord('malformed-revision', 'revision line has no ":"');
      return 'progress';
    }
    if (this.cursor.peek() === ':') {
      this.state = 'revision-colon';
      return 'progress';
    }
    // Timestamps may contain colons (12:30, ISO-8601 times). A colon is the
    // separator only when followed by whitespace, a quote, or end of line.
    const timestamp = this.scanTimestamp();
    if (timestamp.status === 'wait') return 'wait';
    if (timestamp.status === 'too-long' || timestamp.text.length === 0) {
      this.failRecord('malformed-revision', 'revision timestamp is invalid');
      return 'progress';
    }
    this.requirePending().timestamp = timestamp.text;
    this.state = 'revision-colon';
    return 'progress';
  }

  private stepRevisionColon(): StepResult {
    this.skipSpaces();
    if (this.cursor.atEnd) return 'wait';
    const breakKind = this.cursor.lineBreak();
    if (breakKind === -1) return 'wait';
    if (breakKind !== 0) {
      this.failRecord('malformed-revision', 'revision line has no ":"');
      return 'progress';
    }
    if (this.cursor.peek() !== ':') {
      this.failRecord('malformed-revision', 'expected ":" after the revision version');
      return 'progress';
    }
    this.cursor.consumeUnits(1);
    this.skipSpaces();
    this.requirePending().valueStart = this.cursor.position();
    this.state = 'value-start';
    return 'progress';
  }

  // --- end marker --------------------------------------------------------

  private stepEndMarker(): StepResult {
    const section = this.section;
    if (!section) {
      this.state = 'top';
      return 'progress';
    }
    const markerStart = this.endMarkerStart ?? this.cursor.position();
    this.skipSpaces();
    if (this.cursor.atEnd) return 'wait';
    const markerBreak = this.cursor.lineBreak();
    if (markerBreak === -1) return 'wait';
    if (markerBreak !== 0) {
      this.damagedEnd(markerStart, 'end marker has no image number');
      return 'progress';
    }
    const token = this.readToken(MAX_TOKEN_BYTES);
    if (token.status === 'wait') return 'wait';
    if (token.status === 'too-long') {
      this.damagedEnd(token.start, 'end marker image number is too long');
      return 'progress';
    }
    if (token.text !== section.imageNo) {
      this.damagedEnd(
        token.start,
        `end marker names "${token.text}" but the section is "${section.imageNo}"`,
        { start: token.start, end: token.end },
      );
      return 'progress';
    }
    this.skipSpaces();
    if (this.cursor.atEnd) {
      if (this.cursor.isEof) {
        this.closeSection('closed', null, null, markerStart);
        return 'progress';
      }
      return 'wait';
    }
    const after = this.cursor.lineBreak();
    if (after === -1) return 'wait';
    if (after === 0) {
      this.damagedEnd(this.cursor.position(), 'unexpected content after the end marker');
      return 'progress';
    }
    this.cursor.consumeLineBreak();
    this.closeSection('closed', null, null, markerStart);
    return 'progress';
  }

  private damagedEnd(start: Pos, message: string, range?: Range): void {
    this.discardEndMessage = message;
    this.beginDiscardLine({ then: 'damaged-end', marker: start, markerRange: range });
  }

  // --- after a completed record -----------------------------------------

  private stepAfterRecord(): StepResult {
    this.skipSpaces();
    if (this.cursor.atEnd) return 'wait';
    const breakKind = this.cursor.lineBreak();
    if (breakKind === -1) return 'wait';
    if (breakKind !== 0) {
      this.cursor.consumeLineBreak();
      this.state = 'body';
      this.lineStart = null;
      return 'progress';
    }
    // Anything after the value on the same line is not part of it.
    this.diagnostic(
      'unknown-item',
      'warning',
      'unexpected content after a value; it was ignored',
      this.rangeFrom(this.cursor.position()),
    );
    this.beginDiscardLine({ then: 'body' });
    return 'progress';
  }

  /**
   * Skip the rest of a line and its terminator, then transition. Resumable:
   * if the line break has not arrived yet, the state is kept and the run loop
   * stops with 'wait'.
   */
  private beginDiscardLine(action: DiscardAction): void {
    this.discardAction = action;
    this.state = 'discard-line';
  }

  private stepDiscardLine(): StepResult {
    const action = this.discardAction;
    if (!action) {
      this.state = 'body';
      return 'progress';
    }
    if (!this.skipLineResumable()) return 'wait';
    this.discardAction = null;
    if (action.then === 'top') {
      this.cursor.consumeLineBreak();
      this.state = 'top';
      this.lineStart = null;
      return 'progress';
    }
    if (action.then === 'damaged-end') {
      const range: Range = action.markerRange ?? {
        start: { ...(action.marker ?? this.cursor.position()) },
        end: this.cursor.position(),
      };
      this.cursor.consumeLineBreak();
      this.closeSection(
        'damaged-end',
        'damaged-end-marker',
        this.discardEndMessage,
        action.marker ?? this.cursor.position(),
        range,
      );
      return 'progress';
    }
    this.cursor.consumeLineBreak();
    this.state = 'body';
    this.lineStart = null;
    return 'progress';
  }

  // --- record completion -------------------------------------------------

  private finishValue(complete: boolean): void {
    const pending = this.requirePending();
    const writer = pending.writer;
    if (!writer) throw new Error('finishValue without writer');
    const text: TextField = writer.finish(complete);
    const end = this.cursor.position();
    const section = this.section;
    // Combined field end: content end, or the quote/heredoc terminator end.
    const textEnd = { ...end };
    const base = {
      sectionIndex: section ? section.index : -1,
      imageNo: section ? section.imageNo : '',
      position: { ...pending.lineStart },
      valuePosition: { ...pending.valueStart },
      valueRange: { start: { ...pending.valueStart }, end: textEnd },
      range: { start: { ...pending.lineStart }, end },
    };
    if (section) {
      if (pending.role === 'attribute') {
        const index = section.counts.attributes++;
        this.emit({ type: 'attribute', ...base, index, key: pending.key, text });
      } else if (pending.role === 'note') {
        const index = section.counts.notes++;
        this.emit({ type: 'note', ...base, index, text });
      } else {
        const index = section.counts.revisions++;
        const event: RevisionEvent = {
          type: 'revision',
          ...base,
          index,
          version: pending.version ?? '',
          timestamp: pending.timestamp,
          text,
        };
        this.emit(event);
        section.finalRevision = {
          version: pending.version ?? '',
          timestamp: pending.timestamp,
          position: { ...pending.lineStart },
        };
      }
      section.lastRecordEnd = { ...end };
    }
    const wasHeredoc = writer.kind === 'heredoc';
    this.pending = null;
    this.heredocTag = '';
    this.state = wasHeredoc ? 'body' : 'after-record';
    if (wasHeredoc) this.lineStart = null;
  }

  private failRecord(code: DiagnosticCode, message: string): void {
    const pending = this.pending;
    this.diagnostic(code, 'error', message, this.rangeFrom(pending ? pending.lineStart : this.cursor.position()));
    this.pending = null;
    this.beginDiscardLine({ then: 'body' });
  }

  // --- end of input ------------------------------------------------------

  private handleInputEnd(): void {
    switch (this.state) {
      case 'top':
        return;
      case 'header-id': {
        if (this.headerStart && this.headerId !== null) {
          // The image number made it; the missing newline is not an error.
          const headerStart = this.headerStart;
          const imageNo = this.headerId;
          this.headerStart = null;
          this.headerId = null;
          this.startSection(imageNo, headerStart);
          this.closeOpenSection();
          return;
        }
        this.diagnostic(
          'malformed-header',
          'error',
          'section header is truncated at end of input',
          this.rangeFrom(this.headerStart ?? this.cursor.position()),
        );
        this.headerStart = null;
        this.headerId = null;
        this.state = 'top';
        return;
      }
      case 'end-marker': {
        const markerStart = this.endMarkerStart ?? this.cursor.position();
        this.closeSection('damaged-end', 'damaged-end-marker', 'end marker is truncated at end of input', markerStart, {
          start: { ...markerStart },
          end: this.cursor.position(),
        });
        return;
      }
      case 'discard-line':
        this.stepDiscardLine();
        if (!this.section) return;
        this.closeOpenSection();
        return;
      case 'value-start': {
        // Input ended right after "key =" or "@"; that is an empty value.
        if (this.pending) {
          if (!this.pending.writer) this.beginWriter(null);
          this.finishValue(true);
        }
        this.closeOpenSection();
        return;
      }
      case 'value':
      case 'heredoc-body': {
        const pending = this.pending;
        if (pending) {
          const code = this.state === 'heredoc-body' ? 'unterminated-heredoc' : 'unterminated-value';
          const message = this.state === 'heredoc-body' ? 'heredoc is not closed' : 'value is cut off by end of input';
          this.diagnostic(code, 'error', message, {
            start: { ...pending.valueStart },
            end: this.cursor.position(),
          });
          this.finishValue(false);
        }
        this.closeOpenSection();
        return;
      }
      case 'attribute-key':
      case 'attribute-after-key':
      case 'revision-version':
      case 'revision-after-version':
      case 'revision-colon':
      case 'heredoc-header': {
        const pending = this.pending;
        if (pending) {
          const code: DiagnosticCode = pending.role === 'revision' ? 'malformed-revision' : pending.role === 'note' ? 'malformed-attribute' : 'malformed-attribute';
          this.diagnostic(code, 'error', 'record is cut off by end of input', {
            start: { ...pending.lineStart },
            end: this.cursor.position(),
          });
          this.pending = null;
        }
        this.closeOpenSection();
        return;
      }
      default:
        this.closeOpenSection();
        return;
    }
  }

  private closeOpenSection(): void {
    if (this.section) {
      this.closeSection('unterminated', 'unterminated-section', 'section ended at end of input without an end marker');
    } else {
      this.state = 'top';
    }
  }

  // --- section closing ---------------------------------------------------

  private closeSection(
    status: SectionEndStatus,
    code: DiagnosticCode | null,
    message: string | null,
    markerPosition?: Pos,
    explicitRange?: Range,
  ): void {
    const section = this.section;
    if (!section) {
      this.state = 'top';
      return;
    }
    if (code && message) {
      const range: Range = explicitRange ?? {
        start: { ...section.lastRecordEnd },
        end: this.cursor.position(),
      };
      this.diagnostic(code, 'error', message, range);
    }
    const endPosition = this.cursor.position();
    const event: SectionEndEvent = {
      type: 'section-end',
      sectionIndex: section.index,
      imageNo: section.imageNo,
      status,
      start: { ...section.start },
      position: { ...(markerPosition ?? section.lastRecordEnd) },
      range: { start: { ...section.start }, end: endPosition },
      counts: { ...section.counts },
      finalRevision: cloneRevision(section.finalRevision),
    };
    this.lastClosedSection = {
      imageNo: event.imageNo,
      sectionIndex: event.sectionIndex,
      status: event.status,
      counts: { ...event.counts },
      finalRevision: cloneRevision(event.finalRevision),
    };
    this.closedSectionCount += 1;
    this.emit(event);
    this.section = null;
    this.pending = null;
    this.headerStart = null;
    this.headerId = null;
    this.endMarkerStart = null;
    this.heredocTag = '';
    this.heredocMidLine = false;
    this.state = 'top';
    this.lineStart = null;
  }

  // --- scanning helpers --------------------------------------------------

  /**
   * Read a short token. The token is only consumed once its end is known, so
   * returning 'wait' leaves the cursor exactly where it was.
   */
  private readToken(maxBytes: number): Toast {
    const start = this.cursor.position();
    const tail = this.cursor.tail();
    let i = 0;
    let text = '';
    let pendingFrom = 0;
    let sawEof = false;
    while (i < tail.length) {
      const code = tail.charCodeAt(i);
      const isBreak = code === 0x0d || code === 0x0a;
      const isStop =
        code === 0x20 ||
        code === 0x09 ||
        code === 0x3a ||
        code === 0x22 ||
        code === 0x27 ||
        code === 0x60 ||
        code === 0x3d ||
        code === 0x23 ||
        code === 0x40;
      if (isBreak || isStop) {
        // A CR at the end of the buffer may be half of a CRLF. Do not commit
        // to the token's end yet; otherwise the token would be consumed while
        // the caller waits, and a resumed step would lose it.
        if (code === 0x0d && i + 1 >= tail.length && !this.cursor.isEof) {
          return { status: 'wait' };
        }
        sawEof = true;
        break;
      }
      if (code === 0x5c) {
        text += tail.slice(pendingFrom, i);
        const esc = readEscape(tail.slice(i), this.cursor.isEof);
        if (esc === null) return { status: 'wait' };
        if (esc.bad) {
          this.diagnostic(
            'invalid-escape',
            'warning',
            `unknown escape "${esc.raw}" kept verbatim`,
            this.escapeRange(esc.raw),
          );
        }
        text += esc.value;
        i += esc.raw.length;
        pendingFrom = i;
        continue;
      }
      i++;
    }
    text += tail.slice(pendingFrom, i);
    if (!sawEof && !this.cursor.isEof) return { status: 'wait' };
    if (utf8ByteLength(text) > maxBytes) {
      this.cursor.consumeUnits(i);
      return { status: 'too-long', start };
    }
    this.cursor.consumeUnits(i);
    return { status: 'ok', text, start, end: this.cursor.position(), units: i };
  }

  /**
   * Read an attribute name up to '=' or whitespace. Like readToken, it does
   * not consume anything until the name's end is known.
   */
  private scanKey():
    | { status: 'ok'; text: string; stop: 'equals' | 'space' }
    | { status: 'wait' }
    | { status: 'empty' }
    | { status: 'too-long'; text: string } {
    const tail = this.cursor.tail();
    let i = 0;
    let text = '';
    let pendingFrom = 0;
    while (i < tail.length) {
      const code = tail.charCodeAt(i);
      if (code === 0x3d) break;
      if (isSpace(code) || code === 0x0d || code === 0x0a) {
        if (code === 0x0d && i + 1 >= tail.length && !this.cursor.isEof) {
          return { status: 'wait' };
        }
        break;
      }
      if (code === 0x22 || code === 0x27 || code === 0x60 || code === 0x23 || code === 0x40) {
        return { status: 'empty' };
      }
      if (code === 0x5c) {
        text += tail.slice(pendingFrom, i);
        const esc = readEscape(tail.slice(i), this.cursor.isEof);
        if (esc === null) return { status: 'wait' };
        if (esc.bad) {
          this.diagnostic(
            'invalid-escape',
            'warning',
            `unknown escape "${esc.raw}" kept verbatim`,
            this.escapeRange(esc.raw),
          );
        }
        text += esc.value;
        i += esc.raw.length;
        pendingFrom = i;
        continue;
      }
      i++;
    }
    text += tail.slice(pendingFrom, i);
    if (i >= tail.length && !this.cursor.isEof) return { status: 'wait' };
    if (text.length === 0) return { status: 'empty' };
    if (utf8ByteLength(text) > MAX_TOKEN_BYTES) {
      this.cursor.consumeUnits(i);
      return { status: 'too-long', text };
    }
    this.cursor.consumeUnits(i);
    const stop = i < tail.length && tail[i] === '=' ? 'equals' : 'space';
    return { status: 'ok', text, stop };
  }

  /**
   * Scan an optional revision timestamp. The colon that separates it from the
   * value is only recognised when followed by whitespace, a closing quote, or
   * the end of the line, so times like "12:30:00" stay in one token.
   */
  private scanTimestamp():
    | { status: 'ok'; text: string }
    | { status: 'wait' }
    | { status: 'too-long'; text: string } {
    const tail = this.cursor.tail();
    let i = 0;
    let text = '';
    let pendingFrom = 0;
    while (i < tail.length) {
      const code = tail.charCodeAt(i);
      if (isSpace(code) || code === 0x0d || code === 0x0a) break;
      if (code === 0x3a) {
        const next = i + 1 < tail.length ? tail.charCodeAt(i + 1) : -1;
        if (next === -1) {
          if (!this.cursor.isEof) return { status: 'wait' };
          break;
        }
        if (next === 0x20 || next === 0x09 || next === 0x0d || next === 0x0a) break;
        if (next === 0x22 || next === 0x27) break;
      }
      if (code === 0x5c) {
        text += tail.slice(pendingFrom, i);
        const esc = readEscape(tail.slice(i), this.cursor.isEof);
        if (esc === null) return { status: 'wait' };
        if (esc.bad) {
          this.diagnostic(
            'invalid-escape',
            'warning',
            `unknown escape "${esc.raw}" kept verbatim`,
            this.escapeRange(esc.raw),
          );
        }
        text += esc.value;
        i += esc.raw.length;
        pendingFrom = i;
        continue;
      }
      i++;
    }
    text += tail.slice(pendingFrom, i);
    if (i >= tail.length && !this.cursor.isEof) return { status: 'wait' };
    if (utf8ByteLength(text) > MAX_TOKEN_BYTES) {
      this.cursor.consumeUnits(i);
      return { status: 'too-long', text };
    }
    this.cursor.consumeUnits(i);
    return { status: 'ok', text };
  }

  private matchKeyword(keyword: string): 'yes' | 'no' | 'partial' {
    return this.cursor.startsWith(keyword);
  }

  private keywordBoundary(keyword: string): 'yes' | 'no' | 'wait' {
    const after = this.cursor.peek(keyword.length);
    if (after === null) return this.cursor.isEof ? 'no' : 'wait';
    return after === ' ' || after === '\t' || after === '\n' || after === '\r' ? 'yes' : 'no';
  }

  private skipSpaces(): void {
    for (;;) {
      const code = this.cursor.peekCodePoint();
      if (code === 0x20 || code === 0x09) {
        this.cursor.consumeUnits(1);
        continue;
      }
      return;
    }
  }

  /** Skip to the next line break without consuming it. False = need more input. */
  private skipLineResumable(): boolean {
    const index = this.cursor.findLineBreak();
    if (index !== -1) {
      if (index > 0) this.cursor.consumeUnits(index);
      return true;
    }
    if (this.cursor.isEof) {
      this.cursor.consumeUnits(this.cursor.bufferedUnits);
      return true;
    }
    // No line break buffered yet: discard what we have so a huge line never
    // accumulates, then ask for more input.
    let units = this.cursor.bufferedUnits;
    if (this.cursor.trailingCRUndecided) units -= 1;
    if (units > 0) this.cursor.consumeUnits(units);
    return false;
  }

  private requirePending(): PendingRecord {
    if (!this.pending) throw new Error('no pending record');
    return this.pending;
  }

  private rangeFrom(start: Pos): Range {
    return { start: { ...start }, end: this.cursor.position() };
  }

  private escapeRange(raw: string): Range {
    const start = this.cursor.position();
    return { start, end: advancePosition(start, raw, utf8ByteLength(raw)) };
  }

  private openSegment(): OpenSegment | null {
    switch (this.state) {
      case 'header-id':
        return this.headerStart ? { kind: 'header', start: { ...this.headerStart } } : null;
      case 'end-marker':
        return { kind: 'end-marker', start: { ...(this.endMarkerStart ?? this.cursor.position()) } };
      case 'attribute-key':
      case 'attribute-after-key':
      case 'value-start':
      case 'value':
      case 'heredoc-header':
      case 'heredoc-body':
        return this.pending
          ? { kind: this.pending.role, start: { ...this.pending.lineStart } }
          : null;
      case 'revision-version':
      case 'revision-after-version':
      case 'revision-colon':
        return this.pending
          ? { kind: 'revision', start: { ...this.pending.lineStart } }
          : null;
      case 'top':
      case 'body':
      case 'after-record':
      case 'discard-line':
        return null;
    }
  }

  // --- diagnostics -------------------------------------------------------

  private diagnostic(code: DiagnosticCode, severity: Severity, message: string, range: Range): void {
    const section = this.section;
    this.emitDiagnostic(code, severity, message, range, section ? section.index : -1, section ? section.imageNo : null);
  }

  private emitDiagnostic(
    code: DiagnosticCode,
    severity: Severity,
    message: string,
    range: Range,
    sectionIndex = -1,
    imageNo: string | null = null,
  ): void {
    if (severity === 'error') this.errorCount += 1;
    else this.warningCount += 1;
    const diagnostic: Diagnostic = {
      code,
      severity,
      message,
      range: { start: { ...range.start }, end: { ...range.end } },
      sectionIndex,
      imageNo,
    };
    if (this.captureDiagnostics && this.capturedDiagnostics.length < MAX_CAPTURED_DIAGNOSTICS) {
      this.capturedDiagnostics.push(diagnostic);
    }
    this.emit({ type: 'diagnostic', diagnostic });
  }

  private emit(event: ParseEvent): void {
    if (this.onEvent) this.onEvent(event);
  }
}

function cloneRevision(revision: RevisionRef | null): RevisionRef | null {
  return revision ? { ...revision, position: { ...revision.position } } : null;
}

function firstOf(text: string, a: string, b: string): number {
  const ia = text.indexOf(a);
  const ib = text.indexOf(b);
  if (ia === -1) return ib;
  if (ib === -1) return ia;
  return Math.min(ia, ib);
}

function isClosingTag(line: string, tag: string): boolean {
  return line.trim() === tag;
}

/** True while an unfinished line could still turn out to be the closing tag. */
function couldBeClosingTag(partialLine: string, tag: string): boolean {
  return tag.startsWith(partialLine.trim());
}
