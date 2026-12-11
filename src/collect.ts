/**
 * Incremental document collector.
 *
 * Assembling a whole document is optional: the parser already emits records
 * event by event. This collector exists for tests, the CLI and callers who
 * want the final state without hand-writing the event switch. It is also
 * incremental, so it works with `parseAsync` and a live upload.
 *
 * Streamed fields (notes larger than the inline limit) are never accumulated:
 * a section that contains one is kept as metadata plus `recordsDropped`, which
 * is what keeps memory flat on the 100 MB mixed workload.
 */

import { AnnotationParser } from './parser';
import type {
  AttributeRecord,
  Diagnostic,
  NoteRecord,
  ParseEvent,
  ParserOptions,
  Position,
  RevisionRecord,
  SectionCounts,
  SectionSummary,
  TextField,
} from './types';

export const DEFAULT_RECORD_BUDGET_BYTES = 8 * 1024 * 1024;

export interface CollectOptions extends ParserOptions {
  /**
   * Retain assembled records only while a section's recorded content stays
   * below this many bytes. Sections beyond it keep their metadata but set
   * `recordsDropped`. Default 8 MiB.
   */
  recordBudgetBytes?: number;
}

export interface CollectedSection extends SectionSummary {
  recordsDropped: boolean;
  recordedBytes: number;
}

export interface CollectedDocument {
  sections: CollectedSection[];
  diagnostics: Diagnostic[];
  /** True when at least one section exceeded the record budget. */
  truncated: boolean;
}

export class DocumentCollector {
  readonly parser: AnnotationParser;
  private readonly budget: number;
  private readonly sections: CollectedSection[] = [];
  private readonly diagnostics: Diagnostic[] = [];
  private current: CollectedSection | null = null;
  private truncated = false;
  private ended = false;

  constructor(options: CollectOptions = {}) {
    this.budget = Math.max(0, options.recordBudgetBytes ?? DEFAULT_RECORD_BUDGET_BYTES);
    const forward = options.onEvent;
    this.parser = new AnnotationParser({
      ...options,
      captureDiagnostics: true,
      onEvent: (event) => {
        this.handle(event);
        if (forward) forward(event);
      },
    });
  }

  write(chunk: Uint8Array | string): void {
    this.parser.write(chunk);
  }

  end(): CollectedDocument {
    if (!this.ended) {
      this.ended = true;
      this.parser.end();
      for (const diagnostic of this.parser.diagnostics()) {
        if (!this.diagnostics.includes(diagnostic)) this.diagnostics.push(diagnostic);
      }
    }
    return this.result();
  }

  /** Confirmed-only live preview, identical to the underlying parser's. */
  preview() {
    return this.parser.preview();
  }

  result(): CollectedDocument {
    return { sections: this.sections, diagnostics: this.diagnostics, truncated: this.truncated };
  }

  private handle(event: ParseEvent): void {
    switch (event.type) {
      case 'section-start':
        this.current = {
          imageNo: event.imageNo,
          sectionIndex: event.sectionIndex,
          status: 'unterminated',
          counts: emptyCounts(),
          finalRevision: null,
          start: event.position,
          end: event.position,
          attributes: [],
          notes: [],
          revisions: [],
          recordsDropped: false,
          recordedBytes: 0,
        };
        this.sections.push(this.current);
        return;
      case 'attribute':
      case 'note':
      case 'revision': {
        const section = this.current;
        if (!section) return;
        if (event.text.streamed) {
          this.drop(section);
          return;
        }
        this.append(section, event);
        section.recordedBytes += event.text.rawBytes;
        if (section.recordedBytes > this.budget) this.drop(section);
        return;
      }
      case 'section-end':
        if (this.current) {
          this.current.status = event.status;
          this.current.counts = event.counts;
          this.current.finalRevision = event.finalRevision;
          this.current.end = event.range.end;
        }
        this.current = null;
        return;
      case 'diagnostic':
        this.diagnostics.push(event.diagnostic);
        return;
      default:
        return;
    }
  }

  private append(
    section: CollectedSection,
    event: Extract<ParseEvent, { type: 'attribute' | 'note' | 'revision' }>,
  ): void {
    const text = event.text as Exclude<TextField, { streamed: true }>;
    const position: Position = event.position;
    if (event.type === 'attribute') {
      const record: AttributeRecord = { key: event.key, text, position };
      section.attributes.push(record);
    } else if (event.type === 'note') {
      const record: NoteRecord = { text, index: event.index, position };
      section.notes.push(record);
    } else {
      const record: RevisionRecord = {
        text,
        index: event.index,
        version: event.version,
        timestamp: event.timestamp,
        position,
      };
      section.revisions.push(record);
    }
  }

  private drop(section: CollectedSection): void {
    if (section.recordsDropped) return;
    section.recordsDropped = true;
    this.truncated = true;
    section.attributes = [];
    section.notes = [];
    section.revisions = [];
  }
}

function emptyCounts(): SectionCounts {
  return { attributes: 0, notes: 0, revisions: 0 };
}

/** One-shot convenience wrapper. */
export function collect(input: Uint8Array | string, options: CollectOptions = {}): CollectedDocument {
  const collector = new DocumentCollector(options);
  collector.write(input);
  return collector.end();
}
