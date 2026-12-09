/**
 * Physical-line splitting and low-level Markdown line recognition.
 *
 * Everything here is pure and deterministic: the streaming splitter and the
 * one-shot batch path feed the engine the same logical lines, which is the
 * foundation of the "any chunking -> identical tree" guarantee.
 */

/**
 * Incremental line splitter. Recognises LF, CRLF and CR. A trailing CR that
 * arrives as the last character of a chunk is held back briefly because the
 * next chunk may start with LF (CRLF split across chunks).
 */
export class LineSplitter {
  private buf = '';

  /** Unterminated tail currently buffered (what has not seen a line ending). */
  get pending(): string {
    return this.buf;
  }

  push(chunk: string | null | undefined): string[] {
    const input = chunk == null ? '' : String(chunk);
    const s = this.buf + input;
    this.buf = '';
    const lines: string[] = [];
    const n = s.length;
    let start = 0;
    let i = 0;

    while (i < n) {
      const code = s.charCodeAt(i);
      if (code === 0x0a /* \n */) {
        lines.push(s.slice(start, i));
        i += 1;
        start = i;
      } else if (code === 0x0d /* \r */) {
        if (i + 1 < n && s.charCodeAt(i + 1) === 0x0a) {
          // CRLF
          lines.push(s.slice(start, i));
          i += 2;
          start = i;
        } else if (i + 1 === n) {
          // Trailing CR: wait for the next chunk to disambiguate CRLF vs CR.
          this.buf = s.slice(start);
          i = n;
        } else {
          // Lone CR line ending.
          lines.push(s.slice(start, i));
          i += 1;
          start = i;
        }
      } else {
        i += 1;
      }
    }

    if (start < n) this.buf = s.slice(start);
    return lines;
  }

  /** Flush the final unterminated line. A held trailing CR counts as an EOL. */
  flush(): string | null {
    const b = this.buf;
    this.buf = '';
    if (b.length === 0) return null;
    if (b.endsWith('\r')) return b.slice(0, -1);
    return b;
  }
}

/** Split a whole document the same way the streaming splitter would at EOF. */
export function splitAllLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

/** Expand a leading run of tabs to spaces using 4-column tab stops. */
export function expandLeadingTabs(line: string): string {
  let out = '';
  let col = 0;
  let i = 0;
  while (i < line.length) {
    const ch = line.charCodeAt(i);
    if (ch === 0x20) {
      out += ' ';
      col += 1;
      i += 1;
    } else if (ch === 0x09) {
      const add = 4 - (col % 4);
      out += ' '.repeat(add);
      col += add;
      i += 1;
    } else {
      break;
    }
  }
  return out + line.slice(i);
}

export function countLeadingSpaces(line: string, from = 0): number {
  let i = from;
  while (i < line.length && line.charCodeAt(i) === 0x20) i += 1;
  return i - from;
}

export function isBlankLine(line: string): boolean {
  return /^[\t ]*$/.test(line);
}

export interface FenceInfo {
  char: '`' | '~';
  runLength: number;
  /** Leading spaces before the delimiter run (valid range 0..3). */
  indent: number;
  /** Trimmed remainder after the delimiter run (info string for openers). */
  info: string;
  /** True when the remainder is only horizontal whitespace (closing shape). */
  closingOnly: boolean;
}

/**
 * Recognise a fenced-code delimiter line. Returns null when the line is not a
 * valid fence at all (e.g. 4+ spaces indent, fewer than 3 delimiter chars,
 * or a backtick fence whose info string contains a backtick).
 */
export function matchFence(rawLine: string): FenceInfo | null {
  const line = expandLeadingTabs(rawLine);
  const indent = countLeadingSpaces(line);
  if (indent > 3) return null;
  const i = indent;
  const ch = line[i];
  if (ch !== '`' && ch !== '~') return null;
  let j = i + 1;
  while (j < line.length && line[j] === ch) j += 1;
  const runLength = j - i;
  if (runLength < 3) return null;
  const rest = line.slice(j);
  if (ch === '`' && rest.includes('`')) return null;
  return {
    char: ch,
    runLength,
    indent,
    info: rest.trim(),
    closingOnly: /^[ \t]*$/.test(rest),
  };
}

export interface FenceOpen {
  char: '`' | '~';
  runLength: number;
  indent: number;
}

/** A line closes an open fence only when same char, run >= opener and empty info. */
export function matchesClosingFence(
  rawLine: string,
  open: { char: '`' | '~'; runLength: number },
): boolean {
  const f = matchFence(rawLine);
  return (
    f !== null &&
    f.closingOnly &&
    f.char === open.char &&
    f.runLength >= open.runLength
  );
}

export interface ListMarkerInfo {
  ordered: boolean;
  /** Full marker token, e.g. `-`, `*`, `1.`, `2)`. */
  marker: string;
  bullet: string | null;
  /** Ordered-list delimiter (`.` or `)`), null for bullets. */
  delim: '.' | ')' | null;
  start: number;
  markerCol: number;
  markerLength: number;
  wsLength: number;
  /** Absolute column of the first content character (or line end). */
  contentCol: number;
}

/** Match a list marker exactly at column `p` of an already tab-expanded line. */
export function matchListMarker(line: string, p: number): ListMarkerInfo | null {
  const c = line[p];
  if (c === '-' || c === '*' || c === '+') {
    const q = p + 1;
    let ws = 0;
    while (q + ws < line.length && (line[q + ws] === ' ' || line[q + ws] === '\t')) ws += 1;
    // A marker must be followed by whitespace or end of line: `-foo` is text.
    if (ws === 0 && q < line.length) return null;
    return {
      ordered: false,
      marker: c,
      bullet: c,
      delim: null,
      start: 1,
      markerCol: p,
      markerLength: 1,
      wsLength: ws,
      contentCol: q + ws,
    };
  }
  const m = /^(\d{1,9})([.)])([ \t]*)/.exec(line.slice(p));
  if (m) {
    const digits = m[1].length;
    const ws = m[3].length;
    const consumed = digits + 1 + ws;
    if (ws === 0 && consumed < line.length) return null;
    return {
      ordered: true,
      marker: `${m[1]}${m[2]}`,
      bullet: null,
      delim: m[2] as '.' | ')',
      start: Number.parseInt(m[1], 10),
      markerCol: p,
      markerLength: digits + 1,
      wsLength: ws,
      contentCol: p + consumed,
    };
  }
  return null;
}

export interface QuotePrefix {
  col: number;
  nextPos: number;
}

/** Match a `>` quote marker at column `p`; consume one optional marker space. */
export function matchQuoteAt(line: string, p: number): QuotePrefix | null {
  if (line[p] !== '>') return null;
  let q = p + 1;
  if (line[q] === ' ' || line[q] === '\t') q += 1;
  return { col: p, nextPos: q };
}

export type PathToken =
  | { kind: 'quote'; col: number; nextPos: number }
  | { kind: 'list'; col: number; nextPos: number; list: ListMarkerInfo };

export interface LinePath {
  /** Tab-expanded physical line used for all column arithmetic. */
  line: string;
  /** Container prefix tokens from outermost to innermost. */
  tokens: PathToken[];
  /** Remaining content after every recognised prefix. */
  content: string;
  /** Position in the expanded line where `content` starts. */
  contentPos: number;
  /** Leading-space width of the physical line. */
  indent: number;
}

/**
 * Peel the chain of blockquote / list prefixes from a physical line. Each
 * prefix level may be indented by at most 3 spaces relative to the previous
 * content position; deeper indentation is left as content alignment.
 */
export function parseLinePath(rawLine: string): LinePath {
  const line = expandLeadingTabs(rawLine);
  const tokens: PathToken[] = [];
  // `pos` is the position after the last consumed prefix token. When the loop
  // stops without consuming another prefix, content starts at `pos`, so any
  // alignment indentation of a prefix-less line stays in `content` (the block
  // recognisers / fence indent logic account for it).
  let pos = 0;

  for (;;) {
    const sp = countLeadingSpaces(line, pos);
    const p = pos + sp;
    // NOTE: no 3-space cap here. The 0..3 indent limit is a top-level block
    // rule; inside nested list items the absolute marker column can be much
    // larger (e.g. four spaces for a marker under a 2-column item). Stack
    // reconciliation compares absolute columns against frame content columns.
    if (p >= line.length) break;
    if (line[p] === '>') {
      const q = matchQuoteAt(line, p);
      if (!q) break;
      tokens.push({ kind: 'quote', col: p, nextPos: q.nextPos });
      pos = q.nextPos;
      continue;
    }
    const lm = matchListMarker(line, p);
    if (lm) {
      tokens.push({ kind: 'list', col: p, nextPos: lm.contentCol, list: lm });
      pos = lm.contentCol;
      continue;
    }
    break;
  }

  return {
    line,
    tokens,
    content: line.slice(pos),
    contentPos: pos,
    indent: countLeadingSpaces(line),
  };
}

export interface HeadingInfo {
  level: number;
  text: string;
}

/** ATX heading (`#`..`######` with up to 3 leading spaces). */
export function parseAtxHeading(rawLine: string): HeadingInfo | null {
  const line = expandLeadingTabs(rawLine);
  const indent = countLeadingSpaces(line);
  if (indent > 3) return null;
  let i = indent;
  let hashes = 0;
  while (line[i] === '#') {
    hashes += 1;
    i += 1;
  }
  if (hashes < 1 || hashes > 6) return null;
  if (i < line.length && line[i] !== ' ' && line[i] !== '\t') return null;

  const body = line.slice(i).replace(/[ \t]+$/, '');
  // `# #` / `# ##`: the trailing hash run is a closing sequence with no content.
  const onlyClosing = /^[ \t]+#+$/.exec(body);
  if (onlyClosing) return { level: hashes, text: '' };

  const closed = /^[ \t]+(.*?)[ \t]+(#+)$/.exec(body);
  if (closed) {
    return { level: hashes, text: closed[1].replace(/^[ \t]+|[ \t]+$/g, '') };
  }
  return { level: hashes, text: body.replace(/^[ \t]+/, '') };
}

export interface HrInfo {
  char: '-' | '*' | '_';
}

/** Thematic break: at least three of the same char, spaces/tabs allowed. */
export function parseThematicBreak(rawLine: string): HrInfo | null {
  const line = expandLeadingTabs(rawLine);
  const m = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.exec(line);
  if (!m) return null;
  return { char: m[1] as '-' | '*' | '_' };
}

/** Setext underline (contiguous run only; the caller decides vs `---` HR). */
export function parseSetextUnderline(rawLine: string): 1 | 2 | null {
  const line = expandLeadingTabs(rawLine);
  if (/^ {0,3}=+[ \t]*$/.test(line)) return 1;
  if (/^ {0,3}-+[ \t]*$/.test(line)) return 2;
  return null;
}

/**
 * Split a pipe table row into trimmed cells. Backslash-escaped pipes (`\|`)
 * are not separators and are unescaped to a literal `|` in the cell value.
 */
export function splitTableRow(rawLine: string): string[] {
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < rawLine.length; i += 1) {
    const ch = rawLine[i];
    if (ch === '\\' && i + 1 < rawLine.length && rawLine[i + 1] === '|') {
      cur += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

/**
 * Split a table row into cells, stripping one optional outer pipe on each
 * side so `| A | B |` and `A | B` yield the same two cells.
 */
export function splitTableCells(rawLine: string): string[] {
  const line = expandLeadingTabs(rawLine).trim();
  let s = line;
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return splitTableRow(s);
}

/** Parse a table delimiter row; returns per-column alignment or null. */
export function parseTableDelimiter(rawLine: string): Array<'left' | 'center' | 'right' | null> | null {
  const line = expandLeadingTabs(rawLine);
  if (!line.includes('|')) return null;
  const parts = splitTableCells(line);
  if (parts.length === 0) return null;
  const aligns: Array<'left' | 'center' | 'right' | null> = [];
  for (const part of parts) {
    const cell = part.replace(/[ \t]/g, '');
    const m = /^(:?)-{1,}(:?)$/.exec(cell);
    if (!m) return null;
    if (m[1] === ':' && m[2] === ':') aligns.push('center');
    else if (m[1] === ':') aligns.push('left');
    else if (m[2] === ':') aligns.push('right');
    else aligns.push(null);
  }
  return aligns;
}

/** A line can continue a pipe table only when it carries an unescaped pipe. */
export function looksLikeTableRow(rawLine: string): boolean {
  const line = expandLeadingTabs(rawLine);
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '|') return true;
    if (line[i] === '\\' && line[i + 1] === '|') i += 1;
  }
  return false;
}
