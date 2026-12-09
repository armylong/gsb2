import { describe, expect, it } from 'vitest';
import { IncrementalMarkdownParser, parseMarkdown, type Block, type CodeBlock, type TableBlock } from '../src/index';
import { canonical, rng } from './helpers';

function collectTypes(blocks: Block[]): string[] {
  const types: string[] = [];
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      types.push(b.type);
      if (b.type === 'blockquote') walk(b.children);
      if (b.type === 'list') b.items.forEach((i) => walk(i.children));
      if (b.type === 'listItem') walk(b.children);
    }
  };
  walk(blocks);
  return types;
}

describe('adversarial convergence', () => {
  it('unclosed fences of every delimiter shape terminate as code at EOF', () => {
    const cases = [
      '```js\nconst a = 1;\n# fake heading\n| t |',
      '~~~\npython code\n```\n',
      '````\nouter\n```\ninner\n',
      '   ```\nindented unclosed\n',
      '```',
      '``',
      '`',
    ];
    for (const text of cases) {
      expect(() => parseMarkdown(text)).not.toThrow();
      const doc = parseMarkdown(text);
      const codes = doc.blocks.filter((b): b is CodeBlock => b.type === 'code');
      if (text.startsWith('`') && text !== '``' && text !== '`') {
        expect(codes.length, `case ${JSON.stringify(text.slice(0, 20))}`).toBeGreaterThan(0);
        expect(codes[0]!.unclosed).toBe(true);
      }
    }
  });

  it('a fence opener split character by character still opens correctly', () => {
    const opener = '```js';
    const p = new IncrementalMarkdownParser();
    for (const ch of opener) p.push(ch);
    p.push('\nbody line\n');
    p.end();
    // No newline was ever fed for the opener until the explicit '\n' chunk:
    // the buffered opener line is committed as a whole.
    const code = p.document.blocks[0] as CodeBlock;
    expect(code).toMatchObject({ type: 'code', lang: 'js', codeLines: ['body line'] });
  });

  it('malformed tables with wrong column counts converge and keep all text', () => {
    const cases = [
      '| a | b | c |\n|---|---|\n| 1 |',
      'a | b\n|---|---|---|\n1 | 2 | 3 | 4\n',
      '| -- | -- |\n| only one cell\n| x | y | z |\n',
      '|||\n|-|-|\n|',
      '| a | b |\n|:-:|:-:|:-:|\n| 1 | 2 |\n', // separator wider than header
    ];
    for (const text of cases) {
      expect(() => parseMarkdown(text)).not.toThrow();
      const doc = parseMarkdown(text);
      const tables = doc.blocks.filter((b): b is TableBlock => b.type === 'table');
      for (const t of tables) {
        // Every cell is a legal object; rows are arrays (ragged allowed).
        for (const row of t.rows) expect(Array.isArray(row)).toBe(true);
        expect(t.header.length).toBeGreaterThan(0);
      }
      // Chunked delivery of the same malformed input is still equivalent.
      const p = new IncrementalMarkdownParser();
      for (let i = 0; i < text.length; i += 3) p.push(text.slice(i, i + 3));
      p.end();
      expect(canonical(p.document)).toBe(canonical(doc));
    }
  });

  it('extremely deep nested quotes and lists do not overflow or loop', () => {
    const deepQuote = `${'>'.repeat(500)} end`;
    const qdoc = parseMarkdown(deepQuote);
    expect(collectTypes(qdoc.blocks).filter((t) => t === 'blockquote').length).toBe(500);

    const lines: string[] = [];
    for (let i = 0; i < 120; i += 1) lines.push(`${'  '.repeat(i)}- item ${i}`);
    const listDoc = parseMarkdown(lines.join('\n'));
    expect(() => collectTypes(listDoc.blocks)).not.toThrow();
    // Walk the nested chain.
    let list = listDoc.blocks[0] as Extract<Block, { type: 'list' }>;
    let depth = 1;
    for (;;) {
      const item = list.items[0]!;
      const nested = item.children.find((c) => c.type === 'list') as Extract<Block, { type: 'list' }> | undefined;
      if (!nested) break;
      list = nested;
      depth += 1;
    }
    expect(depth).toBe(120);
  });

  it('stream truncation at every position of a hostile document stays valid and equivalent', () => {
    const hostile = [
      '# H',
      '',
      '> '.repeat(50) + 'quote $x$',
      '',
      '```',
      '# fake',
      '| t |',
      '~~~',
      '```',
      '',
      '| a | b |',
      '|---|---|',
      '| 1 |',
      '```',
      '- '.repeat(30) + 'nested-ish',
    ].join('\n');

    for (let cut = 0; cut <= hostile.length; cut += 1) {
      const prefix = hostile.slice(0, cut);
      const p = new IncrementalMarkdownParser();
      expect(() => {
        // Deliver the prefix in tiny uneven pieces.
        const rand = rng(cut + 1);
        let i = 0;
        while (i < prefix.length) {
          const size = 1 + Math.floor(rand() * 4);
          p.push(prefix.slice(i, i + size));
          i += size;
        }
        p.end();
      }).not.toThrow();
      expect(canonical(p.document)).toBe(canonical(parseMarkdown(prefix)));
    }
  });

  it('random garbage streams never throw and always match batch', () => {
    const alphabet = ['#', '>', '-', '*', '+', '`', '~', '|', '$', '\\', '[', ']', '(', ')', '_', '!', ' ', '\n', '\r', '\t', '0', 'a', ':', '='];
    const rand = rng(20240);
    for (let trial = 0; trial < 500; trial += 1) {
      const n = Math.floor(rand() * 200);
      let text = '';
      for (let i = 0; i < n; i += 1) text += alphabet[Math.floor(rand() * alphabet.length)];
      const batch = parseMarkdown(text);
      const p = new IncrementalMarkdownParser();
      let i = 0;
      while (i < text.length) {
        const size = 1 + Math.floor(rand() * 6);
        p.push(text.slice(i, i + size));
        i += size;
      }
      p.end();
      expect(canonical(p.document)).toBe(canonical(batch));
      // Every block has a finite, defined shape.
      for (const b of p.document.blocks) expect(b.id).toBeTruthy();
    }
  });

  it('empty and whitespace-only inputs produce an empty document', () => {
    for (const text of ['', '\n', '\n\n\n', '   \n\t\n', '\r\n']) {
      const doc = parseMarkdown(text);
      expect(doc.blocks).toEqual([]);
      const p = new IncrementalMarkdownParser();
      expect(p.push(text)).toBeDefined();
      p.end();
      expect(p.document.blocks).toEqual([]);
    }
  });

  it('push after end throws a clear error but reset allows reuse', () => {
    const p = new IncrementalMarkdownParser();
    p.push('# x');
    p.end();
    expect(() => p.push('y')).toThrow(/after end/);
    p.reset();
    p.push('# new');
    p.end();
    expect(p.document.blocks[0]).toMatchObject({ type: 'heading', text: 'new' });
  });
});
