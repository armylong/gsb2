/**
 * Public entry point.
 */

export { AnnotationParser, DEFAULT_CHUNK_BYTES, DEFAULT_INLINE_LIMIT } from './parser';
export { DocumentCollector, collect, DEFAULT_RECORD_BUDGET_BYTES } from './collect';
export type {
  CollectOptions,
  CollectedDocument,
  CollectedSection,
} from './collect';
export { parseAsync, collectAsync } from './async';
export type { AsyncParseHandle, AsyncParseOptions, AsyncCollectOptions } from './async';
export { describeDiagnostic, formatPosition, formatRange } from './errors';
export { utf8ByteLength, codePointCount } from './bytes';
export type * from './types';
