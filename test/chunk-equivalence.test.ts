import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { IncrementalMarkdownParser, parseMarkdown } from '../src/index';
import { canonical, charChunks, parseChunks, randomChunks, rng } from './helpers';

const here = dirname(fileURLToPath(import.meta.url));
const complexDoc = readFileSync(join(here, 'fixtures', 'complex.md'), 'utf8');

/** Drive a parser with arbitrary chunks and return the canonical final tree. */
function canonicalChunks(chunks: string[]): string {
  const p = new IncrementalMarkdownParser();
  for (const c of chunks) p.push(c);
  p.end();
  return canonical(p.document);
}

describe('chunk-boundary invariance on the complex fixture', () => {
  const reference = canonical(parseMarkdown(complexDoc));

  it('is identical under character-by-character delivery', () => {
    expect(canonicalChunks(charChunks(complexDoc))).toBe(reference);
  });

  it.each([1, 2, 3, 5, 8, 13, 32, 64, 257, 1000])('is identical at fixed chunk size %s', (size) => {
    const chunks: string[] = [];
    for (let i = 0; i < complexDoc.length; i += size) chunks.push(complexDoc.slice(i, i + size));
    expect(canonicalChunks(chunks)).toBe(reference);
  });

  it('is identical for 300 seeded uneven chunkings', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      expect(canonicalChunks(randomChunks(complexDoc, seed, 23))).toBe(reference);
    }
  });

  it('is identical when chunks are split at every line boundary and regrouped', () => {
    const lines = complexDoc.split('\n');
    // Deliver each line WITH its newline as its own fragment.
    const chunks = lines.slice(0, -1).map((l) => `${l}\n`);
    chunks.push(lines[lines.length - 1] as string);
    expect(canonicalChunks(chunks)).toBe(reference);
  });

  it('is identical for chunks cut exactly at every fence/table boundary region', () => {
    // Build chunks whose cuts land on every occurrence of ```, ~~~ and |---.
    const cutPoints = new Set<number>([0, complexDoc.length]);
    const re = /(```|~~~|\|---)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(complexDoc))) {
      cutPoints.add(m.index);
      cutPoints.add(m.index + 1);
      cutPoints.add(m.index + m[0].length);
    }
    const points = [...cutPoints].sort((a, b) => a - b);
    const chunks: string[] = [];
    for (let i = 0; i < points.length - 1; i += 1) {
      chunks.push(complexDoc.slice(points[i], points[i + 1]));
    }
    expect(canonicalChunks(chunks)).toBe(reference);
  });
});

describe('truncation oracle: streaming a prefix equals batch-parsing that prefix', () => {
  it('holds for every prefix of the complex fixture', () => {
    for (let end = 0; end <= complexDoc.length; end += 1) {
      const prefix = complexDoc.slice(0, end);
      const batch = canonical(parseMarkdown(prefix));
      const streamed = canonicalChunks([prefix]);
      expect(streamed, `prefix ending at ${end}: ${JSON.stringify(prefix.slice(-24))}`).toBe(batch);
    }
  });

  it('holds when every prefix is also delivered char-by-char (sampled positions)', () => {
    const positions = [0, 1, 2, 3, 7, 64, 200, 512, 1000, 1500, complexDoc.length];
    for (const end of positions) {
      const prefix = complexDoc.slice(0, Math.min(end, complexDoc.length));
      const batch = canonical(parseMarkdown(prefix));
      const streamed = canonicalChunks(charChunks(prefix));
      expect(streamed).toBe(batch);
    }
  });
});

describe('fuzz: randomly generated markdown documents', () => {
  const atoms = [
    '# 标题 ',
    '## 子标题 ',
    '普通文本 with $x+1$ and `code` ',
    '- 列表项 ',
    '  - 嵌套项 ',
    '1. 有序项 ',
    '> 引用 ',
    '> > 深引用 ',
    '```ts\n',
    'const x = 1;\n',
    '```\n',
    '~~~\n',
    '~~~  \n',
    '| A | B |\n',
    '|---|---|\n',
    '| 1 | 2 |\n',
    '\n',
    '   ',
    '\r\n',
    '```\n',
    '| malformed | row |\n',
  ];

  it('converges across chunkings for 120 seeded generated docs', () => {
    for (let seed = 1; seed <= 120; seed += 1) {
      const rand = rng(seed * 7919 + 13);
      const parts: string[] = [];
      const len = 40 + Math.floor(rand() * 120);
      for (let i = 0; i < len; i += 1) parts.push(atoms[Math.floor(rand() * atoms.length)] as string);
      const doc = parts.join('');
      const reference = canonical(parseMarkdown(doc));
      expect(canonicalChunks(charChunks(doc)), `char chunks seed ${seed}`).toBe(reference);
      expect(canonicalChunks(randomChunks(doc, seed, 9)), `random chunks seed ${seed}`).toBe(reference);
    }
  });

  it('never throws on arbitrary byte-ish fragments of a generated doc', () => {
    const rand = rng(42);
    for (let trial = 0; trial < 200; trial += 1) {
      const alphabet = ['#', '-', '>', '`', '~', '|', '$', '*', '[', ']', '(', ')', ' ', '\n', '\r', '0', 'a', '\\', ':'];
      let text = '';
      const n = Math.floor(rand() * 120);
      for (let i = 0; i < n; i += 1) text += alphabet[Math.floor(rand() * alphabet.length)];
      expect(() => parseMarkdown(text)).not.toThrow();
      const p = new IncrementalMarkdownParser();
      expect(() => {
        for (const c of randomChunks(text, trial + 1, 5)) p.push(c);
        p.end();
      }).not.toThrow();
    }
  });
});

describe('line ending normalization', () => {
  const md = '# H\r\n\r\n- a\r\n  - b\r\n\r\n> q\r\n\r\n```js\r\nx()\r\n```\r\n';
  it('CRLF / CR / LF yield the same canonical tree', () => {
    const lf = md.replace(/\r\n/g, '\n');
    const cr = lf.replace(/\n/g, '\r');
    const a = canonical(parseMarkdown(lf));
    expect(canonical(parseMarkdown(md))).toBe(a);
    expect(canonical(parseMarkdown(cr))).toBe(a);
  });

  it('handles CRLF split across two chunks', () => {
    const chunks = ['# H\r', '\n\r\n- a\r\n', '  - b\r\n', '\r\n> q\r\n'];
    const doc = parseChunks(chunks);
    expect(doc.blocks[0]).toMatchObject({ type: 'heading', text: 'H' });
    expect(canonical(doc)).toBe(canonical(parseMarkdown('# H\n\n- a\n  - b\n\n> q\n')));
  });
});
