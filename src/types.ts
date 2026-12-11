/**
 * Public data model for the cut-list stream parser.
 *
 * Every offset in this module is an absolute, zero-based **byte** offset into
 * the concatenation of all chunks fed to the parser. Ranges are half-open:
 * `[start, end)`. Offsets are counted on the UTF-8 encoded bytes, never on
 * JavaScript string indices, so a note containing CJK text or emoji keeps the
 * same location no matter how the input was split.
 */

export type SurfaceSide = 'FRONT' | 'BACK';
export type Severity = 'error' | 'warning';

/** Half-open byte range into the complete input. */
export interface ByteRange {
  /** First byte, inclusive. */
  start: number;
  /** Byte after the last byte, exclusive. */
  end: number;
}

/** One whitespace separated token of a structural line. */
export interface TokenSpan {
  text: string;
  range: ByteRange;
}

export interface SurfaceRef {
  side: SurfaceSide;
  /** Page number declared on the SURFACE line (default 1). */
  page: number;
  /** Default unit for cut lines in this surface, or null when omitted. */
  unit: string | null;
  unitRange: ByteRange | null;
  pageRange: ByteRange | null;
  /** Byte range of the whole SURFACE header line, newline included. */
  byteStart: number;
  byteEnd: number;
  /** Notes that completed while this surface was current. */
  noteIds: string[];
}

export interface PieceRef {
  serial: string;
  serialRange: ByteRange;
  /** True when the PIECE line carried a MIRROR flag. */
  mirrored: boolean;
  mirrorRange: ByteRange | null;
  /** Default unit from the PIECE line (not from the surface), if any. */
  unit: string | null;
  unitRange: ByteRange | null;
  /** Byte range of the whole PIECE header line, newline included. */
  byteStart: number;
  byteEnd: number;
  noteIds: string[];
}

export interface CutLine {
  surface: SurfaceSide;
  page: number;
  pieceSerial: string;
  pieceByteStart: number;
  mirrored: boolean;
  /** 1-based arrival order inside the piece. */
  index: number;
  /** Segment number written in the CUT line. */
  segmentId: number;
  segmentRange: ByteRange;
  value: number;
  /** Original spelling of the numeric value (kept even for `1.50` / `1e2`). */
  valueText: string;
  valueRange: ByteRange;
  unit: string | null;
  unitRange: ByteRange | null;
  unitSource: 'explicit' | 'piece' | 'surface' | 'none';
  /** Byte range of the whole CUT line, newline included. */
  byteStart: number;
  byteEnd: number;
  /** Filled in when a NOTE that follows this CUT line completes. */
  noteIds: string[];
}

export type AttachKind = 'document' | 'surface' | 'piece' | 'cut';

export interface AttachTarget {
  kind: AttachKind;
  surface?: SurfaceSide;
  page?: number;
  pieceSerial?: string;
  cutSegmentId?: number;
  cutByteStart?: number;
}

export interface NoteStartEvent {
  type: 'noteStart';
  /** Stable across every possible chunking of the same input. */
  noteId: string;
  /** Exact number of bytes declared by `NOTE <n>`. */
  byteLength: number;
  /** `NOTE` keyword start. */
  byteStart: number;
  /** End of the `NOTE <n>` header line (after its newline). */
  byteEnd: number;
  /** First byte of the raw note body. */
  bodyStart: number;
  /** Predicted end of the raw note body (`bodyStart + byteLength`). */
  bodyEnd: number;
  attachedTo: AttachTarget;
}

export interface NoteChunkEvent {
  type: 'noteChunk';
  noteId: string;
  /**
   * Raw body bytes. Chunks are emitted in fixed-size blocks measured from the
   * start of the note, so their boundaries do not depend on input chunking.
   */
  bytes: Uint8Array;
  byteStart: number;
  byteEnd: number;
}

export interface NoteEndEvent {
  type: 'noteEnd';
  noteId: string;
  byteStart: number;
  byteEnd: number;
  bodyStart: number;
  bodyEnd: number;
  byteLength: number;
  attachedTo: AttachTarget;
  /**
   * True when the input ended before the announced body length arrived. The
   * chunks delivered before this event hold only the bytes that did arrive,
   * and no `text` is produced.
   */
  truncated?: boolean;
  /**
   * Decoded UTF-8 text, present only when `byteLength <= inlineNoteBytes`.
   * Large notes are deliberately not materialised; concatenate noteChunk
   * bodies yourself if you need them.
   */
  text?: string;
}

export interface DiagnosticContext {
  lineStart?: number;
  surface?: SurfaceSide;
  page?: number;
  pieceSerial?: string;
  cutSegmentId?: number;
  /** For an incomplete NOTE: the body end the header promised. */
  expectedBodyEnd?: number;
}

export interface ParseDiagnostic {
  code: string;
  severity: Severity;
  message: string;
  /** Smallest byte range that is known to be inconsistent. */
  range: ByteRange;
  /** End offset of the latest record confirmed before this diagnostic. */
  confirmedThrough: number;
  /** A wider range that gives useful surrounding context, when available. */
  relatedRange?: ByteRange;
  recovered: boolean;
  context: DiagnosticContext;
}

export interface FirstInconsistency {
  code: string;
  severity: Severity;
  range: ByteRange;
  confirmedThrough: number;
}

export interface SurfaceSummary {
  side: SurfaceSide;
  page: number;
  unit: string | null;
  byteStart: number;
  byteEnd: number | null;
  pieceCount: number;
  cutLineCount: number;
  noteCount: number;
  /** True only when an explicit ENDSURFACE closed the page cleanly. */
  closed: boolean;
}

export interface PieceSummary {
  serial: string;
  surface: SurfaceSide;
  page: number;
  mirrored: boolean;
  byteStart: number;
  byteEnd: number | null;
  cutLineCount: number;
  noteCount: number;
}

export interface ParserSnapshot {
  /** Bytes consumed so far. */
  offset: number;
  /** End offset of the latest confirmed record. */
  confirmedThrough: number;
  documentStarted: boolean;
  documentEnded: boolean;
  activeSurface: SurfaceSummary | null;
  activePiece: PieceSummary | null;
  /** Most recently confirmed cut line, kept for live display. */
  lastCutLine: CutLine | null;
  /** Note currently receiving body bytes, if any. */
  pendingNote: {
    noteId: string;
    byteLength: number;
    received: number;
    bodyStart: number;
    bodyEnd: number;
  } | null;
  surfaces: SurfaceSummary[];
  counters: {
    surfaces: number;
    pieces: number;
    cutLines: number;
    notes: number;
    diagnostics: number;
    diagnosticsOmitted: number;
  };
}

export type CutListEvent =
  | {
      type: 'documentStart';
      version: string | null;
      byteStart: number;
      byteEnd: number;
    }
  | { type: 'surfaceStart'; surface: SurfaceRef }
  | {
      type: 'surfaceEnd';
      surface: SurfaceRef;
      cutLineCount: number;
      pieceCount: number;
      noteCount: number;
      reason: 'explicit' | 'recovered' | 'document-end' | 'eof';
      /** Header byte range of the surface. */
      byteStart: number;
      byteEnd: number;
      /** Byte offset where the closing condition was observed. */
      closedAt: number;
    }
  | { type: 'pieceStart'; piece: PieceRef }
  | {
      type: 'pieceEnd';
      piece: PieceRef;
      cutLineCount: number;
      noteCount: number;
      reason: 'explicit' | 'new-piece' | 'surface-end' | 'document-end' | 'eof';
      /** Header byte range of the piece. */
      byteStart: number;
      byteEnd: number;
      /** Byte offset where the closing condition was observed. */
      closedAt: number;
    }
  | { type: 'cutLine'; cut: CutLine }
  | NoteStartEvent
  | NoteChunkEvent
  | NoteEndEvent
  | { type: 'diagnostic'; diagnostic: ParseDiagnostic }
  | {
      type: 'documentEnd';
      byteStart: number;
      byteEnd: number;
      reason: 'explicit' | 'eof';
      pieceCount: number;
      cutLineCount: number;
      noteCount: number;
    };

export interface ParserOptions {
  /**
   * Notes up to this many bytes get a decoded `text` on noteEnd. Larger notes
   * are only delivered as `noteChunk` events so the parser never materialises
   * a multi-megabyte string. Default 64 KiB.
   */
  inlineNoteBytes?: number;
  /**
   * Size of the fixed blocks used for `noteChunk` events. This buffer is the
   * parser's only sizable allocation. Default 64 KiB.
   */
  noteChunkBytes?: number;
  /**
   * Maximum size of one structural line (header/CUT/NOTE header). A longer
   * line is reported and discarded instead of growing an unbounded buffer.
   * Default 64 KiB.
   */
  maxStructuralLineBytes?: number;
  /** Validate that CUT segment numbers are 1, 2, 3 ... inside each piece. */
  validateCutSequence?: boolean;
  /** Maximum diagnostics retained by the parser (events are all delivered). */
  maxDiagnostics?: number;
  /**
   * When false, push()/end() return no events and delivery happens only via
   * `onEvent`. Use this when a single chunk can be very large (for example the
   * whole 24 MB note in one buffer) so the returned arrays do not retain a
   * second copy of the data. Default true.
   */
  collectEvents?: boolean;
  /** Observes every event in addition to returning it from push()/end(). */
  onEvent?: (event: CutListEvent) => void;
}

export interface ParseEndResult {
  events: CutListEvent[];
  summary: ParserSnapshot;
  diagnostics: ParseDiagnostic[];
  firstInconsistency: FirstInconsistency | null;
  confirmedThrough: number;
}

export interface ParsedDocument extends ParseEndResult {
  events: CutListEvent[];
}
