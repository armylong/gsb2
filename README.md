# 釉料试烧记录流式解析器

离线仪器补传的试烧日志用一个 TypeScript 库增量解析。日志按炉组织:每炉有炉号、一条带生效试样号范围的配方、若干试样(试样号保留前导零、温度、可带引号的附注),以及炉尾。附注可以跨行,引号和换行有一套自己的约定(见 [FORMAT.md](FORMAT.md))。

设计上只认两条硬约束:

* **任意切分结果一致。** 一次喂入、随机分块、逐字节喂入,得到的事件顺序、温度值、原文和字节位置完全相同,LF / CRLF 混用也一样。
* **内存不随输入增长。** 128 MiB 日志里混入约 10 万条短记录和一条 20 MiB 附注,读取期间额外驻留内存约 5–6 MiB,内容在读取过程中就往外输出。

## 快速开始

```ts
import { KilnTrialParser } from 'kiln-trial-log-stream';

const parser = new KilnTrialParser({
  onEvent(event) {
    switch (event.type) {
      case 'kiln-start':   // event.kilnNo
      case 'recipe':       // event.effective, event.body
      case 'sample':       // event.sampleNo, event.tempC, event.note
      case 'kiln-end':     // event.status, event.confirmedTemperatures
      case 'note-open':
      case 'note-chunk':
      case 'note-close':   // 过长的附注分段到达
      case 'diagnostic':   // event.diagnostic.range, confirmedThrough
    }
  },
});

for await (const chunk of upload) parser.write(chunk);
parser.end();

parser.preview(); // 各炉已确认的温度点,以及正在读的那条记录
```

小输入或测试里可以直接收集:

```ts
import { collect, collectAsync } from 'kiln-trial-log-stream';

const doc = collect(bytes);          // { kilns, diagnostics, preview }
const doc2 = await collectAsync(upload);
```

## 构建与测试

```sh
npm install
npm run build
npm test                 # 46 项:单元、任意切分等价、损坏恢复、附注流式、内存
npm run bench            # 128 MiB 语料 + 20 MiB 附注,24 MiB 预算
npm run bench:file       # 复用 /tmp/kiln-trial-corpus.log
```

`npm run bench` 会先写一份语料到 `/tmp/kiln-trial-corpus.log`,再按 1 MiB 读入解析。驻留内存按强制 GC 后的存活堆加外部内存计算;RSS 只作参考,因为它包含 V8 预留区和尚未回收的垃圾。

## 记录里有什么

`kiln-start`、`recipe`、`sample`、`kiln-end` 都带:

* `kilnNo` —— 炉号原文;
* `range` —— 半开区间 `{ start, end }`,每个位置含 0 基字节偏移、1 基行号和 1 基字节列号;
* `raw` —— 不含行尾的原文(附注被分段时是 `null`,原文由各段的 `raw` 拼出);
* `rawBytes` —— 原文的字节数。

`sample` 另外带:

* `sampleNo` —— 试样号原文,前导零保留;
* `sampleValue` —— 数值;
* `tempC`、`tempRaw` —— 解析后的温度和原文写法;
* `note` —— 短附注是 `{ streamed: false, raw, value, rawBytes }`,长附注是 `{ streamed: true, id, rawBytes }`,内容通过 note 分段事件到达;
* `duplicate` —— `'none' | 'same-kiln' | 'other-kiln'`,`duplicateOfKilnIndex` 指向上次出现的炉,所以同炉重复和相邻炉各有一个能区分开;
* `recipes` —— 本炉中生效范围覆盖该试样号的配方下标。按数值比较,`0007` 落在 `0001..0050` 之内。

`kiln-end` 带本炉全部已确认温度和 `ok` / `damaged` / `missing` 状态。

## 实时预览

`preview()` 只描述已经落定的内容:

* 每炉已确认的温度点、试样与配方数量、状态;
* 正在读的那条记录(`inProgress`),它刻意不计入任何炉的温度。

试样在整行读完后才出现;后续字节只能改变尚未完成的那条记录,不会影响已确认的记录。各炉预览默认保留,炉数很多且不需要预览时传 `retainPreview: false`。

## 损坏与恢复

记录只有整行读完、每个字段都合法才算确认。遇到无法判定的地方——坏数字、未闭合附注、炉尾写了别的炉号、还没写炉尾就开了下一炉——解析器给出诊断,其中:

* `range` 是最早无法确定的范围;
* `confirmedThrough` 是最后一条已交付记录之后的位置。

该点之前的内容全部保留。下一个 `kiln` 行开始一炉全新、独立的记录,所以损坏的一炉不会吞掉后面的记录。附注里的 `end K-0912` 之类文字一律当数据,这正是补传日志时后面两段被记到上一炉的根因。

唯一例外:附注漏了收尾引号,且之后某行整行恰好是 `kiln <编号>` 头,解析器报 `unterminated_note` 并从该行重新开始一炉。`end` 永远不作为恢复点,因为它在附注里是合法内容。

## 内存模型

分段字节队列按引用保存输入块,从不复制;消费完的段立即释放。读一条记录时保留它的源字节以便产出 `raw`;附注一旦开始分段(或某个 token 超过记录上限),保留立即释放,所以 20 MiB 附注不产生持续增长的内存。附注按 `notePieceBytes` 解码字节切成确定的片段,边界只取决于附注内容,与输入怎么切无关。

重复试样号索引每个不同试样号一项,而不是每条记录一项,所以 10 万条短记录配 50 个循环编号时索引很小。

## 命令行

```sh
npm run build
node dist/src/cli.js FILE                 # 每炉一行摘要
node dist/src/cli.js FILE --events        # 每行一个 JSON 事件
node dist/src/cli.js FILE --json          # 汇总文档
node dist/src/cli.js FILE --chunk 4096    # 按固定大小切片读取
node dist/src/cli.js FILE --inline 0 --piece 4096
```

## 目录

| 文件 | 内容 |
| --- | --- |
| `src/parser.ts` | 可恢复的字节级状态机 |
| `src/note.ts` | 附注累加与确定性分段 |
| `src/queue.ts` | 带保留标记的分段字节队列 |
| `src/format.ts` | 词法、数值与配方范围 |
| `src/utf8.ts` | 增量 UTF-8 解码 |
| `src/bytes.ts` | 字节级位置推进 |
| `src/collect.ts` | 整段输入的收集辅助 |
| `src/chunking.ts` | 测试与基准用的切分工具 |
| `bench/corpus.ts` | 语料生成 |
| `bench/memory.ts` | 流式内存验收 |
