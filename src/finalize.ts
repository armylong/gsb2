/**
 * Final pass that attaches parsed inline nodes to text-bearing blocks.
 * Runs once at `end()` (and inside the one-shot parser), i.e. total O(input).
 */
import { parseInline } from './inline';
import type { Block, Document } from './types';

function finalizeBlock(block: Block): void {
  switch (block.type) {
    case 'heading':
      block.inline = parseInline(block.text);
      break;
    case 'paragraph': {
      const nodes = [];
      block.lines.forEach((line, idx) => {
        if (idx > 0) nodes.push({ type: 'softbreak' as const });
        nodes.push(...parseInline(line));
      });
      if (block.tail.length > 0) {
        if (block.lines.length > 0) nodes.push({ type: 'softbreak' as const });
        nodes.push(...parseInline(block.tail));
      }
      block.inline = nodes;
      break;
    }
    case 'table':
      for (const cell of block.header) cell.inline = parseInline(cell.raw);
      for (const row of block.rows) for (const cell of row) cell.inline = parseInline(cell.raw);
      break;
    case 'blockquote':
      for (const child of block.children) finalizeBlock(child);
      break;
    case 'list':
      for (const item of block.items) for (const child of item.children) finalizeBlock(child);
      break;
    case 'listItem':
      for (const child of block.children) finalizeBlock(child);
      break;
    case 'code':
    case 'thematicBreak':
    case 'document':
      break;
  }
}

/** Attach inline AST to every heading/paragraph/table cell in the document. */
export function finalizeDocument(doc: Document): void {
  for (const block of doc.blocks) finalizeBlock(block);
}
