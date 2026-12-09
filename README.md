# sjson — 面向大模型长结构化输出的流式 JSON 增量解析与路径订阅

纯 Go、零依赖的字节级流式 JSON 解析器。针对 LLM 逐 token 产出结构化 JSON
的场景设计：在完整 JSON 结束前即可按路径实时拿到字符串增量、完整基础字段
和逐条完成的数组元素；流在任意位置中断也能取得合法的部分结果视图。

## 核心能力

- **路径订阅**：编译期模式匹配，支持
  - `$.a.b` 点号键名、`$["a b"]` 括号键名（任意 Unicode）
  - `$[0]` 数组下标、`$[*]` 单层通配
  - `$..name` 递归下降、`$..[*]` 递归通配
- **四类实时事件**：
  - `EventStringDelta`：字符串值的已解码 UTF-8 增量片段（对象键不触发）
  - `EventStringEnd`：字符串闭合时的完整值
  - `EventScalar`：完整的数字 / `true` / `false` / `null`，带原始词法
  - `EventArrayElem`：数组元素逐条完成，带该元素的原始 JSON 文本
  - 另有容器生命周期事件 `ObjectStart/End`、`ArrayStart/End`
- **合法部分快照**：`Snapshot()` 任意时刻返回当前已解析部分的合法 JSON，
  未闭合字符串按已解码内容输出，悬空键 / 未完成数字不挂载，永远可被
  `encoding/json` 反序列化。
- **精确错误定位与污染中止**：非法语法 / 损坏字节返回 `*SyntaxError`，
  携带整个输入流中的绝对字节偏移；出错后解析器进入污染态，后续写入
  持续返回同一错误，已产生的事件与快照不受影响。

## 正确性保证

解析器是一张纯字节状态机，所有中间状态（含不完整 UTF-8 序列、`\u`
代理对、数字 FSM、容器栈）都完整保存在 `Stream` 中。因此：

> 同一份输入无论按什么字节边界切分送达（包括每个字节一块），
> 产出的事件序列与最终结果逐字节一致。

测试通过对同一文档用 1..N 字节切分与随机切分交叉比对来强制保证这一点。

- 多字节 UTF-8 字符可在任意续字节处截断，跨 chunk 拼接后正确还原
- 代理对 `😀` 可在转义序列中间被切分，正确组合；孤立 /
  未配对代理以 U+FFFD 兜底，输出始终是合法 UTF-8
- 数字用严格 FSM 覆盖科学计数法（`1.5e-3`、`2.5E+4` 等），拒绝
  前导零、`1.`、`.5`、`1e` 等非法形态
- 深层嵌套容器（测试覆盖 500 层对象×数组）逐块解析，每层快照均合法

## 内存与并发

- 解析器自身内存为 **O(嵌套深度 + 当前 token 长度)**，与总输入大小无关
- 快照树受三重上限约束，保证面对几十 MB 输入时保留内存有界：
  - `SnapshotBudget`：近似保留字节总预算（默认 32 MiB）
  - `MaxStringSnapshot`：单个字符串保留长度（默认 1 MiB）
  - `MaxArrayElements`：单数组保留条数（默认 100000）
- 每个 `Stream` 独立、无共享可变状态，多实例可被不同 goroutine 并发使用；
  同一 `Stream` 的方法以互斥锁串行化（`go test -race` 验证无竞争）

参考性能（Apple M4，约 2 MiB 文档）：

| 场景 | 吞吐 |
| --- | --- |
| 纯解析 + 快照 | ~60 MB/s |
| 仅订阅数组元素完成事件 | ~23 MB/s |
| 订阅逐 rune 字符串增量（事件最密集） | ~10 MB/s |
| 1 字节切分 | ~49 MB/s |

## 快速开始

```go
s := sjson.New(nil)

s.Subscribe(sjson.MustCompilePattern(`$.user.name`),
    sjson.EventStringDelta|sjson.EventStringEnd,
    func(e sjson.Event) { /* 实时字段 */ })

s.Subscribe(sjson.MustCompilePattern(`$.events[*]`),
    sjson.EventArrayElem,
    func(e sjson.Event) { fmt.Println(e.Index, string(e.Raw)) })

// 分块喂入（块边界任意）
for chunk := range networkChunks {
    if _, err := s.Write(chunk); err != nil { break }
    partial := s.Snapshot().JSON // 任意时刻的合法部分视图
}
if err := s.Close(); err != nil {
    // 流中断：err 是 *SyntaxError，但 s.Snapshot() 仍给出合法部分结果
}
```

## 包结构

| 文件 | 职责 |
| --- | --- |
| `path.go` | 路径段表示、订阅模式编译与匹配（线性快速路径 + 递归回溯） |
| `parser.go` | 字节级状态机、事件派发、UTF-8 / 代理对 / 数字 FSM、数组元素捕获 |
| `snapshot.go` | 增量部分结果树、预算约束与迭代式 JSON 序列化 |
