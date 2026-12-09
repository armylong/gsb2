/*
 * Standalone performance benchmark for streaming-md-block-parser.
 * Run: npm run bench  (builds first, then runs this file against dist/)
 *
 * It reports per-update latency at ~100k characters, total streaming
 * throughput, finest-fragmentation (char-by-char) cost, and a naive
 * "re-parse the whole document on every append" baseline for contrast.
 */
const { performance } = require('node:perf_hooks');
const { IncrementalMarkdownParser, parseMarkdown } = require('../dist/index.js');

function canonical(doc) {
  return JSON.stringify(doc, (key, value) => (key === 'revision' ? undefined : value));
}

function buildLargeDoc(target = 120_000) {
  const codeLines = Array.from({ length: 24 }, (_, i) =>
    `  const value${i} = compute(${i}, options); // line ${i} with $x_${i}$`).join('\n');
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

function stats(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const p = (q) => s[Math.min(s.length - 1, Math.floor((q / 100) * s.length))];
  return {
    median: p(50),
    p90: p(90),
    p99: p(99),
    max: s[s.length - 1],
    mean: s.reduce((a, b) => a + b, 0) / s.length,
  };
}

const fmt = (x) => `${(x * 1000).toFixed(3)} us`;

function main() {
  const doc = buildLargeDoc(120_000);
  console.log(`\nDocument size: ${doc.length} chars (~${(Buffer.byteLength(doc, 'utf8') / 1024).toFixed(1)} KiB UTF-8)\n`);

  // ---- Scenario 1: per-push latency at ~100k committed chars -------------
  const primeLen = 100_000;
  const prime = doc.slice(0, primeLen);
  const p = new IncrementalMarkdownParser();
  for (let i = 0; i < prime.length; i += 4096) p.push(prime.slice(i, i + 4096));

  const frags = [];
  for (let i = 0; i < 500; i += 1) {
    // Every fragment is one complete physical line, so each push exercises the
    // full line state machine (including block mutation + root dirty tracking),
    // not just the partial-line buffer.
    frags.push(i % 5 === 0 ? `code line ${i}: const v${i} = f(${(i % 7).toString()});\n`
      : `追加完整行 ${i}，含公式 $x_${i}$ 与 \`code${i}\`。\n`);
  }
  const samples = [];
  for (const f of frags) {
    const t0 = performance.now();
    p.push(f);
    samples.push(performance.now() - t0);
  }
  p.end();
  const st = stats(samples);
  console.log('Scenario 1 — incremental push at ~100k chars, 500 small fragments:');
  console.log(`  median ${fmt(st.median)} | p90 ${fmt(st.p90)} | p99 ${fmt(st.p99)} | max ${fmt(st.max)} | mean ${fmt(st.mean)}`);
  console.log(`  sub-millisecond per update: ${st.p99 < 1 ? 'PASS' : 'FAIL (p99 >= 1ms)'}\n`);

  // ---- Scenario 2: stream the whole doc in 128-char chunks ---------------
  const q = new IncrementalMarkdownParser();
  const t0 = performance.now();
  for (let i = 0; i < doc.length; i += 128) q.push(doc.slice(i, i + 128));
  q.end();
  const streamMs = performance.now() - t0;
  const batchMs = (() => {
    const a = performance.now();
    parseMarkdown(doc);
    return performance.now() - a;
  })();
  const equivalent = canonical(q.document) === canonical(parseMarkdown(doc));
  console.log('Scenario 2 — full 120k doc in 128-char chunks:');
  console.log(`  streamed total ${streamMs.toFixed(1)} ms | one-shot parse ${batchMs.toFixed(1)} ms | tree identical: ${equivalent}`);
  console.log(`  throughput ~${(doc.length / streamMs).toFixed(1)} k chars/ms\n`);

  // ---- Scenario 3: char-by-char finest fragmentation on 20k ------------
  const small = buildLargeDoc(20_000).slice(0, 20_000);
  const r = new IncrementalMarkdownParser();
  const t1 = performance.now();
  for (const ch of small) r.push(ch);
  r.end();
  const charMs = performance.now() - t1;
  console.log('Scenario 3 — char-by-char delivery of 20k chars:');
  console.log(`  total ${charMs.toFixed(1)} ms (${(small.length / charMs).toFixed(1)} k chars/ms), tree identical: ${canonical(r.document) === canonical(parseMarkdown(small))}\n`);

  // ---- Scenario 4: naive whole-document reparse on every append ----------
  const base = buildLargeDoc(30_000);
  const step = 100;
  const rounds = 200;
  const naiveDoc = base.slice(0, 20_000);
  let naiveMs = 0;
  let incMs = 0;
  const inc = new IncrementalMarkdownParser();
  inc.push(naiveDoc);
  const tInc0 = performance.now();
  for (let i = 0; i < rounds; i += 1) {
    const chunk = base.slice(20_000 + i * step, 20_000 + (i + 1) * step);
    inc.push(chunk); // incremental: O(chunk)
  }
  inc.end();
  incMs = performance.now() - tInc0;

  const tNaive0 = performance.now();
  let current = naiveDoc;
  for (let i = 0; i < rounds; i += 1) {
    current += base.slice(20_000 + i * step, 20_000 + (i + 1) * step);
    parseMarkdown(current); // naive: re-parse everything
  }
  naiveMs = performance.now() - tNaive0;
  console.log('Scenario 4 — 200 appends x 100 chars onto a ~20k->40k doc:');
  console.log(`  incremental parser total ${incMs.toFixed(2)} ms`);
  console.log(`  re-parse whole doc each time total ${naiveMs.toFixed(2)} ms  (${(naiveMs / Math.max(incMs, 1e-6)).toFixed(0)}x slower)\n`);
}

main();
