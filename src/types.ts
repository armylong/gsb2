/**
 * Public types for the streaming illustration-annotation parser.
 *
 * Source positions are byte based: `byteOffset` is a 0-based UTF-8 byte offset
 * into the concatenation of all chunks fed to the parser. `line` and `column`
 * are 1-based; `column` counts Unicode code points (not bytes).
 */

import type { Pos } from './bytes';

export type Position = Pos;
export type { Pos };

export interface Range {
  start: Position;
  end: Position;
}

export type Severity = 'error' | 'warning';

export type DiagnosticCode =
  | 'invalid-utf8'
  | 'invalid-escape'
  | 'unknown-item'
  | 'malformed-attribute'
  | 'malformed-revision'
  | 'malformed-heredoc'
  | 'malformed-header'
  | 'damaged-end-marker'
  | 'missing-end-marker'
  | 'unterminated-value'
  | 'unterminated-heredoc'
  | 'unterminated-section'
  | 'trailing-garbage';

export interface Diagnostic {
  code: DiagnosticCode;
  severity: Severity;
  message: string;
  range: Range;
  /** Index of the section being parsed, or -1 outside a section. */
  sectionIndex: number;
  /** Image number of the section being parsed, or null. */
  imageNo: string | null;
}

export type ValueKind = 'bare' | 'double' | 'single' | 'heredoc';

/**
 * Text fields short enough to be delivered inline.
 *
 * `raw` is the exact source between the delimiters with escape sequences kept
 * as written; `source` additionally keeps the delimiters. `value` is the
 * decoded text.
 */
export interface InlineText {
  streamed: false;
  kind: ValueKind;
  /** Opening delimiter, or null for bare/heredoc content. */
  quote: '"' | "'" | null;
  /** Heredoc tag, or null. */
  heredocTag: string | null;
  raw: string;
  source: string;
  value: string;
  /** Source bytes occupied by the content (delimiters excluded). */
  rawBytes: number;
}

/** A field too long to buffer; delivered through field-open/chunk/close. */
export interface StreamedText {
  streamed: true;
  id: number;
  kind: ValueKind;
  quote: '"' | "'" | null;
  heredocTag: string | null;
  rawBytes: number;
}

export type TextField = InlineText | StreamedText;

export type FieldRole = 'attribute' | 'note' | 'revision';

export interface SectionStartEvent {
  type: 'section-start';
  sectionIndex: number;
  imageNo: string;
  position: Position;
  range: Range;
}

export interface AttributeEvent {
  type: 'attribute';
  sectionIndex: number;
  imageNo: string;
  /** 0-based index among attributes of this section. */
  index: number;
  key: string;
  text: TextField;
  position: Position;
  valuePosition: Position;
  /** Covers the value including its delimiters. */
  valueRange: Range;
  range: Range;
}

export interface NoteEvent {
  type: 'note';
  sectionIndex: number;
  imageNo: string;
  /** 0-based index among author notes of this section. */
  index: number;
  text: TextField;
  position: Position;
  valuePosition: Position;
  valueRange: Range;
  range: Range;
}

export interface RevisionEvent {
  type: 'revision';
  sectionIndex: number;
  imageNo: string;
  /** 0-based index among revisions of this section. */
  index: number;
  version: string;
  timestamp: string | null;
  text: TextField;
  position: Position;
  valuePosition: Position;
  valueRange: Range;
  range: Range;
}

export type SectionEndStatus = 'closed' | 'damaged-end' | 'unterminated';

export interface RevisionRef {
  version: string;
  timestamp: string | null;
  position: Position;
}

export interface SectionCounts {
  attributes: number;
  notes: number;
  revisions: number;
}

export interface SectionEndEvent {
  type: 'section-end';
  sectionIndex: number;
  imageNo: string;
  status: SectionEndStatus;
  /** Start of the `##figure` header. */
  start: Position;
  /** Start of the end marker, or the end of the last clean record. */
  position: Position;
  range: Range;
  counts: SectionCounts;
  finalRevision: RevisionRef | null;
}

export interface FieldOpenEvent {
  type: 'field-open';
  id: number;
  role: FieldRole;
  kind: ValueKind;
  sectionIndex: number;
  imageNo: string | null;
  position: Position;
}

export interface FieldChunkEvent {
  type: 'field-chunk';
  id: number;
  sequence: number;
  raw: string;
  value: string;
  rawBytes: number;
  range: Range;
}

export interface FieldCloseEvent {
  type: 'field-close';
  id: number;
  rawBytes: number;
  /** False when the field was cut off by end of input. */
  complete: boolean;
  range: Range;
}

export interface DiagnosticEvent {
  type: 'diagnostic';
  diagnostic: Diagnostic;
}

export type ParseEvent =
  | SectionStartEvent
  | AttributeEvent
  | NoteEvent
  | RevisionEvent
  | SectionEndEvent
  | FieldOpenEvent
  | FieldChunkEvent
  | FieldCloseEvent
  | DiagnosticEvent;

/** What the parser is in the middle of. */
export interface OpenSegment {
  kind: 'header' | 'attribute' | 'note' | 'revision' | 'end-marker';
  start: Position;
}

export interface CurrentSectionPreview {
  imageNo: string | null;
  sectionIndex: number;
  attributes: number;
  notes: number;
  revisions: number;
  finalRevision: RevisionRef | null;
  openSegment: OpenSegment | null;
  start: Position;
}

export interface ClosedSectionInfo {
  imageNo: string;
  sectionIndex: number;
  status: SectionEndStatus;
  counts: SectionCounts;
  finalRevision: RevisionRef | null;
}

/**
 * Confirmed-only preview state. Nothing still open is described beyond its
 * kind and start position; later bytes can only complete that segment.
 */
export interface PreviewSnapshot {
  phase: 'outside' | 'in-section' | 'finished';
  currentSection: CurrentSectionPreview | null;
  closedSections: number;
  lastClosedSection: ClosedSectionInfo | null;
  errorCount: number;
  warningCount: number;
  bytesConsumed: number;
}

export interface ParserOptions {
  /**
   * Field contents at or below this many raw bytes are delivered inline; larger
   * fields stream through field-open/chunk/close.
   */
  inlineLimit?: number;
  /** Target size of deterministic field chunks, in bytes. */
  chunkBytes?: number;
  /** Receives every confirmed event in source order. */
  onEvent?: (event: ParseEvent) => void;
  /** Retain up to 100 diagnostics for `diagnostics()` in addition to events. */
  captureDiagnostics?: boolean;
}

export interface ParseResult {
  sections: SectionSummary[];
  errors: Diagnostic[];
  warnings: Diagnostic[];
}

export interface SectionSummary {
  imageNo: string;
  sectionIndex: number;
  status: SectionEndStatus;
  counts: SectionCounts;
  finalRevision: RevisionRef | null;
  start: Position;
  end: Position;
  attributes: AttributeRecord[];
  notes: NoteRecord[];
  revisions: RevisionRecord[];
}

export interface AttributeRecord {
  key: string;
  text: TextField;
  position: Position;
}

export interface NoteRecord {
  text: TextField;
  index: number;
  position: Position;
}

export interface RevisionRecord {
  version: string;
  timestamp: string | null;
  text: TextField;
  index: number;
  position: Position;
}
