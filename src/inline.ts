/**
 * Small dependency-free inline parser.
 *
 * The block engine stores raw line text; inline parsing is a separate,
 * single-pass-per-line stage run at finalize time (and can be invoked by
 * renderers on the live tail). Math delimiters and code spans are recognised
 * before emphasis so marker-like characters inside them stay literal.
 */
import type { InlineNode } from './types';

const PUNCT = /[!-\/:-@\[-`{-~]/;

function isWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

/** Skip a backtick code span starting at `i` (which points at the opening run). */
function skipCodeSpan(src: string, i: number): number {
  let open = 0;
  while (i + open < src.length && src[i + open] === '`') open += 1;
  let k = i + open;
  while (k < src.length) {
    if (src[k] === '`') {
      let run = 0;
      while (k + run < src.length && src[k + run] === '`') run += 1;
      if (run === open) return k + run;
      k += run;
    } else {
      k += 1;
    }
  }
  return -1;
}

/**
 * Find the next occurrence of `delim` at or after `from`, ignoring delimiters
 * inside backtick code spans and after backslash escapes. Returns the index of
 * the delimiter start or -1.
 */
function findDelimiter(src: string, from: number, delim: string): number {
  let i = from;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\' && i + 1 < src.length) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      const end = skipCodeSpan(src, i);
      if (end === -1) return -1;
      i = end;
      continue;
    }
    if (src.startsWith(delim, i)) return i;
    i += 1;
  }
  return -1;
}

interface DelimSpec {
  delim: string;
  type: 'strong' | 'emphasis' | 'strike';
}

function matchDelimiterAt(src: string, i: number): DelimSpec | null {
  const ch = src[i];
  if (ch === '*') {
    let run = 0;
    while (src[i + run] === '*') run += 1;
    if (run >= 3 && src.startsWith('***', i)) {
      // `***x***` -> strong wrapping emphasis; handled as strong with recursive inner.
      return { delim: '***', type: 'strong' };
    }
    if (run >= 2) return { delim: '**', type: 'strong' };
    return { delim: '*', type: 'emphasis' };
  }
  if (ch === '_') {
    let run = 0;
    while (src[i + run] === '_') run += 1;
    // Intra-word underscores are literal (CommonMark-ish).
    const prev = src[i - 1];
    const next = src[i + run];
    if (prev !== undefined && /[A-Za-z0-9]/.test(prev) && next !== undefined && /[A-Za-z0-9]/.test(next)) {
      return null;
    }
    if (run >= 2) return { delim: '__', type: 'strong' };
    return { delim: '_', type: 'emphasis' };
  }
  if (ch === '~' && src.startsWith('~~', i)) {
    let run = 0;
    while (src[i + run] === '~') run += 1;
    if (run >= 2) return { delim: '~~', type: 'strike' };
  }
  return null;
}

function parseLink(src: string, i: number): { node: InlineNode; next: number } | null {
  // src[i] === '['
  let j = i + 1;
  let depth = 1;
  while (j < src.length && depth > 0) {
    if (src[j] === '\\') { j += 2; continue; }
    if (src[j] === '[') depth += 1;
    else if (src[j] === ']') depth -= 1;
    j += 1;
  }
  if (depth !== 0 || src[j] !== '(') return null;
  const label = src.slice(i + 1, j - 1);
  // Parse the destination in parentheses, honouring nested () and escapes.
  let k = j + 1;
  let pdepth = 1;
  let start = k;
  while (k < src.length && pdepth > 0) {
    if (src[k] === '\\') { k += 2; continue; }
    if (src[k] === '(') pdepth += 1;
    else if (src[k] === ')') pdepth -= 1;
    k += 1;
  }
  if (pdepth !== 0) return null;
  const destRaw = src.slice(start, k - 1).trim();
  if (!destRaw) return null;
  let href = destRaw;
  let title: string | undefined;
  // Split optional title: <url> "title" / 'title' / (title)
  const titleMatch = /^(\S+)\s+["'(](.*)["')]$/.exec(destRaw);
  if (titleMatch) {
    href = titleMatch[1];
    title = titleMatch[2];
  } else if (href[0] === '<' && href.endsWith('>')) {
    href = href.slice(1, -1);
  }
  return {
    node: { type: 'link', href, title, children: parseInline(label) },
    next: k,
  };
}

/** Parse inline markdown from a single source line (no block-level constructs). */
export function parseInline(src: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let textBuf = '';

  const flushText = () => {
    if (textBuf.length > 0) {
      nodes.push({ type: 'text', value: textBuf });
      textBuf = '';
    }
  };
  const pushNode = (n: InlineNode) => {
    flushText();
    nodes.push(n);
  };

  let i = 0;
  const n = src.length;

  while (i < n) {
    const ch = src[i];

    // Backslash escape of ASCII punctuation.
    if (ch === '\\' && i + 1 < n && PUNCT.test(src[i + 1])) {
      textBuf += src[i + 1];
      i += 2;
      continue;
    }

    // Code span.
    if (ch === '`') {
      const end = skipCodeSpan(src, i);
      if (end !== -1) {
        let open = 0;
        while (src[i + open] === '`') open += 1;
        let content = src.slice(i + open, end - open);
        if (
          content.length >= 2 &&
          content[0] === ' ' &&
          content[content.length - 1] === ' ' &&
          content.trim().length > 0
        ) {
          content = content.slice(1, -1);
        }
        pushNode({ type: 'code', value: content });
        i = end;
        continue;
      }
      textBuf += ch;
      i += 1;
      continue;
    }

    // Display math $$...$$.
    if (ch === '$' && src.startsWith('$$', i)) {
      const close = src.indexOf('$$', i + 2);
      if (close !== -1) {
        const value = src.slice(i + 2, close);
        if (value.length > 0 && value.trim().length > 0) {
          pushNode({ type: 'math', value, display: true });
          i = close + 2;
          continue;
        }
      }
      // Fall through to single-$ handling.
    }

    // Inline math $...$.
    if (ch === '$') {
      const openOk = i + 1 < n && !isWhitespace(src[i + 1]);
      if (openOk) {
        let k = i + 1;
        let close = -1;
        while (k < n) {
          if (src[k] === '\\') { k += 2; continue; }
          if (src[k] === '$' && !isWhitespace(src[k - 1])) {
            close = k;
            break;
          }
          k += 1;
        }
        if (close !== -1 && close > i + 1) {
          pushNode({ type: 'math', value: src.slice(i + 1, close), display: false });
          i = close + 1;
          continue;
        }
      }
      textBuf += ch;
      i += 1;
      continue;
    }

    // Links.
    if (ch === '[') {
      const link = parseLink(src, i);
      if (link) {
        pushNode(link.node);
        i = link.next;
        continue;
      }
      textBuf += ch;
      i += 1;
      continue;
    }

    // Emphasis / strong / strike.
    const delim = matchDelimiterAt(src, i);
    if (delim) {
      const close = findDelimiter(src, i + delim.delim.length, delim.delim);
      if (close !== -1) {
        const inner = src.slice(i + delim.delim.length, close);
        // Basic flanking sanity for opening delimiters.
        const after = src[i + delim.delim.length];
        if (after !== undefined && !isWhitespace(after)) {
          pushNode({ type: delim.type, children: parseInline(inner) });
          i = close + delim.delim.length;
          continue;
        }
      }
      // Unmatched: keep the marker run as literal text.
      let run = 0;
      const markerChar = delim.delim[0];
      while (i + run < n && src[i + run] === markerChar) run += 1;
      textBuf += src.slice(i, i + run);
      i += run;
      continue;
    }

    textBuf += ch;
    i += 1;
  }

  flushText();
  return nodes;
}

/** Concatenate all textual content of an inline tree (math kept as LaTeX). */
export function extractInlineText(nodes: InlineNode[] | undefined): string {
  if (!nodes) return '';
  let out = '';
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
      case 'code':
      case 'math':
        out += node.value ?? '';
        break;
      case 'softbreak':
        out += '\n';
        break;
      case 'hardbreak':
        out += '\n';
        break;
      default:
        if (node.children) out += extractInlineText(node.children);
    }
  }
  return out;
}
