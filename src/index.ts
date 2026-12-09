/**
 * streaming-md-block-parser
 *
 * Incremental, chunk-boundary-safe Markdown block parser for real-time
 * technical documentation rendering.
 *
 * Supported blocks: ATX headings (1-6), multi-level nested lists
 * (bullets `- * +` and ordered `1.` / `1)`), blockquotes (arbitrary nesting,
 * `>`, `> >`, `>>`), fenced code blocks (``` and ~~~, 3+ delimiters, up to
 * 3 spaces indent, matching-run closing, indent de-denting), pipe tables
 * (alignment rows, ragged/malformed rows tolerated), thematic breaks and
 * paragraphs. Inline: `$...$` / `$$...$$` math, code spans, bold/italic/
 * strike, links and backslash escapes.
 *
 * The parser is a deterministic line state machine: one code path for batch
 * and streaming, so any fragmentation (byte/char splits, arbitrary chunk
 * sizes, splits inside fences/tables/CRLF) converges to the same tree.
 */
export { IncrementalMarkdownParser, StreamMarkdownParser, parseMarkdown } from './parser';
export { BlockEngine } from './engine';
export { LineSplitter, splitAllLines } from './lines';
export { parseInline, extractInlineText } from './inline';
export { finalizeDocument } from './finalize';
export { renderHtml, escapeHtml } from './render';
export type { RenderOptions } from './render';
export type {
  Document,
  Block,
  BlockType,
  InlineNode,
  InlineNodeType,
  Align,
  TableCell,
  DocumentBlock,
  HeadingBlock,
  ParagraphBlock,
  CodeBlock,
  ListBlock,
  ListItemBlock,
  BlockQuoteBlock,
  TableBlock,
  ThematicBreakBlock,
  UpdateEvent,
  ParserOptions,
} from './types';
