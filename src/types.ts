/**
 * Public AST / event types for the incremental Markdown block parser.
 *
 * The parser is line oriented and append-only: every committed physical line is
 * fed exactly once to the same state machine whether the input arrived as one
 * whole string or as arbitrarily small chunks. Node ids are deterministic in
 * creation order, so a chunked session and a one-shot parse of the same text
 * produce the same tree (ids included).
 */

export type BlockType =
  | 'document'
  | 'heading'
  | 'paragraph'
  | 'code'
  | 'list'
  | 'listItem'
  | 'blockquote'
  | 'table'
  | 'thematicBreak';

export type InlineNodeType =
  | 'text'
  | 'code'
  | 'strong'
  | 'emphasis'
  | 'strike'
  | 'link'
  | 'math'
  | 'softbreak'
  | 'hardbreak';

export interface InlineNode {
  type: InlineNodeType;
  /** Text payload for text / code / math nodes. */
  value?: string;
  /** Math only: true for `$$...$$` display math. */
  display?: boolean;
  /** Link only. */
  href?: string;
  title?: string;
  /** Container nodes (strong / emphasis / strike / link). */
  children?: InlineNode[];
}

export type Align = 'left' | 'center' | 'right' | null;

/** A table cell is the inline-parsed content; before finalize it may hold raw. */
export interface TableCell {
  /** Raw cell source (pipe-unescaped), kept for text-content equality. */
  raw: string;
  inline?: InlineNode[];
}

interface BlockBase {
  id: string;
  type: BlockType;
  /**
   * Revision counter, bumped whenever the block's content changes. Renderers
   * can use it as a cheap cache-busting key.
   */
  revision: number;
}

export interface DocumentBlock extends BlockBase {
  type: 'document';
  blocks: Block[];
}

export interface HeadingBlock extends BlockBase {
  type: 'heading';
  level: 1 | 2 | 3 | 4 | 5 | 6;
  /** Raw heading text without the ATX markers / closing hashes. */
  text: string;
  inline?: InlineNode[];
}

export interface ParagraphBlock extends BlockBase {
  type: 'paragraph';
  /** Committed source lines (newline terminated lines, prefix stripped). */
  lines: string[];
  /**
   * Raw text of the current unterminated line (streaming tail). Empty string
   * when the last line was terminated or the block is not being typed into.
   */
  tail: string;
  inline?: InlineNode[];
}

export interface CodeBlock extends BlockBase {
  type: 'code';
  /** Fence character: backtick or tilde. */
  fenceChar: '`' | '~';
  /** Length of the opening delimiter run (>= 3). */
  fenceLength: number;
  /** Leading spaces of the opening fence (0..3), used for content de-indent. */
  indent: number;
  /** Info string (language etc.), already trimmed. */
  lang: string;
  /** Committed code lines with the opener indentation removed. */
  codeLines: string[];
  /** Current unterminated code line (live typing tail). */
  tail: string;
  /** True when the stream ended before a matching closing fence. */
  unclosed: boolean;
}

export interface ListItemBlock extends BlockBase {
  type: 'listItem';
  /** Raw marker text, e.g. `-`, `*`, `1.`, `2)`. */
  marker: string;
  ordered: boolean;
  /** Column (in the physical line) where the marker starts. */
  markerCol: number;
  /** Column where item content begins (marker + following whitespace). */
  contentCol: number;
  /** Nested block children of the item. */
  children: Block[];
}

export interface ListBlock extends BlockBase {
  type: 'list';
  ordered: boolean;
  /** First number for ordered lists (1 when omitted). */
  start: number;
  /** Marker character for bullet lists (`-`, `*`, `+`). */
  bullet: string | null;
  /** Delimiter for ordered lists (`.` or `)`). */
  orderedDelim: '.' | ')' | null;
  /** Column of the first marker of this list in its source line. */
  markerCol: number;
  /** Loose lists render blank lines between items as separate paragraphs. */
  tight: boolean;
  items: ListItemBlock[];
}

export interface BlockQuoteBlock extends BlockBase {
  type: 'blockquote';
  /** Maximum `>` nesting depth observed on the opening prefix chain. */
  depth: number;
  children: Block[];
}

export interface TableBlock extends BlockBase {
  type: 'table';
  /** Column alignment from the delimiter row; length = delimiter cell count. */
  align: Align[];
  /** Parsed header cells (one physical header line). */
  header: TableCell[];
  /** Body rows; rows may be ragged for malformed tables. */
  rows: TableCell[][];
  /** Number of columns the delimiter row declared. */
  colCount: number;
}

export interface ThematicBreakBlock extends BlockBase {
  type: 'thematicBreak';
  char: '-' | '*' | '_';
}

export type Block =
  | DocumentBlock
  | HeadingBlock
  | ParagraphBlock
  | CodeBlock
  | ListBlock
  | ListItemBlock
  | BlockQuoteBlock
  | TableBlock
  | ThematicBreakBlock;

/** The root document node. */
export type Document = DocumentBlock;

/**
 * Incremental update emitted by the parser. `upsert` carries the whole
 * top-level root block that changed (nested edits roll up to their root), so
 * a renderer only needs an id -> node map. `tail` carries the raw
 * unterminated line for live preview; it never participates in the committed
 * tree and therefore cannot affect convergence.
 */
export type UpdateEvent =
  | { kind: 'upsert'; block: Block }
  | { kind: 'remove'; id: string }
  | { kind: 'reset'; document: Document }
  | { kind: 'tail'; text: string };

export interface ParserOptions {
  /**
   * Called after every `push()` / `end()` with the coalesced events.
   * `push()` also returns the same array.
   */
  onUpdate?: (events: UpdateEvent[]) => void;
}
