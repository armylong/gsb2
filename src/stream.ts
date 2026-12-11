import { createReadStream } from 'node:fs';
import { CutListParser } from '../src/parser.js';
import type {
  CutLine,
  CutListEvent,
  NoteEndEvent,
  ParseEndResult,
  ParserOptions,
  ParserSnapshot,
} from '../src/types.js';

/** Handler for one emitted event. Throwing aborts the stream. */
export type EventHandler = (event: CutListEvent) => void;

export interface StreamOptions extends ParserOptions {
  /** Stop after this many cut lines (useful for smoke checks). 0 = no limit. */
  maxCutLines?: number;
}

export interface StreamStats {
  bytes: number;
  cutLines: number;
  notes: number;
  noteBytes: number;
  pieces: number;
  surfaces: number;
  diagnostics: number;
  firstCutAtByte: number | null;
  firstCutAtChunk: number | null;
  firstDiagnosticAtByte: number | null;
  maxNoteChunkBytes: number;
  endedNormally: boolean;
}

export interface StreamResult {
  stats: StreamStats;
  summary: ParserSnapshot;
  result: ParseEndResult | null;
  confirmedThrough: number;
  firstInconsistency: ParseEndResult['firstInconsistency'];
}

function emptyStats(): StreamStats {
  return {
    bytes: 0,
    cutLines: 0,
    notes: 0,
    noteBytes: 0,
    pieces: 0,
    surfaces: 0,
    diagnostics: 0,
    firstCutAtByte: null,
    firstCutAtChunk: null,
    firstDiagnosticAtByte: null,
    maxNoteChunkBytes: 0,
    endedNormally: false,
  };
}

function track(
  stats: StreamStats,
  event: CutListEvent,
  chunkIndex: number,
): void {
  switch (event.type) {
    case 'cutLine':
      stats.cutLines += 1;
      if (stats.firstCutAtByte === null) {
        stats.firstCutAtByte = event.cut.byteStart;
        stats.firstCutAtChunk = chunkIndex;
      }
      break;
    case 'noteEnd':
      stats.notes += 1;
      stats.noteBytes += event.byteLength;
      break;
    case 'noteChunk':
      if (event.bytes.length > stats.maxNoteChunkBytes) {
        stats.maxNoteChunkBytes = event.bytes.length;
      }
      break;
    case 'pieceStart':
      stats.pieces += 1;
      break;
    case 'surfaceStart':
      stats.surfaces += 1;
      break;
    case 'diagnostic':
      stats.diagnostics += 1;
      if (stats.firstDiagnosticAtByte === null) {
        stats.firstDiagnosticAtByte = event.diagnostic.range.start;
      }
      break;
    default:
      break;
  }
}

/** Feeds an async iterable of chunks through a fresh parser. */
export async function parseStream(
  chunks: AsyncIterable<Uint8Array>,
  options: StreamOptions = {},
  onEvent?: EventHandler,
): Promise<StreamResult> {
  const stats = emptyStats();
  const { maxCutLines = 0, ...parserOptions } = options;
  let handler = onEvent;
  let stop = false;
  let chunkIndex = 0;
  const parser = new CutListParser({
    ...parserOptions,
    collectEvents: parserOptions.collectEvents ?? false,
    onEvent: (event) => {
      track(stats, event, chunkIndex);
      handler?.(event);
      if (maxCutLines > 0 && stats.cutLines >= maxCutLines) stop = true;
    },
  });

  let result: ParseEndResult | null = null;
  for await (const chunk of chunks) {
    chunkIndex += 1;
    parser.push(chunk);
    stats.bytes += chunk.length;
    if (stop) break;
  }
  if (!stop) {
    result = parser.end();
    // `end()` still routes through onEvent.
    stats.endedNormally = true;
  }
  return {
    stats,
    summary: parser.snapshot(),
    result,
    confirmedThrough: parser.confirmed,
    firstInconsistency: result?.firstInconsistency ?? null,
  };
}

/** Convenience: stream a file from disk. */
export async function parseFile(
  path: string,
  options: StreamOptions = {},
  onEvent?: EventHandler,
): Promise<StreamResult> {
  return parseStream(createReadStream(path), options, onEvent);
}

/**
 * Collects cut lines into a callback-friendly map keyed by surface, page and
 * piece serial, so front and back pages never collide even when they reuse
 * segment numbers.
 */
export class CutLineLedger {
  private readonly byKey = new Map<string, CutLine[]>();
  private readonly noteTexts = new Map<string, string>();

  constructor(private readonly onCut?: (cut: CutLine) => void) {}

  handle(event: CutListEvent): void {
    if (event.type === 'cutLine') {
      const key = `${event.cut.surface}:${event.cut.page}:${event.cut.pieceSerial}`;
      const list = this.byKey.get(key);
      if (list) list.push(event.cut);
      else this.byKey.set(key, [event.cut]);
      this.onCut?.(event.cut);
    } else if (event.type === 'noteEnd' && event.text !== undefined) {
      this.noteTexts.set(event.noteId, event.text);
    }
    // noteChunk events are deliberately ignored here: a ledger must not retain
    // a large note. Callers that need one consume chunks directly.
  }

  piece(surface: string, page: number, serial: string): CutLine[] {
    return this.byKey.get(`${surface}:${page}:${serial}`) ?? [];
  }

  pieces(): Array<{ surface: string; page: number; serial: string; cuts: CutLine[] }> {
    return [...this.byKey.entries()].map(([key, cuts]) => {
      const [surface, page, serial] = key.split(':');
      return { surface: surface!, page: Number(page), serial: serial!, cuts };
    });
  }

  note(noteId: string): string | undefined {
    return this.noteTexts.get(noteId);
  }
}

export type { CutLine, CutListEvent, NoteEndEvent };
