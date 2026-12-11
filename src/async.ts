/**
 * Async helpers: parse an async iterable of chunks, which is how a live
 * upload preview is usually wired. Every chunk boundary is a byte boundary, so
 * the same input always yields the same events regardless of chunk sizes.
 */

import { AnnotationParser } from './parser';
import { DocumentCollector, type CollectOptions, type CollectedDocument } from './collect';
import type { ParseEvent, ParserOptions, PreviewSnapshot } from './types';

export interface AsyncParseOptions extends ParserOptions {
  /** Called once per confirmed event, in source order. Not awaited. */
  onEvent?: (event: ParseEvent) => void;
  /**
   * Called after every chunk with the confirmed-only preview. Throw to abort;
   * return false to stop reading early (the parser is still ended cleanly).
   */
  onPreview?: (preview: PreviewSnapshot) => void | boolean | Promise<void | boolean>;
}

export interface AsyncParseHandle {
  parser: AnnotationParser;
  /** Resolves when the iterable ends or onPreview asked to stop. */
  done: Promise<void>;
}

export function parseAsync(
  chunks: AsyncIterable<Uint8Array | string>,
  options: AsyncParseOptions = {},
): AsyncParseHandle {
  const parser = new AnnotationParser(options);
  const done = (async () => {
    try {
      for await (const chunk of chunks) {
        parser.write(chunk);
        if (options.onPreview) {
          const verdict = await options.onPreview(parser.preview());
          if (verdict === false) break;
        }
      }
      parser.end();
      if (options.onPreview) await options.onPreview(parser.preview());
    } catch (error) {
      parser.end();
      throw error;
    }
  })();
  return { parser, done };
}

export interface AsyncCollectOptions extends CollectOptions {
  /** Called after every chunk with the confirmed-only preview. */
  onPreview?: (preview: PreviewSnapshot) => void | boolean;
}

/** Collect an async iterable into a full document without concatenating it. */
export async function collectAsync(
  chunks: AsyncIterable<Uint8Array | string>,
  options: AsyncCollectOptions = {},
): Promise<CollectedDocument> {
  const collector = new DocumentCollector(options);
  for await (const chunk of chunks) {
    collector.write(chunk);
    if (options.onPreview) {
      if (options.onPreview(collector.preview()) === false) break;
    }
  }
  return collector.end();
}
