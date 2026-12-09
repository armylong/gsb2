# streaming-md-block-parser

面向实时流式技术文档渲染的 TypeScript 增量 Markdown **块级**解析库。

它解决的核心痛点是：传统方案每收到几个字符就把整篇 Markdown 重新解析一遍，长文档打字时卡顿；分片一旦切在围栏代码块或表格边界上，缺少状态的解析器会把后续整篇文档带偏，代码块还会因为结构重建而闪烁。

本库用一个**确定性的逐行状态机**实现：文本片段先经过跨块行切分缓冲，每个完整物理行只进入状态机一次；批量解析与流式解析走的是同一条代码路径，因此无论输入被切成逐字符、定长块还是任意不均匀片段，最终文档结构树与文本内容完全一致。

## 支持的语法

- 标题：ATX `#`～`######`（含闭合 `#`、最多 3 空格缩进、7 个 `#` 按正文处理），以及 Setext 下划线 `===` / `---`
- 多级嵌套列表：`-` `*` `+` 无序、`1.` / `1)` 有序；按绝对列与内容列维护容器栈，支持任意深度缩进嵌套、列表项内代码块/引用/表格、tight/loose 判定
- 引用：`>`、`> >`、`>>` 等任意深度嵌套；引用内可包含列表、代码块、表格
- 围栏代码块：`` ``` `` 与 `~~~`，定界符长度 ≥ 3 且闭合长度不得短于开场；允许最多 3 空格缩进并按开场缩进/容器前缀去缩进；围栏内部出现标题、表格、另一种围栏（含不同定界符、更短/更长 run）都不会误闭合；未闭合围栏在 EOF 平稳收敛为代码块
- 管道表格：对齐行 `:---` `:--:` `---:`、有无外框管道、转义管道 `\|`；列数错乱的畸形行以 ragged cells 保留全部文本，不抛异常
- 行内数学：`$...$` 与 `$$...$$`，正确保留 LaTeX 反斜杠；带空白的货币式 `$5 ... $10` 不误判；代码跨度内的 `$` 原样保留
- 其它行内：`` `code` `` 代码跨度、`**bold**`、`*em*`、`__bold__`、`_em_`、`~~strike~~`、`[text](url "title")`、反斜杠转义
- 分隔线 `---` / `***` / `___`，段落与软换行
- 零运行时依赖；自带无依赖 HTML 渲染器（数学节点输出带 `data-latex` 的占位，可接 KaTeX/MathJax）

## 安装

```bash
npm install streaming-md-block-parser
# 或在本仓库
npm install
```

要求 Node.js ≥ 18（开发与验证使用 Node 22 + TypeScript 5 + Vitest 3）。

## 快速上手

### 流式接收片段（推荐）

```ts
import { IncrementalMarkdownParser, renderHtml } from 'streaming-md-block-parser';

const parser = new IncrementalMarkdownParser({
  onUpdate(events) {
    for (const e of events) {
      if (e.kind === 'upsert') {
        // e.block 是发生变化的顶层块（嵌套改动会上卷到顶层根节点），
        // 节点 id 在整个会话内稳定，渲染层用 id -> node 做增量 diff。
        renderBlockById(e.block.id, e.block);
      } else if (e.kind === 'tail') {
        // 尚未遇到换行的当前行原文，用于实时预览（不进入提交树）。
        renderLiveLine(e.text);
      }
    }
  },
});

for await (const chunk of readStream()) {
  const events = parser.push(chunk); // 也可以直接拿返回值
  handle(events);
}

parser.end(); // 冲刷最后一个半行、关闭开放块、解析行内节点
console.log(parser.document); // 完整 Document 树
const html = renderHtml(parser.document);
```

`push(chunk)` 返回本次片段产生的、按顶层块合并后的事件数组；`onUpdate` 收到同一数组。事件类型：

```ts
type UpdateEvent =
  | { kind: 'upsert'; block: Block } // 顶层块新增或更新（同 id 替换）
  | { kind: 'remove'; id: string }  // 保留 API（当前追加式状态机不会删除已提交块）
  | { kind: 'reset'; document: Document }
  | { kind: 'tail'; text: string }; // 未终止行的实时原文
```

代码块逐行增长时，同一个 `code` 节点 id 会反复 `upsert`（`revision` 递增），渲染层只需更新该 `<pre>`，不会重建整块、不闪烁；表格的表头段落遇到分隔行时会**原地转换为同 id 的 table 节点**，事件流里表现为同一 id 的 `paragraph → table`。

### 一次性解析

```ts
import { parseMarkdown, renderHtml } from 'streaming-md-block-parser';

const doc = parseMarkdown('# 你好\n\n$x+y$');
console.log(doc.blocks);
console.log(renderHtml(doc));
```

`parseMarkdown(text)` 内部就是 `new IncrementalMarkdownParser().push(text).end()`，与流式路径完全一致——这是「任意切分等价」的根本保证，也是测试中的对比预言机。

### 只需要行内解析 / HTML

```ts
import { parseInline, renderHtml } from 'streaming-md-block-parser';
const inline = parseInline('**粗体** 与 $E=mc^2$');
const html = renderHtml(doc, {
  renderMath: (latex, display) =>
    display ? `<div class="math">${katex.renderToString(latex, { displayMode: true })}</div>`
             : `<span class="math">${katex.renderToString(latex)}</span>`,
});
```

## 文档树

```ts
interface Document { id: 'doc'; type: 'document'; revision: number; blocks: Block[] }
type Block =
  | HeadingBlock      // { level: 1..6, text, inline? }
  | ParagraphBlock    // { lines: string[], tail: string, inline? }
  | CodeBlock         // { fenceChar, fenceLength, indent, lang, codeLines, unclosed }
  | ListBlock         // { ordered, start, bullet, orderedDelim, markerCol, tight, items }
  | ListItemBlock     // { marker, markerCol, contentCol, children }
  | BlockQuoteBlock   // { depth, children }
  | TableBlock        // { align: Align[], header: TableCell[], rows: TableCell[][], colCount }
  | ThematicBreakBlock;
```

`end()` 之后所有文本块带有 `inline: InlineNode[]`（math/code/strong/em/link/text/softbreak 等）。流式过程中节点保留原始行文本，渲染器可随时调用 `parseInline` 或 `renderHtml`。

## 为什么任意切分都等价

1. **`LineSplitter` 只负责切物理行**：识别 `\n`、`\r\n`、`\r`，并处理 CR 恰好被切在两个 chunk 之间的情况；未终止的半行留在缓冲，绝不在半行上做块级判定。
2. **`BlockEngine` 是无回溯的逐行状态机**：维护容器栈（doc / quote / list-item）、代码围栏状态、表格状态、当前段落。围栏状态具有最高优先级——代码块内的每一行（包括看起来像标题、表格、另一种围栏的行）都只按字面量处理，直到满足同字符、run 长度不短于开场、无附加信息的闭合行。
3. **批量与流式同一条路径**：`parseMarkdown` 不复用任何独立的「整篇解析器」，而是把整串文本喂给同一个 `IncrementalMarkdownParser`。测试因此可以直接把「逐字符 / 定长 / 随机不均匀切分」的最终规范化树与 `parseMarkdown(原文)` 做深比较。
4. **尾部预览不污染提交树**：未终止行通过 `tail` 事件与节点的临时 `tail` 字段暴露；每条完整行处理结束时清理前属主的 tail，半成品行即使后来变成标题/列表/围栏，也不会把残留文本挂到旧块上。

## 性能与复杂度

- 每个完整物理行恰好处理一次；单次 `push(chunk)` 的工作量为 `O(|chunk| + 本次完整行数)`，与文档已有的长度无关；不扫描历史行、不重解析已提交块、不做整篇 diff。
- 块事件按顶层根节点合并；引擎自身不在热路径上拼接整段代码字符串（`codeLines` 增量追加，`code` 文本由渲染/快照侧按需 join）。
- 实测（Apple Silicon，Node 22，`npm run bench`，片段均为完整行）：

| 场景 | 结果 |
|---|---|
| 约 12 万字符文档上 500 次完整行小片段追加，单次 `push` 延迟 | 中位 ≈ 0.7 µs，p99 ≈ 3.3 µs，最大 ≈ 5.2 µs（亚毫秒） |
| 121,858 字符按 128 字符分块流式解析总耗时 | ≈ 4–5 ms，树与一次性解析一致 |
| 2 万字符逐字符投递总耗时 | ≈ 5 ms，树一致 |
| 200 次 ×100 字符追加（2 万→4 万） | 增量 ≈ 0.3–0.5 ms；每次整篇重解析 ≈ 66–74 ms（约 136–241×） |

性能测试 `test/performance.test.ts` 在约 10 万字符规模断言单次更新中位 < 1 ms、p99 < 5 ms，并对比 2 万与 10 万规模的 p90，防止二次方退化。

## 健壮性策略

- 未闭合围栏：EOF 时保留为 `CodeBlock`，`unclosed: true`，所有已收到的行都是代码内容。
- 畸形表格：分隔行决定列对齐；表头/数据行列数不一致时保留 ragged 数组，渲染层按列对齐补空；分隔行前没有表头则不构成表格。
- 极深嵌套：引用链与列表链均为迭代式栈处理（测试覆盖 500 层引用、120 层列表），不依赖递归下降。
- 流中途截断：测试对一份敌对文档的**每一个前缀**都用极小随机分片流式解析，并与 `parseMarkdown(前缀)` 规范化对比；另有 700+ 轮随机字符/随机文档 fuzz，全部不抛异常且切分等价。
- 所有输入入口对 `null/undefined` 与非字符串做了归一化；状态机每个循环都有明确前进量，不存在死循环路径。

## 测试与验证

```bash
npm install
npm run typecheck   # tsc --noEmit，src 与 test 全部严格类型检查
npm test            # Vitest：59 个用例
npm run build       # tsc 产出 dist（CJS + .d.ts + sourcemap）
npm run bench       # 构建并运行性能基准（bench/bench.cjs）
npm run demo        # 构建并运行流式事件 + HTML 演示（examples/demo.cjs）
```

测试构成：

- `test/features.test.ts`：每种语法的精确树断言、行内数学边界、事件 API、HTML 转义。
- `test/chunk-equivalence.test.ts`：复杂夹具 `test/fixtures/complex.md`（多级列表、多语言代码、复杂/畸形表格、深引用、数学）在逐字符、10 种定长、300 个随机切分、按行切分、按围栏/表格边界切分下与整篇解析逐字节同构；夹具每个前缀的截断预言；120 篇随机生成文档 × 两种切分；CRLF/CR 与跨块 CR。
- `test/adversarial.test.ts`：未闭合/畸形/超深/随机垃圾/空前缀/reset 等 8 组对抗用例。
- `test/performance.test.ts`：10 万字符规模延迟与无二次方退化断言。
- `test/crosscheck.test.ts`：用 `markdown-it` 对同一复杂夹具交叉验证围栏数量与关键代码/数学内容，避免「自洽但整体跑偏」。

## 项目结构

```
src/
  types.ts      # AST 与事件类型
  lines.ts      # 跨块行切分、缩进展开、围栏/列表/引用/标题/表格识别
  inline.ts     # 行内解析（数学、代码跨度、强调、链接、转义）
  engine.ts     # 确定性逐行块状态机（容器栈 + 代码/表格状态）
  finalize.ts   # end() 时一次性挂载 inline AST
  parser.ts     # IncrementalMarkdownParser / parseMarkdown 门面
  render.ts     # 无依赖 HTML 渲染器
  index.ts      # 公共导出
test/           # Vitest 套件 + 复杂夹具
bench/bench.cjs # 性能基准
examples/demo.cjs
```

## 方言边界（刻意的取舍）

- 块级范围聚焦题目要求的六类结构；未实现 CommonMark 的缩进代码块、HTML 块、引用式链接、脚注、任务列表等（4 空格缩进的普通行会作为段落文本保留）。
- 列表/引用的缩进对齐采用「绝对列 + 容器内容列」的实用规则，覆盖技术文档中标准的缩进写法；极端混杂的惰性续行按确定性规则收敛，且任何切分方式结果一致。
- 数学公式只做定界与原文提取，不内置 LaTeX 渲染；通过 `renderHtml` 的 `renderMath` 钩子接入 KaTeX/MathJax。

## License

MIT
