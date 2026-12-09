# TBC — 工业遥测二进制结构化消息编解码库（C++17）

面向工业遥测链路的**高安全、高性能、零第三方依赖**二进制编解码库。支持嵌套对象、
变长整数（LEB128 + ZigZag）、定长浮点、字节串/字符串、枚举、重复数组（打包/非打包
两种线形式），并基于字段号 TLV 天然支持向前/向后演进与未知字段跳过/原样转发。

针对线上常见的噪声污染与恶意构造畸形包，库在解析全路径上做了严格边界检查、资源
限额与整数溢出防护，所有失败都返回**带字节偏移/嵌套深度/字段路径的结构化错误**，
不崩溃、不栈溢出、不做巨额预分配、无内存泄漏。

- 语言标准：C++17（clang++ / g++ 均可，macOS / Linux）
- 依赖：**无**（仅标准库）；核心为 header-only，`#include "tbc/tbc.hpp"` 即可使用
- 构建：Makefile（本机已验证 Apple clang 21）或 CMake ≥ 3.16（已验证 CMake 4.5）

---

## 1. 需求对照

| 需求 | 实现与验证 |
|---|---|
| 合法结构逐字段完全一致；旧端跳过新字段且不破坏其余字段 | tag-field-value 线格式 + 字段号演进；`tests/test_model.cpp` 全字段往返、`tests/test_evolution.cpp` V1/V2 双向兼容、未知 TLV 捕获后重编码**字节级一致** |
| 流式增量拆包（粘包/半包/极碎分片），序列与整包等价 | 12 字节定长帧头 + 长度前缀帧 + `StreamDecoder` 推送状态机；`tests/test_stream.cpp` 含逐字节喂入、200 组随机切分、12 消息粘包等，与一次性 `split_all_frames` 结果逐字节相等 |
| 深度/消息字节/数组元素上限；五类畸形输入明确报错不崩溃 | `tbc::Limits` 三重限额；`tests/test_malformed.cpp` 覆盖超长/非规范 varint、截断、越界长度、乘法溢出、深度链、尾部垃圾等 18 个对抗用例 + 3000 次确定性变异扫描；错误含 `ErrorCode` + offset/depth/field/path |
| 解码 ≥ 10 万条/秒；异常快速失败、内存安全无泄漏 | 中等消息（916 B、16 采样、含真实堆分配）实测 **Make `-O2` 最佳 ~43.6 万 msg/s、CMake Release `-O3` 最佳 ~46.0 万 msg/s**（门槛的 4 倍以上）；ASan+UBSan 全测试 + 10 万轮变异 fuzz 零报告；macOS `leaks` 0泄漏 |

验证命令与输出见文末[第 8 节](#8-验证与自测)。

---

## 2. 目录结构

```
repo/
├── include/tbc/                 # 库核心（header-only）
│   ├── tbc.hpp                  #  umbrella 头，一次包含全部
│   ├── span.hpp                 # 非拥有字节视图 Span
│   ├── error.hpp                # ErrorCode / Error（定位信息）/ Status
│   ├── limits.hpp               # Limits 资源限额 + 检查型整数算术
│   ├── varint.hpp               # 加固 LEB128 / ZigZag（规范校验、溢出检测）
│   ├── wire.hpp                 # WireType、tag 编解码、小端读写、浮点位转换
│   ├── crc32.hpp                # CRC32-IEEE（帧可选校验）
│   ├── writer.hpp               # 带容量/上限检查的编码 Writer
│   ├── reader.hpp               # 全边界检查的解码 Reader（子 Reader 继承坐标/深度/路径）
│   ├── stream.hpp               # TBC1 帧格式 + StreamDecoder + split_all_frames
│   └── codec.hpp                # decode_message<T>/encode_message<T> 模板 + UTF-8 校验
├── examples/
│   ├── telemetry_model.hpp      # 工业遥测参考 schema（全部字段类型 + v1/v2 演进字段）
│   └── telemetry_demo.cpp       # 端到端演示：编码→CRC 帧→逐字节流解包→畸形包拒绝
├── bench/
│   └── bench_throughput.cpp     # 吞吐基准（低于 10 万 msg/s 退出码 1）
├── fuzz/
│   ├── fuzz_mutate.cpp          # 无依赖确定性变异 fuzzer（make fuzz）
│   └── fuzz_libfuzzer.cpp       # libFuzzer 入口（可选）
├── tests/                       # 自研零依赖测试框架 + 50 个用例
│   ├── test_framework.hpp
│   ├── test_helpers.hpp
│   ├── test_main.cpp
│   ├── test_varint.cpp / test_wire.cpp / test_model.cpp
│   ├── test_evolution.cpp / test_stream.cpp / test_malformed.cpp
├── scripts/verify.sh            # 一键完整验证
├── CMakeLists.txt
└── Makefile
```

---

## 3. 快速开始

### 3.1 构建与测试

```bash
make            # 构建 build/ 下的 tbc_tests / tbc_bench / tbc_demo / tbc_fuzz
make test       # 运行 50 个单元测试
make bench      # 吞吐基准（内置 10 万 msg/s 门槛）
make demo       # 运行端到端演示
make fuzz       # 20 万轮确定性变异模糊测试
make test-asan  # ASan+UBSan 跑测试与 10 万轮 fuzz（Linux 同时开 LSan）
make leaks      # macOS 下用系统 leaks 工具检查泄漏
./scripts/verify.sh --asan       # 一键全流程（含 sanitizer 与泄漏扫描）
```

CMake 方式：

```bash
cmake -S . -B build/cmake -DCMAKE_BUILD_TYPE=Release
cmake --build build/cmake -j
ctest --test-dir build/cmake --output-on-failure
./build/cmake/tbc_bench
```

### 3.2 在自己的工程中使用

库是 header-only，把 `include/` 加入包含路径即可：

```cpp
#include "tbc/tbc.hpp"
// 编译：clang++ -std=c++17 -O2 -I/path/to/repo/include main.cpp -o app
```

定义一个可编解码的消息类型（只需两个成员函数，签名固定）：

```cpp
struct MyMessage {
  uint64_t id = 0;
  std::string name;
  std::vector<uint32_t> values;
  enum class Mode : int32_t { Off = 0, On = 1 } mode = Mode::On;

  void encode(tbc::Writer& w) const {
    w.f_varint(/*field=*/1, id);
    w.f_string(/*field=*/2, name);
    w.f_packed_varints_ptr(/*field=*/3, values.data(), values.size());
    w.f_enum(/*field=*/4, static_cast<int32_t>(mode));
  }

  static bool decode(tbc::Reader& r, MyMessage& out, tbc::Error& err) {
    const tbc::Limits& lim = r.limits();
    while (!r.eof()) {
      const size_t tag_begin = r.position();
      uint32_t fn = 0;
      tbc::WireType wt = tbc::WireType::Varint;
      if (!r.read_tag(fn, wt, err)) return false;
      switch (fn) {
        case 1: if (wt != tbc::WireType::Varint) return type_mismatch(...);
                if (!r.read_u64(out.id, err)) return false; break;
        case 2: if (!r.read_string(out.name, err)) return false; break;
        case 3: /* 打包数组或逐元素形式，见 examples/telemetry_model.hpp */ ...; break;
        case 4: { uint32_t v; if (!r.read_u32(v, err)) return false;
                  out.mode = static_cast<Mode>(static_cast<int32_t>(v)); break; }
        default: { // 未知字段：按 wire type 整体跳过（或用 read_raw_field 原样留存）
          tbc::ByteSpan raw;
          if (!r.read_raw_field(tag_begin, wt, fn, raw, err)) return false;
          break;
        }
      }
    }
    return true;
  }
};
```

顶层一次性编解码（自动执行消息字节上限与“整包必须消费完”检查）：

```cpp
MyMessage msg{42, "pump-A", {1, 2, 3}, MyMessage::Mode::On};
std::vector<uint8_t> bytes;
tbc::Error err;
if (!tbc::encode_message(msg, bytes, err)) { /* err.describe() */ }

MyMessage decoded;
tbc::Limits limits;                 // 可用默认值或收紧
if (!tbc::decode_message(tbc::ByteSpan(bytes.data(), bytes.size()),
                          limits, decoded, err)) {
  // err.code / err.offset / err.depth / err.field / err.path
  std::fprintf(stderr, "%s\n", err.describe().c_str());
}
```

### 3.3 流式信道（粘包/半包/碎分片）

```cpp
std::vector<uint8_t> frame = tbc::make_frame(
    tbc::ByteSpan(bytes.data(), bytes.size()), /*with_crc32=*/true);

tbc::StreamDecoder decoder(limits);
// 网络回调里任意切块喂入：
decoder.feed(chunk.data(), chunk.size());

std::vector<uint8_t> payload;
for (;;) {
  tbc::Error err;
  tbc::PopResult pr = decoder.next(payload, err);
  if (pr == tbc::PopResult::Frame) {
    MyMessage m;
    if (tbc::decode_message(payload, limits, m, err)) { /* 处理一条 */ }
  } else if (pr == tbc::PopResult::NeedMore) {
    break;  // 等更多字节
  } else {
    // err 为致命错误（坏 magic / 超长声明 / CRC 不符 / ...），decoder 进入 sticky
    handle_error(err);
    decoder.reset();  // 或重建会话
    break;
  }
}
// 传输结束时：
tbc::Error eof_err;
if (!decoder.finish(eof_err)) { /* 残留截断帧/尾部垃圾，带偏移 */ }
```

也可以用 `tbc::split_all_frames(whole_buffer, limits, payloads, err)` 做整包参考解析，
测试中用它与任意切分的增量结果做等价性比对。

---

## 4. 线格式规范（TBC v1）

### 4.1 消息体：字段序列（TLV）

消息是若干字段的顺序拼接，每个字段：

```
tag( varint ) | value( 由 wire type 决定 )
tag = (field_number << 3) | wire_type
```

| wire type | 值 | 含义 | value 编码 |
|---|---|---|---|
| `Varint` | 0 | 无符号变长整数 / 枚举 / bool | 规范 LEB128（1–10 字节，小端位序，无冗余零组） |
| `Fixed64` | 1 | double / u64 | 8 字节小端 |
| `LengthDelimited` | 2 | string / bytes / 嵌套消息 / 打包数组 | `length(varint) + length 字节载荷` |
| `Fixed32` | 5 | float / u32 | 4 字节小端 |

- 字段号 `1..2^29-1`；字段号是 schema 演进的锚点，**编码端按字段号升序写出**。
- 有符号整数推荐 ZigZag 后走 Varint：`zigzag(i64) = (u64(v)<<1) ^ (u64(v>>63))`，
  小负数只需 1–2 字节；库提供 `f_sint64/f_sint32` 与 `read_i64_zigzag/read_i32_zigzag`。
- 枚举按其底层整数以 Varint 编码；解码端不认识的枚举数值原样保留（转型存储），
  不做白名单拒绝，保证新版本枚举值可被旧端透传。
- 数组两种等价形式，**解码器两者都接受**：
  - 重复字段：每个元素一个完整 tag+value（消息/字符串/字节数组只能用这种）；
  - 打包数组：一个 `LengthDelimited` 字段，载荷为元素连续拼接
    （varint 元素为各自 LEB128；fixed32/64 为定长小端拼接，长度必须是宽度整数倍）。
- 嵌套对象就是一个 `LengthDelimited` 字段，载荷本身是一条完整消息；解码时创建
  带独立边界的子 `Reader`，深度在该边界强制。
- 未知字段：解码端按 tag 的 wire type 用 `skip_field` 完整跳过（跳过时仍严格校验
  varint 规范与长度边界）；需要中继保序时用 `read_raw_field(tag_begin,...)` 取出
  该字段的**完整原始 TLV**（含 tag 与长度前缀），再用 `Writer::f_raw_field` 原样写回。

### 4.2 帧层：TBC1（流式信道）

每条消息外层封装为一帧，全部小端：

```
偏移  长度  字段
0     4     magic = "TBC1"（u32 LE = 0x31434254，线上字节 54 42 43 31）
4     1     version = 1
5     1     flags（bit0 = 末尾带 CRC32-IEEE）
6     2     reserved，必须为 0
8     4     payload 长度 N（u32）
12    N     TBC 消息体
12+N  4     可选 CRC32（对 12 字节帧头 + payload 计算，u32 LE）
```

帧层是长度前缀分帧：`StreamDecoder` 先收满 12 字节帧头，**先校验 magic/version/flags/
reserved 与长度上限**，再等待 `12+N(+4)` 字节到齐；声明长度超过
`Limits::max_message_bytes` 立即 `FrameTooLarge`，绝不按声明长度预分配。

---

## 5. 安全模型与错误定位

### 5.1 强制限额（`tbc::Limits`，可按部署收紧）

| 限额 | 默认值 | 作用点 |
|---|---|---|
| `max_message_bytes` | 1 MiB | 顶层消息缓冲入口校验；每个 LengthDelimited 长度声明校验；帧 payload 长度校验 |
| `max_depth` | 32 | 每进入一层嵌套消息 `child_message` 时校验 `depth+1 <= max_depth`，递归由 schema 解码循环驱动而非 C++ 递归，杜绝栈耗尽 |
| `max_array_elements` | 200 000 | 每个重复/打包数组追加前计数校验；打包定长数组先 `len/stride` 再与容量上限比较 |
| `max_varint_bytes` | 10 | LEB128 连续字节数上限（u64 宽度） |
| `canonical_varint` | true | 拒绝 `0x80 0x00` 这类冗余零组的非规范编码 |

所有尺寸算术走 `tbc::detail::checked_add/checked_mul`（Clang/GCC 下用
`__builtin_add_overflow/__builtin_mul_overflow`），覆盖 `count*stride`、
Writer 容量倍增、帧总长等乘法/加法溢出。

### 5.2 错误码（`tbc::ErrorCode`）

`Truncated`（截断）、`TrailingBytes`（消息未消费完）、`VarintTooLong`、
`VarintNonCanonical`、`VarintOverflow`、`LengthOutOfRange`（越界长度声明）、
`MessageTooLarge`、`DepthExceeded`、`ArrayTooLarge`、`MultiplicationOverflow`、
`TagInvalid`、`WireTypeMismatch`、`UnsupportedWireType`（group/保留 wire type，
无法安全定位下一字段边界）、`BadMagic`、`BadFrameHeader`、`FrameTooLarge`、
`FrameChecksum`、`Utf8Invalid`、`InvalidData`、`AllocationFailed`。

`Error::describe()` 输出示例（demo 实测）：

```
tbc error [LengthOutOfRange] at offset 6 depth 0 field 7:
  declared length 4294967295 exceeds remaining bytes 0
tbc error [DepthExceeded] at offset 27 depth 8 field 1 path 1>1>1>1>1>1>1>1:
  nesting depth 9 exceeds max_depth 8
```

- `offset`：相对**根缓冲区**的字节偏移（子 Reader 维护 `base_offset` 坐标）；
- `depth`：出错时所在嵌套深度；`field`：当前字段号；
- `path`：从根消息到当前消息的字段号路径（如 `4>2` 表示 `readings[].` 某字段）。

解析核心不抛异常（仅容器分配可能在真实 OOM 时抛 `std::bad_alloc`，Writer 已捕获并
转成 `AllocationFailed`；fuzzer 与测试边界也有兜底）。所有缓冲区均为 RAII 持有，
无裸所有权、无手动释放，正常/异常路径都不泄漏。

### 5.3 已覆盖的畸形输入类别（节选）

- 非规范/超长 varint：`80 00`、`80 80 00`、11 个续接字节、第 10 字节越位；
- 截断：只有 tag、varint 续位无终止、长度声明大于剩余、嵌套载荷缺失、
  打包 fixed64/fixed32 长度非宽度整数倍、打包 varint 截断；
- 越界长度声明：`FF FF FF FF 0F`（4 GiB）等，立即报错且只缓冲实际到达字节；
- 乘法溢出：`SIZE_MAX * 8` 等 checked 算术单测；
- 深度炸弹：60/80 层嵌套链在 `max_depth=6/8` 下被拒；
- 尾部垃圾：合法消息后追加 `0x00`/`0xFF` 序列/随机字节，在边界偏移处报错；
- 帧攻击：坏 magic、错版本、保留标志位、reserved 非零、`0xFFFFFFFF` 长度、
  CRC 翻转；
- 3000 次确定性字节变异扫描 + 独立 fuzzer 20 万（普通）/10 万（ASan）轮。

---

## 6. Schema 演进指南（向前/向后兼容）

1. **只新增字段号，不复用、不改类型**；新字段使用旧端已知的 wire type
   （varint/fixed64/fixed32/length-delimited）。
2. 旧端 decode 的 `default` 分支调用 `read_raw_field/skip_field` 即可安全跳过；
   需要中继时把原始 TLV 存入 `unknown_tlv`，编码末尾 `f_raw_field` 追加，
   测试证明这样得到的重编码与新版本生产者**字节相同**（字段顺序一致时）。
3. 新端读旧数据时，缺失字段保持结构体默认值即可（参考 `TelemetryMessage` 的
   `schema_version/gateway_id/tags/link_state/counters` 等 v2 字段）。
4. 枚举新增取值不要在解码端做范围拒绝；需要强类型时像参考模型一样保留原始整数。
5. 数组扩展优先用新字段号的打包/重复形式；不要改变既有字段的 wire type
   （类型不符会返回 `WireTypeMismatch`，这是刻意的 fail-closed 行为）。

`examples/telemetry_model.hpp` 就是一个完整的工业遥测 schema：
`TelemetryMessage`（序列号、时间戳、`DeviceInfo` 嵌套、16 个 `Reading` 重复嵌套、
打包 alarms/double/float/u64 数组、bytes 签名、字符串标签、三个枚举、v2 网关门
字段），可直接作为业务模型模板。`examples/telemetry_demo.cpp` 演示了从编码到
逐字节流式解包再到畸形包拒绝的完整流程。

---

## 7. 性能设计要点

- 解码零拷贝：bytes/string/嵌套载荷以 `Span`/子 `Reader` 直接引用输入缓冲，
  仅在业务结构体需要拥有数据时才拷贝（`std::vector`/`std::string`）。
- 热路径无虚函数、无异常、无锁；`Reader` 方法内联，错误构造仅在失败路径发生。
- `Writer` 倍增扩容并复用缓冲；打包数组一次性构建 blob。
- 流式 `StreamDecoder` 用单调读指针 + 阈值压缩，避免 `erase` 前缀的 O(n²)；
  内存占用与“最大未完成帧 + 已到达分片”同阶，长度声明不触发预分配。
- 基准消息为中等规模（~0.9 KB、16 个采样、含堆分配的 vector/string），
  每次迭代使用全新消息对象（含真实分配），仍远超 10 万 msg/s 门槛。

---

## 8. 验证与自测

本机（Apple clang 21，arm64，10 核）实测：

- `make test`：**50 个用例全部通过，3434 项断言 0 失败**；
- `make bench`（Make 默认 `-O2`，Apple clang 21，916 B 消息）：最佳解码
  **≈ 436 000 msg/s**（首轮 436 315，≈ 2.29 µs/条，≈ 381 MiB/s），
  最佳编码 ≈ 455 000 msg/s；CMake Release（`-O3 -DNDEBUG`）：最佳解码
  **≈ 460 000 msg/s**、最佳编码 ≈ 487 000 msg/s；
- `make test-asan`：ASan + UBSan（`-fno-sanitize-recover=all`）下全部测试与
  10 万轮变异 fuzz **无任何 sanitizer 报告**；
- `make leaks`（macOS leaks）：`0 leaks for 0 total leaked bytes`；
- `./build/tbc_fuzz 200000`：20 万轮变异无崩溃，拒绝原因分布覆盖
  TagInvalid / VarintNonCanonical / LengthOutOfRange / WireTypeMismatch /
  VarintTooLong / Truncated / VarintOverflow 等；
- CMake + CTest：`100% tests passed`。

一键复现：

```bash
./scripts/verify.sh          # 构建+测试+基准+5 万轮 fuzz
./scripts/verify.sh --asan    # 再加 ASan/UBSan 与泄漏扫描
```

libFuzzer 入口（工具链支持 `-fsanitize=fuzzer` 时）：

```bash
make fuzz-lib && ./build/tbc_libfuzz -max_total_time=120
```

---

## 9. 许可与出处

本库为任务交付物，代码可自由用于该遥测场景。线格式为自描述 TBC v1
（tag 语义与 protobuf 同族，便于评审与跨语言实现），帧魔数 `TBC1`。
