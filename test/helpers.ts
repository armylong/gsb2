/**
 * Shared helpers for the test suite: run an input through the parser with a
 * given byte chunking and produce a structural signature that must not depend
 * on that chunking.
 */

import { AnnotationParser } from '../src/parser';
import type { ParseEvent } from '../src/types';

export interface RunOptions {
  chunkSize?: number;
  inlineLimit?: number;
  chunkBytes?: number;
  /** Deterministic chunk-size pattern used when chunkSize is absent. */
  chunkSizes?: number[];
  split?: (index: number, total: number) => number;
}

export interface RunResult {
  events: ParseEvent[];
  parser: AnnotationParser;
}

export function runBytes(input: Uint8Array | string, options: RunOptions = {}): RunResult {
  const bytes = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  const events: ParseEvent[] = [];
  const parser = new AnnotationParser({
    inlineLimit: options.inlineLimit,
    chunkBytes: options.chunkBytes,
    captureDiagnostics: true,
    onEvent: (event) => events.push(event),
  });

  if (options.split) {
    let offset = 0;
    let index = 0;
    while (offset < bytes.length) {
      const size = Math.max(1, options.split(index, bytes.length));
      parser.write(bytes.subarray(offset, offset + size));
      offset += size;
      index++;
    }
  } else if (options.chunkSizes) {
    let offset = 0;
    let index = 0;
    while (offset < bytes.length) {
      const size = Math.max(1, options.chunkSizes[index % options.chunkSizes.length] as number);
      parser.write(bytes.subarray(offset, offset + size));
      offset += size;
      index++;
    }
  } else {
    const size = options.chunkSize ?? bytes.length;
    for (let offset = 0; offset < bytes.length; offset += Math.max(1, size)) {
      parser.write(bytes.subarray(offset, offset + Math.max(1, size)));
    }
  }
  parser.end();
  return { events, parser };
}

/** Deep clone preserving key order, so JSON.stringify is a stable signature. */
export function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = normalize((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export function signature(events: ParseEvent[]): string {
  return JSON.stringify(normalize(events));
}

/** Every chunking of `bytes` must produce the identical signature. */
export function expectInvariant(input: Uint8Array | string, chunkings: number[]): string {
  const whole = signature(runBytes(input).events);
  for (const chunk of chunkings) {
    const chunked = signature(runBytes(input, { chunkSize: chunk }).events);
    if (chunked !== whole) {
      throw new Error(`output differs at chunk size ${chunk}`);
    }
  }
  const pattern = signature(runBytes(input, { chunkSizes: [1, 2, 3, 5, 7, 11] }).events);
  if (pattern !== whole) throw new Error('output differs under a mixed chunk pattern');
  return whole;
}

export function eventsOfType<T extends ParseEvent['type']>(
  events: ParseEvent[],
  type: T,
): Extract<ParseEvent, { type: T }>[] {
  return events.filter((event) => event.type === type) as Extract<ParseEvent, { type: T }>[];
}

/** All field content as one string, joining streamed chunks in order. */
export function fieldText(events: ParseEvent[], id: number): string {
  return events
    .filter((event) => event.type === 'field-chunk' && event.id === id)
    .map((event) => (event as Extract<ParseEvent, { type: 'field-chunk' }>).raw)
    .join('');
}
