# 舞台排练记录流式整理器（rehearsal-organizer）

把带终端控制符的排练记录流（普通备注、提示号 cue、取消、换场、SGR 颜色）
整理成结构化事件。纯 Node 实现，零依赖，可在任意字节边界切分输入。

## 记录线协议

UTF-8 字节流，每条记录以 `\n`（或 `\r\n`）结束：

| 前缀 | 语法 | 含义 |
| --- | --- | --- |
| `\x01` (SOH) | `CUE <id>` | **真正触发**的提示 |
| `\x02` (STX) | `CANCEL <id>` | 取消提示 |
| `\x03` (ETX) | `SCENE <名称>` | 换场（阶段切换） |
| 无控制前缀 | 任意文本 | 普通备注，原文保留 |

- 行内可夹 SGR 颜色转义（`ESC[...m`），颜色切换单独产出 `ansi` 事件，文本中剔除。
- 备注里出现的 `CUE x`、甚至嵌入的 `\x01` 都只是**引用文本**，永不触发 cue。
  判定要求整行满足「首可见字节为控制符 + 完整语法」，控制符出现在行中其他位置
  一律按备注处理。

## 用法

```bash
# 接终端输出（cat / tail -f / 串口转储均可）
cat rehearsal.log | node bin/rehearsal-organize.js

# JSONL，便于下游程序消费
tail -f /dev/tty* | node bin/rehearsal-organize.js --json

# 存在无效/不完整输入时以非零码退出
node bin/rehearsal-organize.js --strict < rehearsal.log
```

### 事件类型

`note`（备注）、`cue`（执行的提示）、`cancel`（取消）、`scene`（换场）、
`ansi`（颜色切换）、`invalid`（可定位的坏记录）、`incomplete`（末尾未结束）。
每个事件都带绝对字节偏移 `offset` 和长度 `length`，输出顺序与原文位置一致。

## 作为库使用

```js
import { RehearsalParser } from './lib/parser.js';

const parser = new RehearsalParser();          // 可选 { maxRecordBytes }
const events = parser.push(chunkBuffer);       // 任意大小的 Buffer，可多次调用
const tail = parser.flush();                   // 流结束，报告未终结的残余字节
console.log(parser.activeCue);                 // 当前生效中的 cue id
```

## 需求与设计对应

1. **分类与引用隔离**：控制记录需整行精确匹配；备注中的 cue 文本原样保留为
   `note`，与真正触发的 `cue` 事件分开。
2. **任意字节切分**：`push()` 只按 `\n` 分帧，未结束记录缓存在内部动态缓冲区；
   多字节 UTF-8 用流式 `TextDecoder` 拼接，SGR/CRLF 跨界都能还原。
3. **取消不可复活 / 换场需完整**：只有遇到换行、记录完整时才产出事件；
   半截的 `CANCEL` 或 `SCENE` 不会产生任何状态变化。
4. **坏输入可定位、不丢前文**：坏行产出带偏移的 `invalid` 并在下一个换行处重新同步；
   末尾残余由 `flush()` 产出 `incomplete`，此前已确认的事件全部保留。
5. **内存与速度**：任意时刻只缓冲一条记录，单记录上限默认 8 MiB（超限跳到下一
   换行），不累积历史。压测（40 MiB、大量短 cue 夹 1.5 MiB 超长多字节备注）：
   - 吞吐 84–93 MiB/s（5 MiB/s 门槛的约 16 倍，相当于输入原速的 80 倍以上）；
   - 额外堆内存 ≈ 0，远低于 16 MiB；
   - 逐字节喂入超长备注为线性时间，无 O(n²) 膨胀。

## 测试

```bash
npm test          # 13 个单元/模糊测试（含逐字节与随机切分等价性）
npm run stress    # 吞吐与内存压测（建议 node --expose-gc test/stress.js）
```
