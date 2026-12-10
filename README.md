# streamyaml

用 Go 标准库实现的**增量、流式 YAML 配置解析模块**，面向大模型流式生成
缩进敏感配置的场景：字节片段（网络分片、token 流）边到达边解析，
立即产出带**完整路径**的映射 / 序列 / 块标量 / 转义字符串 / 多文档事件。

- 仅依赖 Go 标准库，`go.mod` 无任何第三方 require
- 任意字节切分（缩进空格、块标量边界、引号转义、行内集合内部）下，
  事件序列与整包输入严格等价（见 `parser_test.go` 的逐字节 / 随机切分 /
  逐切点 / Fuzz 等价测试）
- 精确到 1-based 行 / 字节列的错误位置；支持 `ErrorAbort` 与
  `ErrorSkip`（跳过受损段落继续）两种策略；不 panic、不挂起
- 常规文档内存只保留「最长行 + 嵌套栈」量级；大块标量以
  `BlockChunk` 流式下发，不整体缓冲
- `Parser` 方法全部加锁，可并发调用；独立解析器可并行使用，
  `go test -race` 全部通过

## 安装

```bash
go build ./...
go test ./...
go test -race ./...
```

作为模块使用时，在你的 `go.mod` 中以本地路径或仓库地址引入
（本仓库 module 名为 `streamyaml`）：

```go
import "streamyaml"
```

命令行（读取文件或标准输入，输出 JSON Lines）：

```bash
go run ./cmd/yamlstream /path/to/config.yaml
cat config.yaml | go run ./cmd/yamlstream -mode kv
go run ./cmd/yamlstream -skip-errors -max-depth 200 < broken.yaml
```

`-mode events`（默认）输出全部事件；`-mode kv` 只输出完整键值更新，
`path` 为字符串数组（序列下标形如 `"[0]"`）。

## 快速开始

```go
var updates []streamyaml.Update

store := streamyaml.NewKVStore(func(u streamyaml.Update) {
    // u.Path 是完整路径，例如 ["services","api","image"]
    // u.PathStrings 可直接 JSON 序列化
    fmt.Printf("%s = %q (line %d, style %s)\n",
        u.Path.String(), u.Value, u.Line, u.Style)
    updates = append(updates, u)
})

p := streamyaml.NewParser(store,
    streamyaml.WithSkipErrors(),   // 受损段落报 Error 事件后继续
    streamyaml.WithMaxDepth(256),  // 超深嵌套保护
)

for _, frag := range llmChunks {   // 任意大小的字节片段
    if _, err := p.Write(frag); err != nil {
        log.Fatal(err)             // ErrorAbort 模式下才会返回
    }
}
if err := p.Close(); err != nil {
    log.Fatal(err)
}
```

也可以直接用事件 Handler 拿到底层事件流：

```go
h := streamyaml.HandlerFunc(func(e streamyaml.Event) {
    switch e.Kind {
    case streamyaml.MapStart:
        fmt.Println("map at", e.Path)          // 完整路径
    case streamyaml.SeqStart:
        fmt.Println("seq at", e.Path)
    case streamyaml.Key:
        fmt.Println("key", e.Key, "parent", e.Path)
    case streamyaml.Value:
        fmt.Printf("%s = %q\n", e.Path.String(), e.Value)
    case streamyaml.BlockStart:
        fmt.Println("block", e.Style, e.Path)  // LiteralBlock / FoldedBlock
    case streamyaml.BlockChunk:
        io.WriteString(w, e.Value)            // 拼接 == 标量完整值
    case streamyaml.BlockEnd:
        // 块标量结束
    case streamyaml.DocStart, streamyaml.DocEnd:
        fmt.Println("document", e.Doc)
    case streamyaml.Error:
        fmt.Println(e.Err)                     // 含 Line/Column/Msg
    }
})

_ = streamyaml.ParseReader(conn, h)             // 64KiB 分块喂入
_ = streamyaml.ParseBytes(data, h, streamyaml.WithMaxDepth(1000))
```

`Parser` 实现了 `io.Writer`，因此可直接把任意 `io.Reader` 用
`ParseReader` 接入；需要自己控制分片时使用 `NewParser + Write + Close`。

> Handler 在 Parser 锁内被同步调用，请勿在 Handler 中回调同一个
> Parser 的方法（如 `Errors()`），以免自锁；错误可通过 `Event.Err`
> 或 `Parser.Errors()`（在 `Close` 后或其他 goroutine 中）读取。

## 事件模型

| Kind | Path 含义 | 关键字段 |
|---|---|---|
| `DocStart` / `DocEnd` | 文档（`---` / `...` 分隔） | `Doc` 零基文档序号 |
| `MapStart` / `MapEnd` | 映射节点本身的完整路径 | `Line`/`Column` |
| `SeqStart` / `SeqEnd` | 序列节点本身的完整路径 | 同上 |
| `Key` | 父映射路径 | `Key` 解码后的键、`Style` |
| `Value` | 值的完整路径（含键或 `[i]`） | `Value` 解码结果、`Style`、`Null` |
| `BlockStart` | 块标量路径 | `Style` = `LiteralBlock`(`\|`) / `FoldedBlock`(`>`) |
| `BlockChunk` | 块标量路径 | `Value` 文本片段，顺序拼接即完整标量 |
| `BlockEnd` | 块标量路径 | — |
| `Error` | — | `Err *ParseError{Line, Column, Offset, Msg}` |

路径段 `streamyaml.Seg` 区分映射键（`KeySeg("name")`）与序列下标
（`IndexSeg(0)`）。`Path.String()` 渲染为 `a.b[0].c`；
`Path.Encode()` 是无歧义的 map 键编码。每个 `Event.Path` 都是
Parser 内部路径的独立拷贝，可安全保留。

`KVStore` 是预置的 Handler：维护 `Encode -> 最新值` 映射，
对每个完整标量（含块标量拼合）回调 `OnUpdate`，并提供
`Get(keys...)` / `GetPath` / `Snapshot` / `Updates`。
若要处理超大块标量且不希望拼合，直接消费 `BlockChunk`。

## 支持的 YAML 子集

- 块映射 `key: value`、嵌套缩进映射、空值（`key:` → null，
  以及 `null`/`~`/空串的 `Null` 标记）
- 块序列 `- item`、裸 `-` 后接嵌套块、`- key: value` 行内映射
  （后续对齐行归入该映射）
- 行内集合：`[1, 2, {a: b}]`、`{a: 1, b: [2]}`，可跨物理行，
  支持尾逗号、流式注释、流内引号字符串与嵌套深度限制
- 标量：
  - 普通标量（含跨行折行、`a#b` 与 `a # b` 注释区分、URL 冒号）
  - 单引号（`''` 转义、跨行折行）
  - 双引号（`\n \t \r \" \\ \/ \0 \a \b \v \f \e`、
    `\xHH`、`\uHHHH`、`\UHHHHHHHH`、行尾反斜杠续行、裸换行折叠）
  - 块标量 `|`（保留换行）与 `>`（折行），chomping 指示符
    `-`（strip）/ `+`（keep）/ 默认 clip，缩进指示符 `1`–`9`，
    按行流式下发 chunk
- 注释：整行注释与行尾注释，`#` 仅在行首或 preceded by 空白时起始，
  引号内 `#` 为普通字符
- 多文档：首条隐式文档、显式 `---` 起始/分隔、`...` 结束；
  文档间路径与栈完全重置
- 换行：`\n`、`\r\n`（含 `\r` 与 `\n` 被分片切开）、孤立 `\r`

## 错误处理与恢复

```go
p := streamyaml.NewParser(h,
    streamyaml.WithErrorMode(streamyaml.ErrorSkip), // 或 ErrorAbort（默认）
    streamyaml.WithMaxDepth(1000),                 // 嵌套/流集合深度
    streamyaml.WithMaxLineBytes(64<<20),           // 单行缓冲上限，0 不限
)
```

- `ErrorAbort`（默认）：首个错误即从 `Write`/`Close` 返回
  `*streamyaml.ParseError`，Parser 进入 fatal 状态。
- `ErrorSkip`：错误作为 `Kind: Error` 事件下发（同时进入
  `Parser.Errors()`），丢弃受损行或半开构造（引号/流/块），
  从下一行继续；已发出的事件不回滚。
- 已覆盖的报错位置：缩进中的 Tab（含空格后混 Tab）、
  非法缩进 / 去缩进低于根、映射与序列标记错位、超深嵌套、
  损坏/截断转义、未闭合引号与流集合、非法块标量头、超长行等。
- 所有解析路径都有界循环；Fuzz（`FuzzChunkEquivalence`、
  `FuzzNoPanicRandomChunks`）累计数百万次随机输入无 panic、
  无切分等价偏差。

## 内存与性能

- 行式驱动：字节缓冲只保留当前未结束的物理行；长行消费后会压缩/释放
   backing array（见 `bounded_internal_test.go` 白盒断言）。
- 结构栈深度受 `MaxDepth` 限制；序列元素数量不增加栈深度。
- 块标量按物理行产出 chunk，不累积全文；普通/引号标量按值累积
  （配置场景下通常很短），流集合按其构造体累积后一次性解析。
- 基准（Apple M4，31 MB / 100 万行键值流，`BenchmarkLargeStream`）：
  解析吞吐约 **110 MB/s**；CLI 全事件 JSON 处理 35.7 MB 流时
  进程峰值 RSS 约 **11 MB**。

## 测试

```bash
go test ./...                 # 全部单测/示例/Fuzz 种子
go test -race ./...           # 数据竞争检测
go test -bench BenchmarkLargeStream -benchtime=3x .
go test -fuzz FuzzChunkEquivalence -fuzztime=30s .
```

关键测试：

- `parser_test.go`：33 个语料 × 逐字节 / 60 组固定随机切分 /
  每个字节切点两段切分，事件序列 `reflect.DeepEqual` 等价；
- `features_test.go`：完整路径 KV、注释、块标量 chomp/折叠精确拼接、
  转义、多文档、错误行列与 Abort/Skip、超深、畸形输入不 panic；
- `concurrency_test.go`：多解析器并行、共享 KVStore、共享 Parser
  并发 Write；
- `large_test.go` / `bounded_internal_test.go`：数百万行正确性、
  超长行、缓冲有界白盒断言、吞吐基准；
- `fuzz_test.go`：随机字节等价与不 panic Fuzz 目标。

## 目录

```
event.go            事件 / 路径 / 风格 / Handler 类型
errors.go           Config、Option、ErrorMode、ParseError
decode.go           行分类、注释剥离、引号与转义解码、换行折叠
flow.go             行内集合递归下降解析（跨物理行）
parser.go           Parser、字节馈送、行提取、缩进栈、文档生命周期
dispatch.go         结构行分派、映射条目 / 序列项 / 内联值解析
modes.go            普通折行 / 多行引号 / 块标量 / 流续行状态机
kv.go               KVStore 完整路径更新收集器
cmd/yamlstream/     JSON Lines / KV 命令行
*_test.go           等价性、特性、错误、并发、大规模、Fuzz 测试
```

## 范围说明

本模块聚焦任务要求的流式配置事件契约，实现的是常用 YAML 配置子集
（块结构 + 流集合 + 全部标量风格 + 多文档），不包含锚点/别名
（`&`/`*`）、合并键 `<<`、标签 `!!`、显式 `?` 键与 YAML 指令等
高级特性；遇到 `%YAML` 指令会给出明确错误而非静默错误解析。
