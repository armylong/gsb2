# ZARC — 安全的自定义归档库与命令行工具

ZARC 是一个**仅依赖 C 标准库**实现的自定义二进制归档格式，重点面向
**不受信来源归档文件的安全解包**。它在解包前对所有尺寸、压缩比、路径、
比特流边界做严格校验，使畸形或恶意输入被稳健拒收，而不会导致崩溃、
死循环或内存失控。

- 压缩编解码：自研 DEFLATE 风格算法（LZ77 滑窗 + 规范 Huffman，动态/固定/
  存储三种块），**不依赖 zlib 或任何外部压缩库**。
- 语言标准：C11 + POSIX（目录遍历用到 `dirent`/`unistd`），可直接
  `cc`/`clang`/`gcc` 构建。
- 完整性：两级 CRC-32（整档校验 + 每个文件明文校验）。

## 构建

```sh
make            # 生成 ./zarc
make test       # 自检 + 端到端往返 + 48 项畸形输入拒收测试
make sanitize   # AddressSanitizer + UBSan 加固构建
make fuzz       # 构建插桩模糊驱动 zarc-fuzz
```

## 命令行用法

```sh
zarc pack   [-L 0..9] <dir> <archive.zarc>   # 打包目录（默认级别 6）
zarc unpack [options] <archive> <dest-dir>   # 安全解包
zarc list   <archive>                        # 列出条目
zarc test   [options] <archive>              # 仅校验，不落盘
zarc selftest                                # 库内置自检
```

解包/校验可通过下列选项收紧资源预算（均为可选）：

| 选项 | 含义 | 默认上限 |
| --- | --- | --- |
| `--max-archive <bytes>` | 归档文件总大小 | 2 GiB |
| `--max-total <bytes>`   | 解压后总字节预算 | 2 GiB |
| `--max-entry <bytes>`   | 单文件大小 | 512 MiB |
| `--max-ratio <n>`       | 单文件压缩比上限 | 200:1 |
| `--max-entries <n>`     | 条目数量 | 1,000,000 |
| `--max-path <bytes>`    | 单条路径长度 | 4096 |

## 容器格式（小端序）

```
全局头部 (28B)
  magic[8]   = "ZARC1\0\1\2"
  hcrc[4]    保留
  version[4]
  archive_size[8]   含尾部 CRC 的完整文件大小
  entry_count[4]
条目 0..N-1
  type[1]       1=文件, 2=目录
  path_len[2]
  mode[2]
  size[8]       明文长度
  csize[8]      压缩子流长度
  dcrc[4]       明文 CRC-32
  path[path_len]
  payload[csize]   受字节预算约束的压缩子流
尾部
  total_uncompressed[8]
  total_compressed[8]
  body_crc[4]       所有条目字节的 CRC-32
  file_crc[4]       对其之前全部字节的 CRC-32（整档完整性）
```

压缩子流内部是一串共享 32 KiB 滑窗的 DEFLATE 风格块（BFINAL/BTYPE +
动态/固定 Huffman 头 + LZ77 字面量/回指 + EOB）。

## 安全设计（针对不受信输入）

1. **受限比特读取器**：每个压缩子流绑定精确字节预算，任何越界读取立即
   返回截断错误，绝不越过子流边界。
2. **解码预算前置**：在触碰任何负载前先校验条目尺寸、总量、单文件大小、
   压缩比；声称超长或高压缩比（解压炸弹特征）在毫秒级被拒绝。
3. **严格路径白名单**：拒绝绝对路径、`..` 穿越、`.` 组件、空组件、反斜杠、
   控制字符及超长路径，从根本上杜绝路径穿越。
4. **Huffman 树校验**：拒收不完整/过订阅/超长码树；动态头的游程序列做
   边界与重复语义检查；距离树的空/单符号边界按 RFC 1951 处理。
5. **回指合法性**：距离必须落在 32 KiB 窗口内且不超过已产出长度，长度
   限定在 3..258，非法回指一律拒收。
6. **长度字段**：全部小端读取并做 64 位溢出检查与求和上限检查。
7. **原子落盘 + 回滚**：每个文件先写 `*.zarc-tmp` 临时文件，校验 CRC 通过
   后才重命名；任何失败都回滚已创建内容，不留半成品文件。
8. **有界内存**：大对象（滑窗状态、Huffman 树、频率表）一律堆分配，解码
   输出走有上限的流式 sink，内存占用不随声称解压尺寸膨胀。

## 测试与模糊

- `tests/run_tests.sh`：库自检、端到端字节级还原、畸形归档拒收。
- `tests/malformed_tests.py`：48 项，覆盖坏魔数、截断、校验和破坏、路径
  穿越、长度溢出、未知类型、压缩比炸弹、资源限额、多点截断。
- `tests/fuzz.py` + `tests/fuzz_driver.c`：基于合法种子的随机变异模糊，
  在 ASan/UBSan 下验证数千个变异样本零崩溃。

```sh
make fuzz
ZARC_FUZZ_ITERS=2000 python3 tests/fuzz.py
```

## 源码结构

```
include/zarc.h     公共 API、错误码、资源限额
src/util.c         CRC-32、小端 I/O、检查整数
src/fs.c           目录遍历、路径校验、mkdir/回滚
src/bitio.c        有界 LSB 比特读写器
src/huffman.c      长度受限 Huffman、动态树头、码表
src/lz.c           LZ77 分词、块编码/块解码
src/codec.c        流式压缩/解压驱动、输出 sink
src/archive.c      打包（容器写）
src/archive_decode.c 解包/列表/校验（容器读 + 预算）
src/selftest.c     内置自检
cli/zarc.c         命令行入口
tests/             端到端、畸形输入与模糊测试
```
