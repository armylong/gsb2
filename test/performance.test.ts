import { describe, expect, it } from 'vitest';
import { IncrementalMarkdownParser, parseMarkdown } from '../src/index';
import { canonical } from './helpers';

/** Build a long, feature-rich document of at least `target` characters. */
function buildLargeDoc(target = 120_000): string {
  const codeLines = Array.from({ length: 24 }, (_, i) => `  const value${i} = compute(${i}, options); // line ${i} with $x_${i}$`).join('\n');
  const section = [
    '## 性能章节',
    '',
    `这是第 ${'x'.repeat(40)} 个段落，包含行内公式 $a_{n} = ${'1+'.repeat(20)}1$、行内代码 \`push(chunk)\` 与 **粗体**。`,
    '',
    '- 第一层列表项，文本 '.repeat(3),
    '  - 第二层列表项 $O(k)$',
    '    - 第三层列表项',
    '- 另一个第一层项',
    '',
    '> 引用段落，$y = f(x)$，包含 `code`。',
    '> > 嵌套引用',
    '',
    '```ts',
    codeLines,
    '# 代码里的假标题',
    '| 假 | 表格 |',
    '```',
    '',
    '| 列 A | 列 B | 列 C |',
    '|:-----|------:|:-----:|',
    ...Array.from({ length: 12 }, (_, i) => `| 数据 ${i} | ${i * 13} | $v_${i}$ |`),
    '',
    '结尾段落，用于持续追加场景。',
    '',
  ].join('\n');
  let doc = '';
  while (doc.length < target) doc += section;
  return doc;
}

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx] as number;
}

describe('performance at 100k character scale', () => {
  const doc = buildLargeDoc(120_000);
  expect(doc.length).toBeGreaterThan(100_000);

  it('streams the whole document in small chunks and matches the batch tree', () => {
    const p = new IncrementalMarkdownParser();
    const chunkSize = 128;
    const t0 = performance.now();
    for (let i = 0; i < doc.length; i += chunkSize) {
      p.push(doc.slice(i, i + chunkSize));
    }
    p.end();
    const elapsed = performance.now() - t0;
    expect(canonical(p.document)).toBe(canonical(parseMarkdown(doc)));
    // Generous machine-independent bound; the implementation is O(total input).
    expect(elapsed).toBeLessThan(3000);
  });

  it('keeps individual incremental push latency sub-millisecond at ~100k size', () => {
    // Prime a parser to roughly 100k committed characters in coarse chunks.
    const primeLen = 100_000;
    const prime = doc.slice(0, primeLen);
    const p = new IncrementalMarkdownParser();
    for (let i = 0; i < prime.length; i += 4096) p.push(prime.slice(i, i + 4096));

    // Measure realistic small appends (each a short fragment; newlines mixed in).
    const fragments: string[] = [];
    for (let i = 0; i < 240; i += 1) {
      fragments.push(i % 8 === 7 ? 'x'.repeat(8) + '\n' : `追加片段${i} `);
    }
    const latencies: number[] = [];
    for (const frag of fragments) {
      const t0 = performance.now();
      p.push(frag);
      latencies.push(performance.now() - t0);
    }
    p.end();

    const sorted = [...latencies].sort((a, b) => a - b);
    const median = percentile(sorted, 50);
    const p99 = percentile(sorted, 99);
    // Report for the record; thresholds stay generous to avoid CI flakiness.
    console.log(`[perf] push n=${latencies.length} at ~${primeLen} chars: median=${median.toFixed(4)}ms p99=${p99.toFixed(4)}ms max=${sorted[sorted.length - 1]!.toFixed(4)}ms`);
    expect(median).toBeLessThan(1);
    expect(p99).toBeLessThan(5);
  });

  it('does not degrade per-update cost with document size (20k vs 100k)', () => {
    const measureAt = (size: number): number => {
      const p = new IncrementalMarkdownParser();
      const prime = doc.slice(0, size);
      for (let i = 0; i < prime.length; i += 8192) p.push(prime.slice(i, i + 8192));
      const samples: number[] = [];
      for (let i = 0; i < 100; i += 1) {
        const frag = i % 10 === 9 ? 'tail line\n' : `delta${i} `;
        const t0 = performance.now();
        p.push(frag);
        samples.push(performance.now() - t0);
      }
      p.end();
      return percentile([...samples].sort((a, b) => a - b), 90);
    };
    const p90Small = measureAt(20_000);
    const p90Large = measureAt(100_000);
    console.log(`[perf] p90 push at 20k=${p90Small.toFixed(4)}ms, at 100k=${p90Large.toFixed(4)}ms`);
    // The large-document update must stay in the same order of magnitude.
    expect(p90Large).toBeLessThan(5);
    expect(p90Large).toBeLessThanOrEqual(Math.max(2, p90Small * 10));
  });
});
