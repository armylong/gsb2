# tlv — 嵌套二进制 TLV 编解码与规范化校验库

纯 C11、仅依赖标准库的嵌套二进制 TLV（Tag-Length-Value）编解码库，面向离线票据与
安全凭证场景。核心目标是：**任何非规范或畸形输入都被快速、明确、安全地拒收**，
杜绝签名语义歧义、栈耗尽与解析耗时爆炸。

## 线格式（BER-TLV 风格的 DER 规范子集）

```
TLV    := Tag Length Value
Tag    := 1 字节 [class(2bit) constructed(1bit) tag-number(5bit)]
          tag-number == 0x1F 时为高标签号形式：base-128 延续字节，
          除最后一个字节外最高位置 1；禁止前导 0x80（非规范）。
Length := 短形式：单字节 0x00..0x7F
          长形式：0x81..0x88 后接大端、最短字节数的长度；
          禁止前导零字节与任何非最短表示。
          0x80（不定长）与 0xFF 为保留值，一律拒绝。
Value  := 原始类型：原始字节（语义由类型化访问器校验）
          构造类型：一段完整、完全自包含的 TLV 序列。
```

## 安全设计

| 威胁 | 防线 |
|------|------|
| 长度字段回绕/溢出 | 所有偏移加法经 `add_overflow` 检查；长度声明超出输入即 `TLV_ERR_LENGTH_RANGE` |
| 超深递归打爆 C 栈 | 解析器**完全迭代化**，显式栈在堆上，深度受 `max_depth` 限制 |
| 节点数爆炸 | 节点总数受 `max_nodes` 硬上限，超限即 `TLV_ERR_NODE_LIMIT` |
| 解析耗时爆炸（高复杂度重叠视图） | 工作量计费 `max_work`（按解析字节+节点计费），子值不得越出父容器边界 |
| 非规范长度（前导零/非最短/不定长） | `parse_length` 逐规则拒绝，返回 `TLV_ERR_LENGTH_ENCODING` |
| 非规范标签（高标签前导零/可用短形式却用长形式/32 位溢出） | `parse_tag` 拒绝，返回 `TLV_ERR_TAG_ENCODING` / `TLV_ERR_TAG_NUM` |
| 非法 UTF-8（超长编码、代理项、超 U+10FFFF、截断） | 严格 UTF-8 状态校验，`TLV_ERR_UTF8`；构建器在编码前同样拦截 |
| 尾随多余字节 / 多个根 TLV | 单根约束，`TLV_ERR_TRAILING_BYTES` |
| 容器内容不是完整 TLV / 子节点越界 | 容器边界精确匹配，`TLV_ERR_CONTAINER` |
| 整数/布尔非规范编码 | 最短二进制补码整数、布尔仅 0x00/0xFF，类型化访问器强制 |
| 内存越界/泄漏 | 节点与子数组全部来自 bump arena，错误路径统一释放；通过 ASan/UBSan/`leaks` 验证 |

### 三重资源预算（`tlv_limits`）

| 字段 | 默认值 | 含义 |
|------|--------|------|
| `max_depth` | 32 | 最大容器嵌套层级 |
| `max_nodes` | 4096 | 单文档最大 TLV 节点数 |
| `max_message_size` | 1 MiB | 最大输入长度 |
| `max_tag_num` | 0x1FFFFF（21 bit） | 最大标签号 |
| `max_work` | 8 MiB | 解析工作量预算（字节单位） |

## 零拷贝与内存模型

- 解析采用**零拷贝**：原始类型节点直接指向输入缓冲，只要 `tlv_doc` 存活即有效。
- 所有节点与子数组在一个 bump **arena** 中分配；成功或失败都只需一次
  `tlv_doc_free()` 即释放全部内存，不存在逐节点释放路径，因此错误路径不可能泄漏。
- 构建器为每层容器维护独立内容缓冲，关闭时整体拼装，从根本上避免原地长度补丁的
  内存重叠问题。

## 错误码

全部错误以 `tlv_status` 枚举返回，可通过 `tlv_strerror()` 转为可读字符串，包括
`TLV_ERR_TAG_ENCODING`、`TLV_ERR_LENGTH_ENCODING`、`TLV_ERR_DEPTH`、
`TLV_ERR_NODE_LIMIT`、`TLV_ERR_WORK_LIMIT`、`TLV_ERR_CONTAINER`、
`TLV_ERR_UTF8`、`TLV_ERR_INT_ENCODING` 等 21 种明确错误码。

## API 概览

```c
/* 解析与释放 */
tlv_status tlv_parse(const uint8_t *buf, size_t len,
                     const tlv_limits *limits, tlv_doc **out_doc);
void       tlv_doc_free(tlv_doc *doc);
const tlv_node *tlv_root(const tlv_doc *doc);

/* 标签路径提取（路径相对根节点的子级） */
const tlv_node *tlv_path_find(const tlv_doc *, const uint32_t *path, size_t);
tlv_status tlv_path_find_all(const tlv_doc *, const uint32_t *path, size_t,
                             const tlv_node **out, size_t *cap);
const tlv_node *tlv_child(const tlv_node *container, uint32_t tag);

/* 类型化访问器（带规范语义校验） */
tlv_status tlv_as_bool / tlv_as_int / tlv_as_bytes / tlv_as_string(...);

/* 编码构建器 */
tlv_builder *tlv_builder_new(void);
tlv_status tlv_builder_begin / _end / _primitive / _bool / _int / _string(...);
tlv_status tlv_builder_finish(tlv_builder *, uint8_t **out, size_t *out_len);

/* 树重新规范化序列化（对成功解析的文档保证逐字节一致） */
tlv_status tlv_emit(const tlv_node *root, const tlv_limits *,
                    uint8_t **out, size_t *out_len);
```

完整签名见 `include/tlv.h`。

## 构建与测试

```sh
make            # 静态库 build/libtlv.a，-Wall -Wextra -Wpedantic -Wconversion 零警告
make test       # 单元测试（10000+ 项断言）
make sanitize   # ASan + UBSan 下运行全部测试
make fuzz       # 差分模糊测试（默认 20 万次，FUZZ_ITERS 可调）
make example    # 端到端示例
```

模糊测试断言三条不变量：解析器绝不崩溃、出错绝不返回文档；成功文档重新序列化
逐字节一致；重新解析得到相同节点数。

## 目录结构

```
include/tlv.h        公共 API、错误码、资源限制
src/tlv.c            arena、迭代解析器、规范化校验、构建器、序列化
tests/test_tlv.c     单元测试（往返、非规范拒收、预算、类型、模糊冒烟）
tests/fuzz_tlv.c     无外部依赖的差分模糊器
examples/example.c   凭证编解码端到端示例
Makefile             库 / 测试 / sanitizer / fuzz / example 目标
```

## 往返保证

对任何被 `tlv_parse` 接受的文档，`tlv_emit(tlv_root(doc), ...)` 的输出与原始输入
**逐字节相同**。这由线格式的唯一规范编码约束保证，并由单元测试与差分模糊测试
持续验证。
