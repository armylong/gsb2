/**
 * Dependency-free HTML renderer for the block tree.
 *
 * Math nodes are emitted as escaped `<span class="md-math" data-display>` /
 * `<div class="md-math md-math-display">` containing the raw LaTeX, so a page
 * can enhance them with KaTeX/MathJax. Pass `renderMath` to emit ready HTML.
 */
import { parseInline } from './inline';
import type { Block, Document, InlineNode } from './types';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface RenderOptions {
  /** Custom math renderer; return HTML for the LaTeX source. */
  renderMath?: (latex: string, display: boolean) => string;
  /** Add a stable id attribute to each block (default true). */
  withIds?: boolean;
}

function renderInline(nodes: InlineNode[] | undefined, options: RenderOptions): string {
  if (!nodes) return '';
  let out = '';
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        out += escapeHtml(node.value ?? '');
        break;
      case 'code':
        out += `<code class="md-code-inline">${escapeHtml(node.value ?? '')}</code>`;
        break;
      case 'math': {
        const latex = node.value ?? '';
        if (options.renderMath) {
          out += options.renderMath(latex, !!node.display);
        } else if (node.display) {
          out += `<div class="md-math md-math-display" data-latex="${escapeHtml(latex)}">${escapeHtml(latex)}</div>`;
        } else {
          out += `<span class="md-math" data-latex="${escapeHtml(latex)}">${escapeHtml(latex)}</span>`;
        }
        break;
      }
      case 'strong':
        out += `<strong>${renderInline(node.children, options)}</strong>`;
        break;
      case 'emphasis':
        out += `<em>${renderInline(node.children, options)}</em>`;
        break;
      case 'strike':
        out += `<del>${renderInline(node.children, options)}</del>`;
        break;
      case 'link': {
        const href = escapeHtml(node.href ?? '');
        const title = node.title ? ` title="${escapeHtml(node.title)}"` : '';
        out += `<a href="${href}"${title}>${renderInline(node.children, options)}</a>`;
        break;
      }
      case 'softbreak':
        out += '\n';
        break;
      case 'hardbreak':
        out += '<br>';
        break;
    }
  }
  return out;
}

function inlineOf(raw: string, cached?: InlineNode[]): InlineNode[] {
  return cached ?? parseInline(raw);
}

/** Inline nodes for a paragraph, building soft breaks from committed lines. */
function paragraphInline(block: import('./types').ParagraphBlock): InlineNode[] {
  if (block.inline) return block.inline;
  const nodes: InlineNode[] = [];
  block.lines.forEach((line, idx) => {
    if (idx > 0) nodes.push({ type: 'softbreak' });
    nodes.push(...parseInline(line));
  });
  if (block.tail) {
    if (block.lines.length > 0) nodes.push({ type: 'softbreak' });
    nodes.push(...parseInline(block.tail));
  }
  return nodes;
}

function renderBlocks(blocks: Block[], options: RenderOptions): string {
  let out = '';
  for (const block of blocks) out += renderBlock(block, options);
  return out;
}

function renderBlock(block: Block, options: RenderOptions): string {
  const idAttr = options.withIds === false ? '' : ` id="${escapeHtml(block.id)}"`;
  switch (block.type) {
    case 'heading':
      return `<h${block.level}${idAttr}>${renderInline(inlineOf(block.text, block.inline), options)}</h${block.level}>\n`;
    case 'paragraph':
      return `<p${idAttr}>${renderInline(paragraphInline(block), options)}</p>\n`;
    case 'code': {
      const lang = block.lang ? ` language-${escapeHtml(block.lang)}` : '';
      const body = escapeHtml(block.codeLines.join('\n') + (block.tail ? `\n${block.tail}` : ''));
      const unclosed = block.unclosed ? ' data-unclosed="true"' : '';
      return `<pre${idAttr}${unclosed}><code class="md-code-block${lang}">${body}</code></pre>\n`;
    }
    case 'thematicBreak':
      return `<hr${idAttr}>\n`;
    case 'blockquote':
      return `<blockquote${idAttr}>\n${renderBlocks(block.children, options)}</blockquote>\n`;
    case 'list': {
      const tag = block.ordered ? 'ol' : 'ul';
      const startAttr = block.ordered && block.start !== 1 ? ` start="${block.start}"` : '';
      let out = `<${tag}${idAttr}${startAttr}>\n`;
      for (const item of block.items) {
        out += `<li${options.withIds === false ? '' : ` id="${escapeHtml(item.id)}"`}>`;
        // Tight lists render a sole leading paragraph as inline content.
        const kids = item.children;
        if (block.tight && kids.length === 1 && kids[0]?.type === 'paragraph') {
          const p = kids[0];
          out += renderInline(paragraphInline(p), options);
        } else {
          out += '\n' + renderBlocks(kids, options);
        }
        out += `</li>\n`;
      }
      out += `</${tag}>\n`;
      return out;
    }
    case 'table': {
      let out = `<table${idAttr}>\n<thead>\n<tr>`;
      block.header.forEach((cell, i) => {
        const align = block.align[i];
        const style = align ? ` style="text-align:${align}"` : '';
        out += `<th${style}>${renderInline(cell.inline ?? inlineOf(cell.raw, cell.inline), options)}</th>`;
      });
      out += `</tr>\n</thead>\n<tbody>\n`;
      for (const row of block.rows) {
        out += '<tr>';
        row.forEach((cell, i) => {
          const align = block.align[i];
          const style = align ? ` style="text-align:${align}"` : '';
          out += `<td${style}>${renderInline(cell.inline ?? inlineOf(cell.raw, cell.inline), options)}</td>`;
        });
        out += `</tr>\n`;
      }
      out += `</tbody>\n</table>\n`;
      return out;
    }
    case 'listItem':
      return `<li${idAttr}>\n${renderBlocks(block.children, options)}</li>\n`;
    case 'document':
      return renderBlocks(block.blocks, options);
    default:
      return '';
  }
}

/** Render a parsed document (or any block list) to an HTML string. */
export function renderHtml(doc: Document | Block[], options: RenderOptions = {}): string {
  const blocks = Array.isArray(doc) ? doc : doc.blocks;
  return renderBlocks(blocks, options);
}
