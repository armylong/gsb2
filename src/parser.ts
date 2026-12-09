/**
 * Public streaming facade.
 *
 * Usage:
 *
 *   const parser = new IncrementalMarkdownParser({ onUpdate: e => render(e) });
 *   for (const chunk of networkChunks) parser.push(chunk);
 *   parser.end();
 *   console.log(parser.document);
 *
 * `push()` buffers partial lines (including CR split across chunks), feeds
 * every complete line to the BlockEngine exactly once and returns coalesced
 * block-level events. `parseMarkdown(text)` is a thin wrapper that feeds the
 * whole string through the very same streaming path, guaranteeing that
 * chunked and one-shot parses converge to the same tree.
 */
import { BlockEngine } from './engine';
import { LineSplitter } from './lines';
import { finalizeDocument } from './finalize';
import type { Document, ParserOptions, UpdateEvent } from './types';

export class IncrementalMarkdownParser {
  private engine = new BlockEngine();
  private splitter = new LineSplitter();
  private readonly options: ParserOptions;
  private ended = false;
  private finalized = false;

  constructor(options: ParserOptions = {}) {
    this.options = options;
  }

  /** The live document tree (top-level blocks with stable ids). */
  get document(): Document {
    return this.engine.doc;
  }

  /** Raw text of the currently unterminated line (for live tail preview). */
  get pendingLine(): string {
    const p = this.splitter.pending;
    return p.endsWith('\r') ? p.slice(0, -1) : p;
  }

  get isEnded(): boolean {
    return this.ended;
  }

  /**
   * Feed a text fragment. Returns the coalesced block events produced by this
   * fragment (and invokes `options.onUpdate` with the same array).
   */
  push(chunk: string | null | undefined): UpdateEvent[] {
    if (this.ended) {
      throw new Error('IncrementalMarkdownParser: push() called after end(); create a new parser or call reset()');
    }
    const events: UpdateEvent[] = [];
    const lines = this.splitter.push(chunk);
    for (const line of lines) this.engine.feedLine(line);

    const tail = this.pendingLine;
    this.engine.setTail(tail);

    for (const root of this.engine.takeDirty()) {
      events.push({ kind: 'upsert', block: root });
    }
    if (tail.length > 0) events.push({ kind: 'tail', text: tail });

    if (this.options.onUpdate && events.length > 0) this.options.onUpdate(events);
    return events;
  }

  /**
   * Flush the final partial line, close open blocks, parse inline nodes and
   * return the final coalesced events. Afterwards `document` is the complete
   * tree equivalent to `parseMarkdown(fullText)`.
   */
  end(): UpdateEvent[] {
    if (this.ended) return [];
    this.ended = true;

    const finalLine = this.splitter.flush();
    if (finalLine !== null) this.engine.feedLine(finalLine);
    this.engine.setTail('');
    this.engine.finish();

    if (!this.finalized) {
      finalizeDocument(this.engine.doc);
      this.finalized = true;
    }

    const events: UpdateEvent[] = this.engine
      .takeDirty()
      .map((block) => ({ kind: 'upsert' as const, block }));
    if (this.options.onUpdate && events.length > 0) this.options.onUpdate(events);
    return events;
  }

  /** Reset to an empty document, reusing the instance. */
  reset(): void {
    this.engine = new BlockEngine();
    this.splitter = new LineSplitter();
    this.ended = false;
    this.finalized = false;
  }

  /** Look up a top-level block by id. */
  getBlock(id: string) {
    return this.engine.doc.blocks.find((b) => b.id === id) ?? null;
  }
}

/** Alias matching the "stream parser" naming used in the task. */
export const StreamMarkdownParser = IncrementalMarkdownParser;

/**
 * One-shot parse through the identical streaming pipeline (push whole text,
 * then end). This is the reference oracle for chunk-equivalence tests.
 */
export function parseMarkdown(text: string, options?: ParserOptions): Document {
  const parser = new IncrementalMarkdownParser(options);
  parser.push(text);
  parser.end();
  return parser.document;
}
