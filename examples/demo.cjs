/*
 * Streaming demo: feed a Markdown document through the parser in uneven
 * fragments, print the block events as they arrive, then render HTML.
 * Run: npm run demo
 */
const { IncrementalMarkdownParser, renderHtml } = require('../dist/index.js');

const markdown = [
  '# 流式渲染示例',
  '',
  '公式 $a^2 + b^2 = c^2$ 与行内 `push(chunk)`。',
  '',
  '- 第一项',
  '  - 嵌套项',
  '- 第二项',
  '',
  '> 引用中的 **加粗**',
  '',
  '```ts',
  '// 代码块里的 # 标题和 | 表格 都不会误闭合',
  'const hello = (name: string) => `hi ${name}`;',
  '```',
  '',
  '| 输入 | 输出 |',
  '|---|---|',
  '| 任意切分 | 同一棵树 |',
  '',
].join('\n');

// Deliberately uneven fragments, including splits inside the fence and table.
const fragments = [
  '# 流式渲染示',
  '例\n\n公式 $a^2',
  ' + b^2 = c^2$ 与行内 `push(chunk)`。\n\n',
  '- 第一项\n  - 嵌套项\n- 第二项\n\n',
  '> 引用中的 **加粗**\n\n',
  '```ts\n// 代码块里的 # 标题和 | 表格 都不会误闭合\n',
  'const hello = (name: string) => `hi ${name}`;\n',
  '```\n\n',
  '| 输入 | 输出 |\n|---|---|\n| 任意切分 | 同一棵树 |\n',
];

const parser = new IncrementalMarkdownParser({
  onUpdate: (events) => {
    for (const e of events) {
      if (e.kind === 'upsert') {
        const b = e.block;
        const detail =
          b.type === 'heading' ? ` level=${b.level} text=${JSON.stringify(b.text)}`
          : b.type === 'code' ? ` lang=${b.lang || '-'} lines=${b.codeLines.length} unclosed=${b.unclosed}`
          : b.type === 'list' ? ` items=${b.items.length} ordered=${b.ordered}`
          : b.type === 'table' ? ` cols=${b.colCount} rows=${b.rows.length}`
          : b.type === 'blockquote' ? ` depth=${b.depth}`
          : b.type === 'paragraph' ? ` lines=${b.lines.length}`
          : '';
        console.log(`  [event] upsert ${b.id} <${b.type}>${detail}`);
      } else if (e.kind === 'tail') {
        console.log(`  [event] tail  ${JSON.stringify(e.text.slice(-24))}`);
      }
    }
  },
});

console.log('Feeding', fragments.length, 'uneven fragments...\n');
for (const f of fragments) parser.push(f);
parser.end();

console.log('\nFinal top-level tree:');
for (const b of parser.document.blocks) {
  console.log(`  - ${b.id} ${b.type}`);
}

console.log('\nRendered HTML:\n');
console.log(renderHtml(parser.document));
