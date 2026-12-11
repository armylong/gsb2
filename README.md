# 裁布清单流式接收解析器（cutlist-stream-parser）

一个 TypeScript 写的接收端解析器，用来吃裁布机每天回传的文字清单：裁片序号、正反面、裁线、单位、值班备注都能区分开；数据可以分任意多趟送到，解析结果和一次送完完全一致。

## 清单格式

```
CUTLIST v2
SURFACE FRONT PAGE 1 UNIT mm
PIECE A-100
CUT 1 120.5
CUT 2 80 UNIT cm
CUT 3 45.25
NOTE 42
（这里正好 42 个字节的备注原文，可以包含换行、CUT/ENDPIECE 等字样）
ENDPIECE
PIECE A-101 MIRROR
CUT 10 99.5
CUT 9 98.5
ENDPIECE
ENDSURFACE
SURFACE BACK PAGE 1 UNIT mm
PIECE B-200
CUT 1 12.75
ENDPIECE
ENDSURFACE
END
```

| 行 | 含义 |
| --- | --- |
| `CUTLIST [版本]` | 文档开始。省略也能解析，但会记一条 `document.missingStart`。 |
| `SURFACE FRONT\|BACK [PAGE n] [UNIT u]` | 一页表面开始。`FRONT`/`BACK` 各有独立计数，`PAGE` 缺省为 1，`UNIT` 是该页的默认单位。 |
| `PIECE <序号> [MIRROR] [UNIT u]` | 裁片开始。`MIRROR` 表示镜像裁片，段号允许递减。 |
| `CUT <段号> <数值> [UNIT u]` | 一条裁线；也接受 `SEG` 关键字和 `CUT 4 120.5 mm` 这种简写。 |
| `NOTE <字节数>` | 维护注释头。**后面正好跟着 `<字节数>` 个 UTF-8 字节原文**，正文不按行解析。0 长度注释立即结束。 |
| `ENDPIECE` / `ENDSURFACE` / `END` | 各级结束标记。 |

- 行尾 `\n` / `\r\n` 均可，允许行首空白，允许 UTF-8 BOM。
- 位置一律是 **UTF-8 字节偏移**（不是 JS 字符串下标），每个事件都带 `[start, end)` 半开区间。
- `NOTE` 的长度是字节数，所以备注里出现 `CUT`、`ENDPIECE`、分隔线甚至二进制式噪声都不会被当成结构行。

## 用法

```ts
import { CutListParser } from 'cutlist-stream-parser';

const parser = new CutListParser();
for await (const chunk of incoming) {
  const events = parser.push(chunk); // 已确认的事件
  for (const event of events) {
    if (event.type === 'cutLine') {
      console.log(event.cut.surface, event.cut.pieceSerial, event.cut.segmentId, event.cut.value, event.cut.unit);
    }
  }
}
const final = parser.end();
console.log(final.firstInconsistency, final.confirmedThrough);
```

处理 120 MB 级别的清单时建议关掉事件堆积：

```ts
const parser = new CutListParser({ collectEvents: false, onEvent: handle });
```

或者直接用流式辅助：

```ts
import { parseFile, CutLineLedger } from 'cutlist-stream-parser';

const ledger = new CutLineLedger();
await parseFile('cutlist.txt', { collectEvents: false }, (event) => ledger.handle(event));
ledger.piece('BACK', 1, 'B-200');
```

## 事件

| 事件 | 什么时候发 | 关键字段 |
| --- | --- | --- |
| `documentStart` | 读到一个完整 `CUTLIST` 行 | `version` |
| `surfaceStart` / `surfaceEnd` | 表面开始 / 关闭 | `side`、`page`、`unit`；`reason` 说明是显式关闭还是恢复性关闭 |
| `pieceStart` / `pieceEnd` | 裁片开始 / 关闭 | `serial`、`mirrored`、`unit` |
| `cutLine` | 一条裁线完整到达 | `segmentId`、`value`/`valueText`、`unit`/`unitSource`、`index`（片内第几条）、`noteIds` |
| `noteStart` / `noteChunk` / `noteEnd` | 注释头 / 正文分块 / 注释结束 | `noteId`、`byteLength`、`attachedTo`；小注释在 `noteEnd.text` 里给全文，大注释只给块 |
| `diagnostic` | 发现不一致 | `code`、`range`、`confirmedThrough`、`recovered` |
| `documentEnd` | 显式 `END` 或输入结束 | 总数统计 |

`noteChunk` 的块边界按 **注释体内的固定偏移** 切分（默认 64 KiB），与输入分块方式无关；大注释永远不会被拼成一整块字符串。

## 三条硬保证

1. **任意切分等价**：结构行只在收到换行后才解析；注释按声明字节数精确取帧。对同一份完整输入，逐字节切、随机切、一次送完的事件序列逐字段相同（测试里对每个字节边界做了穷举）。
2. **边传边看**：每确认一条裁线就立即发 `cutLine`，`snapshot()` 随时给出 `lastCutLine`、当前裁片/表面与 `confirmedThrough`。半条 `CUT` 或半个 `NOTE` 头不会污染上一条已确认裁线的单位和数值。
3. **出错可定位、可继续**：坏数字、坏段号、缺 `ENDSURFACE`/`ENDPIECE`、注释中途截断都会给出
   - `range`：能确定的最小不一致字节范围；
   - `confirmedThrough`：这条诊断之前最后一条可信记录的结束位置；
   - `firstInconsistency`：整份输入里最早的一处不一致；
   - 出错的单行被跳过，后面的独立裁片照常统计。

## 正反面与段号

裁线按 `(surface, page, pieceSerial)` 归属，`index` 是片内到达次序，`segmentId` 保留清单里原样的段号。因此：

- 背面从 1 重新编号、和正面同号时不会互相覆盖；
- 镜像裁片段号递减（10、9、8）不报警；
- 如果背面某片确实沿用了正面的段号，解析结果里仍会按表面/页面/裁片分开计数，不会把两页混成一片。

## 错误码

| code | 含义 |
| --- | --- |
| `cut.badNumber` / `cut.badSegment` | 数值或段号不是合法数字；该行跳过 |
| `cut.sequence` | 片内段号不连续（警告；镜像片接受递减） |
| `cut.duplicateSegment` | 同一片内段号重复 |
| `cut.unitMissing` | 裁线、裁片、表面都没给单位 |
| `surface.missingEnd` | 缺 `ENDSURFACE`（后一页开始或文档结束时发现） |
| `piece.missingEnd` | 缺 `ENDPIECE` |
| `note.truncated` | 注释正文没传够，`context.expectedBodyEnd` 给出应有结束位置 |
| `note.badHeader` | 注释头长度不是非负整数 |
| `line.unknown` / `line.tooLong` | 无法识别的结构行 / 结构行超长被丢弃 |
| `document.*` | 缺 `CUTLIST`、缺 `END`、`END` 之后还有内容 |

## 内存

解析器自身只保留：一个结构行缓冲（默认上限 64 KiB）、一个注释块缓冲（默认 64 KiB）、每页汇总和最近一条裁线。注释正文不落盘、不拼串。

实测（`npm run bench`，本机 Node 22）：

```
file size            : 114.0 MB
first cut line       : byte 55 (chunk 1)
cut lines            : 3690000
notes                : 1 (24.0 MB of note bodies)
confirmed through    : byte 119580976 of 119580976
elapsed              : ~2.9 s (≈39 MB/s)
retained peak memory : < 1 MB after GC
```

首条裁线在第 1 个 64 KiB 块就可见；24 MB 注释按 64 KiB 块流过，不产生整体副本。`test/memory.test.ts` 会在测试里现场生成 120 MB 清单并断言「保留内存增量 < 24 MB」。

## 命令行

```bash
# 输出每条裁线的 JSON 行，诊断打到 stderr，有问题时退出码为 1
node dist/scripts/parse.js cutlist.txt

# 只看每页汇总与计数器
node dist/scripts/parse.js cutlist.txt --summary

# 从标准输入读
cat cutlist.txt | node dist/scripts/parse.js -
```

## 开发

```bash
npm install
npm test          # 构建 + 全部测试（含 120MB 内存测试）
npm run bench     # 现场生成 120MB 清单并输出内存/吞吐
npm run typecheck
```
