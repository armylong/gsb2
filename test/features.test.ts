import { describe, expect, it } from 'vitest';
import {
  IncrementalMarkdownParser,
  parseInline,
  parseMarkdown,
  renderHtml,
  type Block,
  type HeadingBlock,
  type ListBlock,
  type ParagraphBlock,
  type CodeBlock,
  type TableBlock,
  type BlockQuoteBlock,
  type UpdateEvent,
} from '../src/index';

function findBlocks(doc: { blocks: Block[] }, type: Block['type']): Block[] {
  const out: Block[] = [];
  const walk = (blocks: Block[]) => {
    for (const b of blocks) {
      if (b.type === type) out.push(b);
      if (b.type === 'blockquote') walk(b.children);
      if (b.type === 'list') for (const it of b.items) walk(it.children);
      if (b.type === 'listItem') walk(b.children);
    }
  };
  walk(doc.blocks);
  return out;
}

describe('headings', () => {
  it('parses ATX levels 1-6 and handles closing hashes and edge cases', () => {
    const doc = parseMarkdown(
      ['# H1', '## H2', '### H3', '#### H4', '##### H5', '###### H6', '####### seven', '', '# Closed #', '# #', '   ## Indented'].join('\n'),
    );
    const hs = doc.blocks.filter((b): b is HeadingBlock => b.type === 'heading');
    expect(hs.map((h) => [h.level, h.text])).toEqual([
      [1, 'H1'],
      [2, 'H2'],
      [3, 'H3'],
      [4, 'H4'],
      [5, 'H5'],
      [6, 'H6'],
      [1, 'Closed'],
      [1, ''],
      [2, 'Indented'],
    ]);
    const seven = doc.blocks.find((b) => b.type === 'paragraph') as ParagraphBlock;
    expect(seven.lines[0]).toBe('####### seven');
  });

  it('supports setext underlines and distinguishes a standalone hr', () => {
    const doc = parseMarkdown('Title\n=====\n\nSub title\n---\n\n---\n');
    const hs = doc.blocks.filter((b): b is HeadingBlock => b.type === 'heading');
    expect(hs.map((h) => [h.level, h.text])).toEqual([
      [1, 'Title'],
      [2, 'Sub title'],
    ]);
    expect(doc.blocks.some((b) => b.type === 'thematicBreak')).toBe(true);
  });
});

describe('inline math and inline nodes', () => {
  it('parses inline and display math with correct values', () => {
    const doc = parseMarkdown('公式 $x+y$ 与 $$a=b$$ 结束');
    const p = doc.blocks[0] as ParagraphBlock;
    const maths = p.inline!.filter((n) => n.type === 'math');
    expect(maths).toHaveLength(2);
    expect(maths[0]).toMatchObject({ type: 'math', value: 'x+y', display: false });
    expect(maths[1]).toMatchObject({ type: 'math', value: 'a=b', display: true });
  });

  it('does not treat spaced currency dollars as math and keeps code-span dollars literal', () => {
    const doc = parseMarkdown('价格 $5 and $10\n`$code$`');
    const paras = doc.blocks.filter((b): b is ParagraphBlock => b.type === 'paragraph');
    expect(paras).toHaveLength(1);
    const inline = paras[0]!.inline ?? [];
    const mathNodes = inline.filter((n) => n.type === 'math');
    expect(mathNodes).toHaveLength(0);
    const code = inline.find((n) => n.type === 'code');
    expect(code?.value).toBe('$code$');
  });

  it('parses emphasis, strong, strike and links', () => {
    const nodes = parseInline('**b *i* `c`** ~~s~~ [t](https://x.io "T")');
    const strong = nodes.find((n) => n.type === 'strong');
    expect(strong?.children?.some((c) => c.type === 'emphasis')).toBe(true);
    expect(strong?.children?.some((c) => c.type === 'code' && c.value === 'c')).toBe(true);
    expect(nodes.some((n) => n.type === 'strike')).toBe(true);
    const link = nodes.find((n) => n.type === 'link');
    expect(link?.href).toBe('https://x.io');
    expect(link?.title).toBe('T');
  });

  it('preserves LaTeX backslashes inside math', () => {
    const p = parseMarkdown('$\\sum_{i=1}^{n}$').blocks[0] as ParagraphBlock;
    expect(p.inline!.find((n) => n.type === 'math')?.value).toBe('\\sum_{i=1}^{n}');
  });
});

describe('nested lists', () => {
  it('builds a four-level bullet tree with stable columns', () => {
    const md = ['- a', '  - b', '    - c', '      - d', '- e'].join('\n');
    const doc = parseMarkdown(md);
    const list = doc.blocks[0] as ListBlock;
    expect(list.type).toBe('list');
    expect(list.ordered).toBe(false);
    expect(list.tight).toBe(true);
    expect(list.items).toHaveLength(2);
    const a = list.items[0]!;
    expect(a.marker).toBe('-');
    expect(a.contentCol).toBe(2);
    const l2 = a.children[1] as ListBlock; // paragraph "a" then nested list
    expect(l2.items[0]!.marker).toBe('-');
    const b = l2.items[0]!;
    const l3 = b.children[1] as ListBlock;
    const c = l3.items[0]!;
    const l4 = c.children[1] as ListBlock;
    expect(l4.items[0]!.children[0]).toMatchObject({ type: 'paragraph', lines: ['d'] });
  });

  it('parses ordered lists with start and both delimiters', () => {
    const doc = parseMarkdown('3. three\n4. four\n\n1) paren one\n2) paren two');
    const lists = findBlocks(doc, 'list') as ListBlock[];
    const orderedDot = lists.find((l) => l.ordered && l.orderedDelim === '.');
    expect(orderedDot?.start).toBe(3);
    expect(orderedDot?.items.map((i) => i.marker)).toEqual(['3.', '4.']);
    const orderedParen = lists.find((l) => l.ordered && l.orderedDelim === ')');
    expect(orderedParen?.items).toHaveLength(2);
  });

  it('keeps list, code block and trailing paragraph in one item', () => {
    const md = ['- item', '', '  ```ts', '  const a = 1;', '  ```', '  after'].join('\n');
    const doc = parseMarkdown(md);
    const list = doc.blocks[0] as ListBlock;
    const item = list.items[0]!;
    expect(item.children.map((c) => c.type)).toEqual(['paragraph', 'code', 'paragraph']);
    const code = item.children[1] as CodeBlock;
    expect(code.lang).toBe('ts');
    expect(code.codeLines).toEqual(['const a = 1;']);
    expect((item.children[2] as ParagraphBlock).lines).toEqual(['after']);
    expect(list.tight).toBe(false);
  });
});

describe('blockquotes', () => {
  it('builds deep nested quote chains from spaced and compact markers', () => {
    const doc = parseMarkdown('> a\n> > b\n> > > c\n>> d');
    const q1 = doc.blocks[0] as BlockQuoteBlock;
    expect(q1.depth).toBe(1);
    expect((q1.children[0] as ParagraphBlock).lines).toEqual(['a']);
    const q2 = q1.children[1] as BlockQuoteBlock;
    expect(q2.depth).toBe(2);
    const q3 = q2.children[1] as BlockQuoteBlock;
    expect(q3.depth).toBe(3);
    expect((q3.children[0] as ParagraphBlock).lines).toEqual(['c']);
    // The compact `>> d` line continues the outer quote and opens a nested
    // depth-2 quote as the last child of the outer blockquote.
    const qCompact = q1.children[q1.children.length - 1] as BlockQuoteBlock;
    expect(qCompact.depth).toBe(2);
    expect((qCompact.children[0] as ParagraphBlock).lines).toEqual(['d']);
    expect(doc.blocks).toHaveLength(1);
  });

  it('supports 200 levels without recursion or error', () => {
    const md = `${'>'.repeat(200)} deep formula $x$`;
    const doc = parseMarkdown(md);
    let q = doc.blocks[0] as BlockQuoteBlock;
    let depth = 1;
    while (q.children[0]?.type === 'blockquote') {
      q = q.children[0] as BlockQuoteBlock;
      depth += 1;
    }
    expect(depth).toBe(200);
    expect((q.children[0] as ParagraphBlock).lines[0]).toContain('deep formula');
  });

  it('can contain a list and a fenced code block', () => {
    const md = ['> - one', '> - two', '>', '> ```py', '> print(1)', '> ```'].join('\n');
    const doc = parseMarkdown(md);
    const q = doc.blocks[0] as BlockQuoteBlock;
    const list = q.children.find((c) => c.type === 'list') as ListBlock;
    expect(list.items).toHaveLength(2);
    const code = q.children.find((c) => c.type === 'code') as CodeBlock;
    expect(code.lang).toBe('py');
    expect(code.codeLines).toEqual(['print(1)']);
  });
});

describe('fenced code blocks', () => {
  it('never closes on headings, tables or other delimiter syntax inside a longer run', () => {
    const md = [
      '````ts',
      '# not a heading',
      '| a | b |',
      '```js',
      '~~~tilde',
      '```',
      '````',
    ].join('\n');
    const doc = parseMarkdown(md);
    const codes = findBlocks(doc, 'code') as CodeBlock[];
    expect(codes).toHaveLength(1);
    const code = codes[0]!;
    expect(code.fenceChar).toBe('`');
    expect(code.fenceLength).toBe(4);
    expect(code.unclosed).toBe(false);
    expect(code.codeLines).toEqual([
      '# not a heading',
      '| a | b |',
      '```js',
      '~~~tilde',
      '```',
    ]);
  });

  it('requires a closing run at least as long as the opener and matches char', () => {
    const md = '````js\n```\nstill code\n````\n';
    const code = parseMarkdown(md).blocks[0] as CodeBlock;
    expect(code.fenceLength).toBe(4);
    expect(code.codeLines).toEqual(['```', 'still code']);
  });

  it('handles tilde fences and up to 3 spaces of indentation with de-indent', () => {
    const md = '   ~~~python\n   print(1)\n   ~~~\n';
    const code = parseMarkdown(md).blocks[0] as CodeBlock;
    expect(code.fenceChar).toBe('~');
    expect(code.indent).toBe(3);
    expect(code.lang).toBe('python');
    expect(code.codeLines).toEqual(['print(1)']);
  });

  it('treats an unclosed fence at EOF as a legal code block', () => {
    const md = '```js\nconst x = 1;\nconst y = 2;';
    const doc = parseMarkdown(md);
    const code = doc.blocks[0] as CodeBlock;
    expect(code.unclosed).toBe(true);
    expect(code.codeLines).toEqual(['const x = 1;', 'const y = 2;']);
  });

  it('survives fence delimiters split across chunks', () => {
    const p = new IncrementalMarkdownParser();
    const events: UpdateEvent[] = [];
    events.push(...p.push('``'));
    events.push(...p.push('`js\n'));
    events.push(...p.push('const a = 1;\n'));
    events.push(...p.push('`'));
    events.push(...p.push('``\n'));
    events.push(...p.end());
    const code = p.document.blocks[0] as CodeBlock;
    expect(code.lang).toBe('js');
    expect(code.codeLines).toEqual(['const a = 1;']);
    expect(code.unclosed).toBe(false);
    expect(events.some((e) => e.kind === 'upsert')).toBe(true);
  });
});

describe('pipe tables', () => {
  it('parses header, alignment and rows', () => {
    const md = '| A | B | C |\n|:--|:-:|--:|\n| 1 | 2 | 3 |\n';
    const table = parseMarkdown(md).blocks[0] as TableBlock;
    expect(table.type).toBe('table');
    expect(table.align).toEqual(['left', 'center', 'right']);
    expect(table.header.map((c) => c.raw)).toEqual(['A', 'B', 'C']);
    expect(table.rows.map((r) => r.map((c) => c.raw))).toEqual([['1', '2', '3']]);
    expect(table.header[0]!.inline?.[0]).toMatchObject({ type: 'text', value: 'A' });
  });

  it('accepts tables without outer pipes', () => {
    const md = 'a | b\n--- | ---\n1 | 2\n';
    const table = parseMarkdown(md).blocks[0] as TableBlock;
    expect(table.header.map((c) => c.raw)).toEqual(['a', 'b']);
    expect(table.rows[0]!.map((c) => c.raw)).toEqual(['1', '2']);
  });

  it('keeps ragged malformed rows without throwing or losing text', () => {
    const md = '| H1 | H2 | H3 |\n|---|---|\n| a | b |\n| 1 | 2 | 3 | 4 |\n| solo |\n';
    const table = parseMarkdown(md).blocks[0] as TableBlock;
    expect(table.colCount).toBe(2);
    expect(table.header.map((c) => c.raw)).toEqual(['H1', 'H2', 'H3']);
    expect(table.rows).toHaveLength(3);
    expect(table.rows[1]!.map((c) => c.raw)).toEqual(['1', '2', '3', '4']);
    expect(table.rows[2]!.map((c) => c.raw)).toEqual(['solo']);
  });

  it('does not turn a delimiter without a header into a table', () => {
    const doc = parseMarkdown('|---|---|\n| a | b |\n');
    expect(doc.blocks.some((b) => b.type === 'table')).toBe(false);
  });

  it('parses tables inside blockquotes with repeated > prefixes', () => {
    const md = '> | A | B |\n> |---|---|\n> | 1 | 2 |\n> | 3 | 4 |\n';
    const q = parseMarkdown(md).blocks[0] as BlockQuoteBlock;
    const table = q.children.find((c) => c.type === 'table') as TableBlock;
    expect(table).toBeDefined();
    expect(table.header.map((c) => c.raw)).toEqual(['A', 'B']);
    expect(table.rows.map((r) => r.map((c) => c.raw))).toEqual([
      ['1', '2'],
      ['3', '4'],
    ]);
  });

  it('parses tables indented inside list items and keeps following text in the item', () => {
    const md = '- item\n\n  | A | B |\n  |---|---|\n  | 1 | 2 |\n\n  after';
    const list = parseMarkdown(md).blocks[0] as ListBlock;
    const item = list.items[0]!;
    expect(item.children.map((c) => c.type)).toEqual(['paragraph', 'table', 'paragraph']);
    const table = item.children[1] as TableBlock;
    expect(table.rows[0]!.map((c) => c.raw)).toEqual(['1', '2']);
    expect((item.children[2] as ParagraphBlock).lines).toEqual(['after']);
  });
});

describe('streaming events', () => {
  it('emits coalesced upserts with stable ids and a tail event', () => {
    const received: UpdateEvent[][] = [];
    const all: UpdateEvent[] = [];
    const p = new IncrementalMarkdownParser({ onUpdate: (e) => received.push(e) });
    all.push(...p.push('# Hea'));
    expect(all.some((e) => e.kind === 'tail' && e.text === '# Hea')).toBe(true);
    all.push(...p.push('ding\n\n- a\n- b\n'));
    all.push(...p.end());
    const upserts = all.filter((e) => e.kind === 'upsert');
    expect(upserts.length).toBeGreaterThan(0);
    expect(upserts.every((e) => e.kind === 'upsert' && e.block.id)).toBe(true);
    expect(received.length).toBeGreaterThan(0);
    expect(p.document.blocks[0]).toMatchObject({ type: 'heading', text: 'Heading' });
    expect(p.document.blocks.some((b) => b.type === 'list')).toBe(true);
  });

  it('renderHtml escapes content and wraps math', () => {
    const html = renderHtml(parseMarkdown('# T\n\n$x<y$ & `<z>`'));
    expect(html).toContain('<h1 id="h1">T</h1>');
    expect(html).toContain('data-latex="x&lt;y"');
    expect(html).toContain('&lt;z&gt;');
  });
});
