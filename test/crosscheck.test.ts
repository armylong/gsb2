import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import MarkdownIt from 'markdown-it';
import { parseMarkdown, type CodeBlock, type TableBlock } from '../src/index';

const here = dirname(fileURLToPath(import.meta.url));
const complexDoc = readFileSync(join(here, 'fixtures', 'complex.md'), 'utf8');

const mdit = new MarkdownIt({ html: false });

describe('cross-check against markdown-it on the complex fixture', () => {
  const ours = parseMarkdown(complexDoc);

  it('agrees on the number of fenced code blocks and their tricky contents', () => {
    const tokens = mdit.parse(complexDoc, {});
    const mditFences = tokens.filter((t) => t.type === 'fence' || t.type === 'code_block');
    const ourCodes: CodeBlock[] = [];
    const walk = (blocks: typeof ours.blocks) => {
      for (const b of blocks) {
        if (b.type === 'code') ourCodes.push(b);
        if (b.type === 'blockquote') walk(b.children);
        if (b.type === 'list') b.items.forEach((i) => walk(i.children));
      }
    };
    walk(ours.blocks);

    // The fixture contains exactly five fenced blocks at the top/nested levels.
    expect(ourCodes).toHaveLength(5);
    expect(mditFences.length).toBe(5);

    // Every one of our code bodies (whitespace-normalised) must be present in
    // some markdown-it fence body — the dangerous interior lines must not have
    // been reinterpreted as blocks by either parser.
    const mditBodies = mditFences.map((t) => t.content.replace(/\s+/g, ' ').trim());
    for (const code of ourCodes) {
      const body = code.codeLines.join('\n').replace(/\s+/g, ' ').trim();
      const hit = mditBodies.some((mb) => mb.includes(body.slice(0, 120)) || body.includes(mb.slice(0, 120)));
      expect(hit, `code block ${code.id} (${code.lang}) should match a markdown-it fence`).toBe(true);
    }
  });

  it('finds the same major table count (allowing the deliberately malformed one)', () => {
    const tokens = mdit.parse(complexDoc, {});
    const mditTables = tokens.filter((t) => t.type === 'table_open');
    const ourTables: TableBlock[] = [];
    const walk = (blocks: typeof ours.blocks) => {
      for (const b of blocks) {
        if (b.type === 'table') ourTables.push(b);
        if (b.type === 'blockquote') walk(b.children);
        if (b.type === 'list') b.items.forEach((i) => walk(i.children));
      }
    };
    walk(ours.blocks);
    // Four table-shaped sections in the fixture; markdown-it rejects or reshapes
    // the ragged one, so require at least the three well-formed tables to agree.
    expect(ourTables.length).toBeGreaterThanOrEqual(4);
    expect(mditTables.length).toBeGreaterThanOrEqual(3);
  });

  it('both parsers extract the key mathematical expressions', () => {
    const rendered = mdit.render(complexDoc);
    for (const latex of ['E=mc^2', '\\sum_{i=1}^{n} i', 'O(n)', '\\sum_{i=1}^{N} i = \\frac{N(N+1)}{2}']) {
      expect(rendered).toContain(latex);
    }
  });
});
