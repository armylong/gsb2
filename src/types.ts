/**
 * Public types for the streaming kiln trial-log parser.
 *
 * All source positions are byte based. `byteOffset` is a 0-based offset into
 * the concatenation of every chunk fed to the parser. `line` is 1-based and
 * `column` is a 1-based byte column within that line. A `Range` is half-open:
 * `start` is the first byte of the record and `end` the byte after its last
 * byte; record ranges never include the line terminator.
 */

export interface Pos {
  byteOffset: number;
  line: number;
  column: number;
}

export interface Range {
  start: Pos;
  end: Pos;
}

/** A raw byte span, used by note pieces where only offsets are tracked. */
export interface ByteRange {
  start: number;
  end: number;
}

export type Severity = 'error' | 'warning';

export type DiagnosticCode =
  | 'unknown_line'
  | 'malformed_header'
  | 'malformed_end'
  | 'malformed_sample'
  | 'malformed_recipe'
  | 'bad_sample_number'
  | 'bad_temperature'
  | 'bad_recipe_range'
  | 'missing_note_quote'
  | 'bad_escape'
  | 'junk_after_note'
  | 'unterminated_note'
  | 'truncated_record'
  | 'kiln_end_mismatch'
  | 'missing_kiln_end'
  | 'stray_kiln_end'
  | 'record_outside_kiln';

export interface Diagnostic {
  code: DiagnosticCode;
  severity: Severity;
  message: string;
  /** The earliest span whose meaning cannot be determined. */
  range: Range;
  /**
   * End of the last confirmed record before the problem. Everything before
   * this position was delivered and is still valid.
   */
  confirmedThrough: Pos;
  /** Kiln that was open when the problem was found, or null. */
  kilnIndex: number | null;
  kilnNo: string | null;
}

export type NoteKind = 'sample-note' | 'recipe-body';

/** A note short enough to be delivered inline. */
export interface InlineNote {
  streamed: false;
  kind: NoteKind;
  /** Source text between the quotes, escape sequences kept as written. */
  raw: string;
  /** Decoded text: doubled quotes collapse, escapes decode, CRLF normalises. */
  value: string;
  /** Source bytes between the quotes. */
  rawBytes: number;
}

/** A note too long to buffer; delivered through note-open/chunk/close. */
export interface StreamedNote {
  streamed: true;
  kind: NoteKind;
  id: number;
  /** Source bytes between the quotes. */
  rawBytes: number;
}

export type NoteField = InlineNote | StreamedNote;

export type DuplicateKind = 'none' | 'same-kiln' | 'other-kiln';

export interface RecipeEffectiveRange {
  /** First sample number as written, leading zeros preserved; `*` if unbounded. */
  from: string;
  /** Last sample number as written, leading zeros preserved; `*` if unbounded. */
  to: string;
  /** Numeric first sample, or null when unbounded. */
  fromValue: number | null;
  /** Numeric last sample, or null when unbounded. */
  toValue: number | null;
}

export interface KilnStartEvent {
  type: 'kiln-start';
  kilnIndex: number;
  kilnNo: string;
  range: Range;
  raw: string;
}

export interface RecipeEvent {
  type: 'recipe';
  kilnIndex: number;
  kilnNo: string;
  /** 0-based index among recipes of this kiln. */
  index: number;
  effective: RecipeEffectiveRange;
  body: NoteField;
  range: Range;
  raw: string | null;
  rawBytes: number;
}

export interface SampleEvent {
  type: 'sample';
  kilnIndex: number;
  kilnNo: string;
  /** 0-based index among samples of this kiln. */
  index: number;
  /** Sample number exactly as written (leading zeros preserved). */
  sampleNo: string;
  sampleValue: number;
  tempC: number;
  tempRaw: string;
  note: NoteField;
  /** Whether this sample number already appeared, and where. */
  duplicate: DuplicateKind;
  /** Kiln of the first sighting when duplicate !== 'none'. */
  duplicateOfKilnIndex: number | null;
  /** Indices of recipes of this kiln whose effective range covers this sample. */
  recipes: number[];
  range: Range;
  /**
   * Exact source text of the whole record without its terminator. `null` when
   * a note was streamed: rebuilding it is possible from the note pieces' raw
   * text, but the parser never holds the whole record.
   */
  raw: string | null;
  rawBytes: number;
  line: number;
}

export type KilnEndStatus = 'ok' | 'damaged' | 'missing';

export interface KilnEndEvent {
  type: 'kiln-end';
  kilnIndex: number;
  kilnNo: string;
  status: KilnEndStatus;
  /** End-line range when one was present; null for a missing end. */
  range: Range | null;
  raw: string | null;
  /** Every temperature confirmed for this kiln, in arrival order. */
  confirmedTemperatures: number[];
  sampleCount: number;
  recipeCount: number;
}

export interface NoteOpenEvent {
  type: 'note-open';
  noteId: number;
  kind: NoteKind;
  kilnIndex: number;
  /** Byte offset of the opening quote. */
  byteOffset: number;
  range: Range;
}

export interface NoteChunkEvent {
  type: 'note-chunk';
  noteId: number;
  index: number;
  /** Decoded text piece. */
  text: string;
  /** Exact source bytes making up this piece. */
  raw: string;
  sourceRange: ByteRange;
}

export interface NoteCloseEvent {
  type: 'note-close';
  noteId: number;
  status: 'ok' | 'error';
  rawBytes: number;
}

export interface DiagnosticEvent {
  type: 'diagnostic';
  diagnostic: Diagnostic;
}

export type ParseEvent =
  | KilnStartEvent
  | RecipeEvent
  | SampleEvent
  | KilnEndEvent
  | NoteOpenEvent
  | NoteChunkEvent
  | NoteCloseEvent
  | DiagnosticEvent;

export interface ParserOptions {
  /** Decoded note size up to which a note arrives inline. Default 64 KiB. */
  noteInlineLimit?: number;
  /** Deterministic decoded size of a streamed note piece. Default 32 KiB. */
  notePieceBytes?: number;
  /**
   * Track sample-number occurrences across kilns. Default true. Disable when
   * the caller does not need duplicate classification and wants to keep the
   * retained index minimal.
   */
  trackDuplicates?: boolean;
  /**
   * Retain per-kiln preview data for `preview()`. Default true. Disable when
   * previews are not needed: the parser then keeps only the open kiln's state
   * and memory stays flat on inputs with very many kilns.
   */
  retainPreview?: boolean;
  /** Called synchronously for every event, in source order. */
  onEvent?: (event: ParseEvent) => void;
}

export interface KilnPreview {
  index: number;
  kilnNo: string;
  status: 'open' | 'ok' | 'damaged' | 'missing';
  /** Temperatures of samples that have already been confirmed, in order. */
  confirmedTemperatures: number[];
  sampleCount: number;
  recipeCount: number;
}

export interface PreviewSnapshot {
  phase: 'outside' | 'in-kiln' | 'finished';
  kilns: KilnPreview[];
  openKilnIndex: number | null;
  /**
   * What the parser is currently reading. It is deliberately not part of any
   * kiln's confirmed temperatures; later bytes can only change this entry.
   */
  inProgress: {
    kind: 'kiln-header' | 'recipe' | 'sample' | 'note';
    sampleNo: string | null;
    temperature: number | null;
    noteKind: NoteKind | null;
  } | null;
}
