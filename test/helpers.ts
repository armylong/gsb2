/**
 * Shared test helpers: canonical tree snapshots and chunked drivers.
 */
import { IncrementalMarkdownParser, parseMarkdown } from '../src/index';
import type { Document } from '../src/index';

/**
 * Stable canonical JSON of a document: ids are deterministic by creation order
 * anyway, but revision counters depend on how many live-tail updates ran, so
 * they are stripped. Parent WeakMap links are not enumerable.
 */
export function canonical(doc: Document): string {
  return JSON.stringify(doc, (key, value) => {
    if (key === 'revision') return undefined;
    return value;
  }, 2);
}

/** Parse a document by feeding it in fixed-size chunks. */
export function parseChunked(text: string, size: number): Document {
  const p = new IncrementalMarkdownParser();
  for (let i = 0; i < text.length; i += size) {
    p.push(text.slice(i, i + size));
  }
  p.end();
  return p.document;
}

/** Parse with an explicit sequence of chunk strings. */
export function parseChunks(chunks: string[]): Document {
  const p = new IncrementalMarkdownParser();
  for (const c of chunks) p.push(c);
  p.end();
  return p.document;
}

/** Deterministic seeded PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Split text into uneven chunks using a seeded random cut pattern. */
export function randomChunks(text: string, seed: number, maxSize = 12): string[] {
  const rand = rng(seed);
  const chunks: string[] = [];
  let i = 0;
  while (i < text.length) {
    const size = 1 + Math.floor(rand() * maxSize);
    chunks.push(text.slice(i, i + size));
    i += size;
  }
  return chunks;
}

/** All chunks of exactly one character (the finest possible fragmentation). */
export function charChunks(text: string): string[] {
  return Array.from(text);
}

/**
 * Feed a prefix of `text` through a fresh parser and finish — the streaming
 * truncation oracle: streaming a prefix must equal batch-parsing that prefix.
 */
export function parsePrefixStreaming(text: string, end: number): Document {
  const p = new IncrementalMarkdownParser();
  p.push(text.slice(0, end));
  p.end();
  return p.document;
}

export { parseMarkdown };
