# stream-llm-xml-parser

用 TypeScript（仅依赖 Node 标准运行环境，**零第三方解析包**）实现的大模型流式输出解析模块。
在数据块任意粒度切分（标签名、多字节中文/emoji、转义序列都可能被切在两块之间）的前提下，
实时分离三类内容：

- **正文**（answer / content）——增量 `text:delta`
- **思考片段**（reasoning / thinking）——增量 `reasoning:delta`，并带 `think:start/end`
- **XML 风格工具调用**——开标签属性（含未知属性）+ 内部 JSON 参数，
  输出 `tool:start`、字符串参数 `tool:args-delta`、参数完成 `tool:args-update`、`tool:end`

解析核心是**有界状态机**：不累积正文、不缓存整段流，工作内存只与“当前候选标签 / 当前 JSON 值”
成正比；36 MiB 混合流实测约 0.5–0.7 秒跑完，吞吐 ~50–63 MiB/s，内部候选缓冲最大仅几十字符，
RSS/堆在 GC 下平稳。

## 运行环境

- Node.js `>= 22.6`（开发机验证版本 v22.23.5，原生支持 TypeScript 类型擦除，可直接 `node xxx.ts`）
- 不需要安装任何运行时依赖；`npm install` 仅为可选的 TypeScript 类型检查安装 `typescript` / `@types/node`（devDependencies）

```bash
npm test                 # node --test，运行全部 51 个测试（分片等价性、语法模糊、容错、压力、API）
node scripts/demo.ts     # 1~3 字符极端分片的实时演示
node scripts/bench.ts    # 30MB+ 性能/内存基准（可加 --expose-gc；BENCH_UNITS 可调规模）
npm run typecheck        # tsc --noEmit
RUN_STRESS=1 npm test    # 额外运行 30MB 压力用例（默认跳过）
```

测试覆盖：固定复杂夹具的上百种分片策略深度等价、80 条语法生成的随机多层流 × 4 种极端分片
（开发期另用 1000 条 × 5 策略的临时模糊电池验证过）、JSON 增量解析、300 轮随机畸形输入不抛异常、
Buffer/ArrayBuffer/异步流 API、30MB 流的耗时与有界缓冲。

## 输出协议（默认约定，标签名可配置）

```
正文任意字符，包括普通 <、a < b、3 > 2、<div> 等未识别伪标签，以及 ``` 代码块
<think>思考片段，可含中文、emoji、转义、代码块与伪标签</think>
正文……
<tool_call name="工具名" id="call-1" 任意未知属性="值" bare-attr>
{"city":"北京","args":{"...":"..."}}
</tool_call>
正文……
```

- 思考标签默认：`think`、`thinking`（大小写不敏感）。
- 工具标签默认：`tool_call`（大小写不敏感）。
- 工具名解析顺序：属性 `name` → `function` → `tool` → `tool_name` → 标签名本身；
  语义属性查找对键名大小写做兜底（原始属性仍按原键名完整保留）。
- 调用 id 解析顺序：`id` → `call_id` → `callId`（大小写不敏感兜底）→ 自动 `call-${index}`（从 0 开始）。
- 开标签支持单/双引号属性、裸属性、XML 五种实体与数字实体、自闭合 `<tool_call .../>`（按空参数 `{}` 降级）。
- Markdown 围栏（```` ``` ```` 或 `~~~`，允许 ≤3 空格缩进、带 info string）内的一切标签形态
  （包括与真实协议同名的示例）都按正文透传，不触发工具识别；围栏游程被切块时同样安全。

> 语义边界：若正文里**裸露**了一个与配置标签完全同名、且后续存在配对闭合的标签序列
> （而非放在代码块/伪标签名中），任何基于标签语法的协议都会把它视为真实结构——这是协议本身的
> 确定性语义，不是误判。要展示“标签字面量”请放进代码块，或使用不同的标签名。

## 快速开始

### 1. 事件驱动（推荐用于线上流式管道，内存有界）

```ts
import { StreamParser } from './src/index.ts';

const parser = new StreamParser({
  // thinkTags: ['think', 'reasoning'],
  // toolTags: ['tool_call', 'function_call'],
  // caseSensitive: false,
  // maxTagHead: 65536,
});

parser.onText((text) => process.stdout.write(text));
parser.onReasoning((text) => console.error('[思考]', text));
parser.onToolStart((call) => console.log('工具开始', call.index, call.name, call.callId, call.attributes));
parser.onToolArgsDelta((callId, path, delta) => {
  // 正在增长的字符串参数片段（已解码转义），可直接转发给前端做打字机
});
parser.onToolUpdate((callId, path, value) => {
  // 某个标量/容器参数完整可读
});
parser.onToolEnd((call) => {
  // call.status: 'complete' | 'json-error' | 'unclosed'
  // call.params 为最终（损坏时为最佳努力的部分）参数对象
});
parser.onIssue((issue) => console.warn(issue.code, issue.message));

for await (const chunk of upstream) {
  parser.push(chunk); // chunk: string | Buffer | Uint8Array | ArrayBuffer | ArrayBufferView
}
const summary = parser.end(); // { totalChars, toolCallCount, issueCount }
```

也可以用 `parser.onEvent((ev: ParserEvent) => ...)` 订阅判别联合的全部事件，
或直接使用 Node `EventEmitter` 风格的 `parser.on('event', ev => ...)`。

### 2. 一次性 / 归并结果（测试、离线处理）

```ts
import { parseFull, parseAsync, ResultAccumulator } from './src/index.ts';

const result = parseFull(fullText);
// result: {
//   content: string,          // 全部正文 delta 拼接，逐字守恒
//   reasoning: string,        // 全部思考 delta 拼接
//   toolCalls: ToolCallResult[],
//   issues: ParseIssue[],
//   totalChars: number,
// }

const result2 = await parseAsync(readableAsyncIterable); // Node Readable / async generator
const acc = new ResultAccumulator(options);
acc.push(chunk1).push(chunk2);
const result3 = acc.end();
```

`ResultAccumulator` 是**可选的归并层**：它订阅事件并拼接文本/收集工具结果，
因此会持有完整输出；解析核心 `StreamParser` 本身不做这种累积。

## 为什么分片切在哪里都等价

线上事故的根因是“在块边界做正则/字符串匹配”。本模块把词法识别做成
**候选保留 + 下块重探** 的状态机：

1. **标签候选**：在正文/思考通道扫描到 `<` 后，只有当标签头完整（看到尊重引号的 `>`、
   名字合法、属性引号闭合）才分类；否则把从 `<` 开始的后缀保留在 `buf` 中，
   下一块到达后与新数据拼接重新探测。`<tool`、`</tool_call`、`name="x` 被切断都不会漏。
2. **假标签快速排除**：`<` 后不是名字首字符（`< 3`、`<<`、`< `）立即按单字符文本消费；
   标签头内部引号外再出现 `<`（如中文正文 `a<b。</think>`）会放弃当前候选、只消费第一个 `<`，
   保证后面的真闭标签不被吞掉。
3. **多字节字符**：字节输入统一走有状态 `TextDecoder('utf-8', { stream: true })`，
   跨块的 UTF-8 尾字节由解码器保留；字符串输入额外处理被切开的 UTF-16 代理对（emoji）。
4. **JSON 转义**：内置增量 JSON 状态机显式处理 `\n \t \" \\ \/ \uXXXX`，
   `中` 被切成 `\u4e` + `2d` 也能正确还原。
5. **Markdown 围栏**：围栏游程（三个及以上反引号/波浪号）本身可能被切块，同样用候选等待机制处理；
   解析器还跨缓冲压缩边界维护“行首缩进上下文”，等游程长度定型（防止 3 个与 3 个反引号跨块
   拼成 6 个时只按 3 记录），并等闭合围栏整行到齐（防止 ` ```ts ` 被逐字符切块时在 info 串
   到达前把开围栏误判成闭合）。
6. **偏移量**：`base + localIndex` 维护 `buf[0]` 的全局字符偏移，issue/结果中的位置与分片方式无关。

测试 `test/equivalence.test.ts` 用同一份包含多层内容与特殊字符的夹具，
对比整串、定长字符块（1/2/3/4/7/13/64）、定长 UTF-8 字节块（含逐字节）、
40 组随机字符/字节粒度、以及“在每个字符位置切成两块”等 **上百种分片策略**，
要求归并后的 `content` / `reasoning` / 全部 `ToolCallResult`（含偏移）/ issue 序列**深度相等**；
并校验所有 delta 拼接逐字等于归并文本、字符串 delta 按路径拼接等于最终参数值。

## 容错行为（不抛未捕获异常）

所有畸形输入都转化为 `issue` 事件 / `ToolCallResult.status` 与降级结果，解析继续处理后续片段：

| 畸形情况 | 行为 | issue code |
| --- | --- | --- |
| 流结束时思考标签未闭合 | 残留文本归入 reasoning，发 `think:end{status:'unclosed'}` | `unclosed-think` |
| 工具调用未闭合（含 JSON 读到一半） | `end` 时收尾 JSON，输出已解析参数，`status:'unclosed'` | `unclosed-tool-call` / `json-incomplete` |
| JSON 语法损坏（非法 token、缺值、坏转义等） | 记录错误；裸词按原始字符串、裸键按引号键降级；在 `,`/`}`/`]` 处重新同步，继续提取后续键值；工具 `status:'json-error'` | `json-syntax` / `json-incomplete` |
| 空 JSON 体 / 自闭合工具 | 参数按 `{}` 降级 | `empty-json`（warning） |
| 闭合标签与当前栈顶不匹配 | 报错，标签原文按当前通道文本保留，继续扫描 | `mismatched-close` |
| 根上出现孤立闭合标签 | 告警，原文保留为正文 | `stray-closing-tag` |
| 嵌套错乱（如 think 套 think、工具内嵌套标签） | 按块栈/通道状态确定性归并；工具 JSON 内的标签形态视为 JSON 数据 | 视情况 |
| 未知属性 / 大小写差异属性 | 原样保留在 `attributes`，语义键做大小写兜底 | — |
| 超长标签头（默认 >64KiB） | 候选整体按文本降级，缓冲不膨胀 | — |
| 流尾残留半截标签前缀 | 原文输出并告警；孤立 `<` 视为普通小于号不告警 | `unclosed-tag` |

`StreamParser.push/end` 内部还有防御性 try/catch 兜底；`JsonStreamParser.feed/end` 自身保证不抛出。
`test/resilience.test.ts` 含 300 轮随机字符流 × 多种分片的“永不抛异常 + start/end 配对”模糊测试。

## 复杂度与内存

- 时间：每个字符至多经过常数次扫描/状态转移；`indexOf` 快速定位特殊字符，整体 **O(n)**，无回溯爆炸。
- 内存（解析核心）：`O(候选标签头上限 + 当前 JSON token/字符串值 + 块栈深度)`，
  与已处理流长度无关；正文/思考 delta 直接透传不拼接。
  唯一随单个工具参数增长的是该工具自身的 JSON 值树（产出结构化参数所必需），
  工具结束后帧即可回收；`ResultAccumulator` 持有最终全文属于显式归并层。
- 基准（`scripts/bench.ts`，Apple Silicon / Node 22）：34,497,794 字符（UTF-8 36.1 MiB）、
  60,000 个工具调用、4KB 分片：约 0.52–0.67s（49–63 MiB/s），`issue=0`，
  最大内部缓冲 54 字符，GC 后 heapUsed 稳定 ~73MB、RSS ~257MB（主要为夹具字符串本身）；
  400 万字符按 16 字符/块（25 万次 push）约 0.1s，无卡顿退化。

## 项目结构

```
src/
  types.ts         公共类型与事件联合
  json-stream.ts   增量、容错的流式 JSON 解析器（字符串 delta / 部分树 / 恢复）
  tag-scan.ts      标签与 Markdown 围栏的候选探测、标签头/属性解析、实体解码、
                   有状态 UTF-8 解码、分片工具
  parser.ts        StreamParser 状态机（块栈 + 代码块屏蔽 + 事件分发 + EOF 收尾）
  accumulator.ts   ResultAccumulator / parseFull / parseAsync
  index.ts         公共出口
test/
  fixture.ts             多层复杂夹具与期望值
  helpers.ts             测试辅助
  json-stream.test.ts    增量 JSON 解析器单测
  parser.test.ts         协议分离 / 误报防护 / 事件顺序 / 配置项
  equivalence.test.ts    固定夹具的分片无关性核心证明（上百种策略）
  grammar-fuzz.test.ts   80 条语法随机流 × 4 种分片的等价模糊测试
  resilience.test.ts     畸形容错、嵌套恢复与随机模糊
  stress.test.ts         百万级等价/有界缓冲 + RUN_STRESS 30MB 压力
  api.test.ts            Buffer/异步流/增量事件/实例隔离等 API
scripts/
  demo.ts
  bench.ts
```

## 设计说明

- 不使用正则在完整块上匹配标签，而是手写字符级状态机 + 候选后缀保留，从根本上消除切块依赖。
- 标签识别采用“**白名单标签名 + 完整标签头形态**”双重条件：未配置的标签（`<div>`、
  `<toolcall>`、`<tool>` 等）一律是正文；代码围栏内关闭一切结构识别。
- 事件粒度对分片边界不做承诺（delta 边界天然随块变化），但**归并结果**对分片严格等价——
  这正是需求第 2 条的验收口径，也是本模块测试的核心断言。
