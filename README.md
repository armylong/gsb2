# sse-json-stream

高性能 C++17 流式 **Server-Sent Events (SSE)** 解析模块，外层是标准 SSE 帧状态机，
内层叠加一个**增量 JSON 扫描器**：`data:` 载荷的字节一到达就被喂给 JSON 状态机，
叶子字段（如 `choices[0].delta.content`）在整个超大事件接收完毕之前即可通过回调吐出。
面向大模型推理网关的实时消费端，针对真实流量中的换行混排、BOM、多行拼接、心跳注释、
任意网络分片切口与恶意/损坏载荷做了完整的边界与恢复设计。

无第三方依赖，仅使用 C++17 标准库；可作为静态库 `libssejson.a` 链接。

---

## 1. 需求覆盖

| 需求 | 实现方式 |
| --- | --- |
| 准确解析 event / id / retry / 多行 data，兼容换行混用与 BOM，任意分片切口结果一致 | 字节级状态机 + 行扫描；同时接受 `\n`、`\r\n`、裸 `\r` 且可混排；流首 UTF-8 BOM（`EF BB BF`，可跨 chunk）剥离；严格实现 SSE 字段规则（冒号后仅去一个空格、多行 data 以 `\n` 拼接、含 NUL 的 id 忽略、retry 仅接受纯数字）。测试对每条样例以「一次性 / 固定块长 / 每个切分点 / 随机多切」四种喂法比对归一化结果 |
| 外层事件到达即增量吐出内层 JSON 关键字段，不等超大事件；空事件/心跳无堆积 | `data` 值字节在 SSE 行扫描的快速路径上直接转发给 JSON 扫描器；JSON 字符串按解码片段回调（`StringChunk` + `string_last`），数字/布尔/null 在 token 完整时立即回调；键路径用 JSON Pointer 表示。注释行与无 data 事件只做 O(行) 处理并即时清空临时缓冲 |
| 超长无换行恶意流、非法 UTF-8、损坏 JSON、中途截断尾包：明确缓冲上限 + 报错 + 平滑恢复 | 三道硬上限：`max_line_bytes`（默认 1 MiB/物理行）、`max_event_bytes`（默认 16 MiB/事件累计 data）、JSON `max_json_depth`(256) / `max_json_token_bytes`(64 KiB)。行/事件超限时报 `LineTooLong`/`EventTooLarge` 并丢弃到下一个空行边界重新同步；JSON 非法 UTF-8/语法/深度/token/截断分别报错并在事件边界 reset；`finish()` 对 EOF 仍未闭合的 JSON 报 `JsonTruncated`，但已完整的叶子仍会先吐出；`reset()` 支持重连后复用 |
| 百兆级连续流内存恒定、高吞吐低延迟、无内存安全隐患 | 所有 per-event 缓冲在派发/reset 时 clear，vector 容量保留但被上限封顶；不保存整条流、不建 DOM。`-O3` 单机实测：SSE 帧扫描约 **115 MiB/s**，带完整 JSON 字段提取约 **73 MiB/s**；端到端（含事件生成与约 1200 万次回调计数）200 万事件 / 400 MiB 约 **89 MiB/s**、44.5 万事件/s，`getrusage` 峰值 RSS 约 2 MiB。测试在 AddressSanitizer + UndefinedBehaviorSanitizer 下 457 项断言全部通过 |

---

## 2. 目录结构

```
include/sse/json_stream.hpp   增量 JSON 扫描器公共接口（可独立使用）
include/sse/sse_parser.hpp    SSE 解析器、Config、Event、错误码、Listener
src/json_stream.cpp           JSON 字节状态机 / UTF-8 校验 / 转义与代理对
src/sse_parser.cpp            SSE 行状态机、BOM、换行归并、恢复与桥接
tests/test_parser.cpp         单元测试 + 任意切口等价性 + 混沌 fuzz（457 断言）
bench/bench.cpp               百兆级连续流吞吐 / RSS 基准
examples/consumer.cpp         文件 / stdin 实时消费示例
Makefile                      make test / asan / bench / example / release
CMakeLists.txt                可选的 CMake 构建
```

---

## 3. 快速开始

```cpp
#include "sse/sse_parser.hpp"

using namespace sse;

class MyListener : public EventListener {
public:
  void onEvent(const Event& e) override {
    // e.event   事件类型；字段缺省为 "message"（显式 event: 空串则为空）
    // e.id      跨事件持久的 last-event-id
    // e.retry_ms / e.retry_present
    // e.data    多行拼接并去掉末尾连接 LF 后的完整数据
    // e.eof_flush 是否由 finish() 在缺少空行时冲刷
    printf("event=%s id=%s data=%s\n", e.event.c_str(), e.id.c_str(), e.data.c_str());
  }

  void onJsonValue(const json::ValueEvent& v) override {
    // v.path  例如 "/choices/0/delta/content"（JSON Pointer，回调期间有效）
    // v.kind  StringChunk / Number / Boolean / Null
    // 字符串可能分多次回调：拼接 v.text，最后一次 v.string_last == true
    // 数字的 v.text 是原始 token；布尔/null 为 "true"/"false"/"null"
  }

  void onError(const Error& e) override {
    // e.code 见 ErrorCode；解析器已自行恢复到下一条合法事件
  }

  void onComment(std::string_view text) override { /* 心跳 */ }
};

int main() {
  Config cfg;                 // 全部上限可调
  // cfg.max_line_bytes = 1 << 20;
  // cfg.max_event_bytes = 16 << 20;
  // cfg.enable_json = false;  // 纯文本 SSE、不需要内层 JSON 时关闭
  Parser parser(cfg);
  MyListener listener;
  parser.setListener(&listener);

  char buf[8192];
  while (ssize_t n = read(fd, buf, sizeof(buf)) > 0) {
    parser.feed(buf, static_cast<size_t>(n)); // 任意网络切口
  }
  parser.finish();           // EOF：冲刷末尾事件、报告截断 JSON
}
```

回调全部在 `feed()/finish()` 调用线程上同步执行；一个 `Parser` 实例不要跨线程并发使用。

命令行示例：

```bash
make example
./build/sse_consumer sample.sse            # 打印事件与增量 JSON 字段
cat sample.sse | ./build/sse_consumer      # 从 stdin 消费
./build/sse_consumer --no-json sample.sse  # 只看 SSE 帧
```

---

## 4. 协议语义要点

### 4.1 行边界与 BOM

- 行结束符支持 `\n`、`\r`、`\r\n`，三者可在同一流中任意混用；`\r` 后若紧跟 `\n`
  自动归并为一个 EOL，跨 chunk 的 `\r` 也有挂起状态，不会把 `\r\n` 切成两个边界。
- 流最开头的 UTF-8 BOM 被剥离；BOM 的 1~3 字节散落在多个 chunk 时先挂起判定，
  绝不会把 BOM 字节当成字段名的一部分。`Config::strip_bom=false` 可关闭。
- 空行（行首直接遇到 EOL）触发事件派发；只有注释/字段行而没有任何 `data` 字段的
  空行按 SSE 规范不派发事件。

### 4.2 字段

- 行首 `:` 为注释（心跳），内容为去掉冒号后**至多一个**前导空格；`::` 之类原样保留。
- 字段行格式 `name[:[ ]value]`：有冒号时仅删除值前面的**一个** U+0020，其余空格
  （包括额外空格、尾部空格）都是值的一部分。
- `event`：设置事件类型缓冲；未出现时派发类型为 `message`。
- `data`：每行的值按到达顺序累计，每行后追加一个 `\n` 连接符；派发时去掉最后一个
  连接 LF，行与行之间的 LF 保留（`a\nb\nc` 三行 → `a\nb\nc`）。
- `id`：更新持久的 last-event-id，后续未带 id 的事件沿用；值中含 U+0000 时
  按规范忽略整个字段。`Event::id_present` 表示本事件是否成功携带 id 字段。
- `retry`：值必须全部为 ASCII 数字，否则忽略；解析为毫秒并做溢出饱和。
- 未知字段（含大小写不符）原样读取后丢弃，不影响同步。

### 4.3 与内层 JSON 的衔接

- 每个 `data` 行的值字节在解析出字段头后即流式送入 `json::StreamParser`；
  多行 data 之间的连接 LF 会在**下一条 data 行开始时**才喂给 JSON，因此单 data 行
  场景下 JSON 看到的正是去掉 SSE 末尾连接符的载荷。
- JSON 扫描器是独立的确定性状态机，也可以单独使用（`sse::json::StreamParser`）：
  - 支持对象/数组任意嵌套（受深度上限保护）、键与字符串的转义
    （`\" \\ \/ \b \f \n \r \t \uXXXX`，含代理对合并与孤立代理替换）；
  - 字符串内的原始字节做流式 UTF-8 合法性校验（含过长编码、代理区、超 U+10FFFF）；
  - 严格 JSON 语法：拒绝尾逗号、未转义控制字符、畸形数字/字面量、括号不匹配、
    根值之后的多余字节；
  - 数字 token 在分隔符或 EOF 时按严格文法校验后一次性回调，路径中的数组下标
    反映当前元素位置。
- 同一路径的字符串可能因网络分片或 chunk 边界产生多个 `StringChunk` 回调，
  消费端按顺序拼接即可；测试中的归一化追踪器演示了这一点。

---

## 5. 异常、上限与恢复

| 情况 | 错误码 | 行为 |
| --- | --- | --- |
| 单行（含字段名/值/冒号，不含 EOL）超过 `max_line_bytes` | `LineTooLong` | 立即上报一次，丢弃本行剩余字节及本事件后续行，直到下一个空行边界，随后解析下一条事件 |
| 单事件累计 data（含连接 LF）超过 `max_event_bytes` | `EventTooLarge` | 同上，进入 skip 重同步 |
| JSON 嵌套超过 `max_json_depth` | `JsonDepthExceeded` | JSON 扫描器锁错；外层事件仍正常交付，事件边界 reset |
| JSON 键/数字超过 `max_json_token_bytes` | `JsonTokenTooLong` | 同上 |
| 非法 UTF-8 / 非法转义 / 语法错误 / 尾逗号 | `InvalidUtf8` / `JsonSyntax` | 上报并停止向该事件的 JSON 继续喂字节；SSE 帧解析与外层事件交付不受影响 |
| 事件边界或 `finish()` 时 JSON 构造未闭合 | `JsonTruncated` | 上报；截断前已完整的标量/字符串片段仍已回调；`finish()` 同时以 `eof_flush=true` 交付已收到的外层事件 |
| `feed(nullptr, n)` | `NullInput` | 防御性报错，不崩溃 |

所有上限都是**每实例可配置**的；触发 cap 后的 skip 状态本身按行扫描、不缓存被丢弃
内容，因此恶意流再长也不会推高内存。`Parser::reset()` 清空全部流状态与计数
（含 BOM 判定、CR 挂起、持久 id），可直接用于重连后的新流。

`Error::offset` 为近似流偏移（按已接收字节计；批量处理同一 chunk 内的多个错误时
可能相同），错误恢复不依赖该字段。

---

## 6. 构建与验证

### 构建

```bash
make            # 生成 libssejson.a、build/test_sse、build/bench_sse、build/sse_consumer
make test       # 构建并运行测试
make asan       # AddressSanitizer + UndefinedBehaviorSanitizer 构建并运行
make bench      # 200k 事件基准；也可 ./build/bench_sse [事件数] [块长]
make release    # -O3 -flto 重新构建并跑测试
make clean
```

或直接编译：

```bash
clang++ -std=c++17 -O2 -Wall -Wextra -Iinclude \
  tests/test_parser.cpp src/json_stream.cpp src/sse_parser.cpp -o test_sse
./test_sse
```

可选 CMake：

```bash
cmake -S . -B build-cmake -DCMAKE_BUILD_TYPE=Release
cmake --build build-cmake
ctest --test-dir build-cmake
```

### 测试方法（核心保证：任意切口等价）

`tests/test_parser.cpp` 内置一个 Trace 记录器，把一次解析的结果归一化为：
事件字段序列、注释序列、错误码序列、归一化后的 JSON 叶子序列（字符串按路径拼接、
在 `string_last` 时落一条完整记录）。对每一条协议样例（基础帧、三种换行混排、
BOM、多行拼接、心跳、id/retry/NUL、真实网关多事件流、损坏 JSON、非法 UTF-8、
截断尾包、深度上限等）分别用以下喂法运行并要求 Trace 完全一致：

1. 一次性 `feed`；
2. 块长 `1,2,3,4,5,7,8,13,16,31,64,127,256,4096`；
3. 在每个字节位置切两段（全切点）；
4. 24 组确定性随机多切点。

另有 300 轮随机字节混沌（小上限 + 末尾拼接合法恢复事件）验证不崩溃且必能恢复。
当前结果：**457 项 CHECK 全部通过；ASan/UBSan 无报告**。

### 性能（本机 Apple Silicon / Apple clang 21，单线程）

| 场景 | 吞吐 |
| --- | --- |
| SSE 帧解析（关闭 JSON 桥，64 MiB 缓冲，`-O3 -flto`） | ≈ 115 MiB/s |
| SSE + 完整增量 JSON 叶子提取（同上） | ≈ 73 MiB/s |
| `bench/bench.cpp` 端到端 200 万事件 / 400 MiB（`-O2 -g`，含流生成与回调计数） | ≈ 89 MiB/s，44.5 万事件/s，0 错误，峰值 RSS ≈ 2 MiB |

实际网关中每个网络读 chunk 通常为 4~64 KiB，回调密度与上述基准同量级；
热路径使用 `memchr` 批量定位行尾、数据段零拷贝转发给 JSON 扫描器、
复用路径/输出缓冲，避免逐字节虚调用与每事件堆分配。

---

## 7. 适用边界

- 单实例单线程；多线程消费时请在外部加锁或每连接一个 `Parser`。
- 默认假定 `data` 载荷是 JSON（网关 SSE 的典型形态）；若载荷是纯文本，
  设置 `Config::enable_json = false`，此时只做 SSE 帧解析、不会产生 JSON 错误。
- 模块不做网络 IO、不做重连调度；`retry` 字段与持久 id 已解析并暴露，
  重连/退避策略由上层决定。
