# 本地培训讲义引用目录（handout-ref-index）

一个**流式、字节切分无关、绑定冻结**的引用解析引擎，用 TypeScript 写，零运行时依赖。

面向的场景：

- 资料先到一批章节名和条目，**正式页号稍后才给**；
- 有的参考引用**跨两份讲义**；
- 索引文件被**分成两段甚至多段**传入，段与段之间可能切断在多字节字符或半条记录中间；
- 有人反馈「之前能点开的小节，在新索引补齐后反而跳进了同名的另一份讲义」——本引擎用**一次绑定、永不改写**从根上杜绝。

## 设计原则如何对应五条需求

| # | 需求 | 实现手段 |
|---|------|----------|
| 1 | 增量接收多份文档的章节、别名、引用、生效范围，给出原始位置与唯一目标 | 行式记录 DSL + 流式引擎；每条记录携带 `stream/line/byteOffset/byteLength`；引用绑定到唯一 `targetKey = doc#kind:name` |
| 2 | 目标未到有待确认结果；同名目标在别处出现不得改写已确认引用；重定向保留原去向 | 引用**首次可解析即冻结 targetKey**；同名条目靠 `docId` 命名空间隔离；`REDIRECT` 只追加边，`targetKey` 永不变，原去向可由 `originalTargetKey` / 重定向图重算 |
| 3 | 任意字节切分后引用图、未决条目、字符位置全等价；循环与缺失可区分 | 全部位置按 **UTF-8 字节**累计，行号由「区域首行号 + 区域内换行数」推导，与压缩/切分次数无关；`walkChain` 三态：`terminal` / `cycle`（带环路径）/ `broken`（带缺失点） |
| 4 | 尾部半条引用或多字节字符切断时只退回未完成部分，其后独立讲义仍有输出 | 只在 `\n`（0x0A，不可能出现在 UTF-8 多字节序列内部）处切行；残段原样留存，`incomplete` 事件只含未完成字节；`discardTail()` 丢弃损坏残段后继续处理 |
| 5 | 输入 >256MB、大量已决引用加几条晚到公共别名时，早期结果持续输出，额外内存 <32MB | 已确认引用下发事件后引擎**不保留正文**（由 sink 持久化，属于结果而非工作内存）；引擎只留结果图 + 未决桶 + 单行缓冲；`memoryStats()` 区分两类内存，`workingMemoryLimit` 软上限（默认 32MiB） |

## 记录 DSL

```
DOC <docId>
CHAPTER <名称> [SCOPE <范围>...]
ENTRY   <名称> [SCOPE <范围>...]
PAGE    <目标> = <非负整数页号>        # 页号可早于或晚于章节
ALIAS   <别名> -> <目标>               # 讲义内本地别名（须在 DOC 内）
PUBLIC ALIAS <别名> -> <限定名目标>     # 跨讲义公共别名，可晚到
REF     [标签] -> <目标>               # 引用；省略标签时标签即目标写法
REDIRECT <源目标> -> <目标>            # 显式重定向，只追加边、不改写绑定
END [docId]
```

- **限定名**：`<docId>#entry:<名称>` 或 `<docId>#chapter:<名称>`，用于跨讲义精确指向。
- **裸名解析优先级**（确定性）：本讲义同名目标 → 本讲义本地别名 → 公共别名。
  entry 与 chapter 同名同时命中报 `ambiguous`，不猜测。
- 名称可用双引号包裹以包含空格，支持 `\n \t \" \\ \xHH` 转义。
- `#` 在空白区起始为注释；token 内部的 `#`/`:` 是普通字符（限定名需要）。

## 用法

```ts
import { ReferenceIndex, CollectingSink } from './src/index.ts';

const sink = new CollectingSink();
const engine = new ReferenceIndex((event) => sink.handle(event));
sink.attach(engine);

// 任意字节块、任意 streamId；同一份索引可拆成多段
for (const chunk of streamChunks) engine.push(chunk, chunk.streamId);
engine.endStream('part-1');          // 尾部残段 => incomplete 事件，但保留待拼接
engine.push(nextChunk, 'part-2');    // 残段自动拼到这一段头部

const snapshot = engine.end();       // 终态化仍未决的引用（missing）
```

事件类型：`doc-opened` / `target-defined` / `page-updated` / `alias-added` /
`redirect-added` / `ref-emitted` / `ref-updated` / `incomplete` / `parse-error`。

引用生命周期：`ref-emitted`（pending）→ 目标到达 → `ref-updated`（resolved / cycle / missing）。
已确认引用的 `targetKey` 之后**不会再变**；晚到的同名目标或别名只影响仍 pending 的引用。

## 运行

```bash
npm test          # node:test，19 个用例（含任意切分等价性、多字节切断、内存约束）
npm run typecheck
npm run build     # tsc 编译到 dist/，.ts 说明符自动改写为 .js
npm run demo      # 端到端示例
```

## 目录

```
src/
  types.ts       类型与事件定义
  utf8.ts        双区缓冲的增量 UTF-8 行拆分器（残段拼接、字节位置）
  tokenizer.ts   字节级行分词（注释、引号、转义、限定名）
  engine.ts      引用目录引擎（绑定冻结、未决桶、重定向链、内存核算）
  index.ts       包入口 + CollectingSink
test/engine.test.ts
examples/demo.ts
```

## 关键边界语义

- **重复定义**（同名目标/别名/重定向）：以首次为准，后续报 `parse-error`，不覆盖。
- **悬空重定向**：边的 `toExists=false`，链末端目标缺失时引用判 `missing`，原因
  `redirect-target-missing:<hop>`，与 `cycle` 严格区分。
- **致命错误穿透**：记录级语法错误降级为 `parse-error` 不中断流；工作内存超限等
  致命错误会抛出，不被吞掉。
- **生效范围**：`targetInScope(key, scope)`；无 SCOPE 的目标对任意范围可见。
