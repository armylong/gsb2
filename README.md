# tide-archive — 离线潮位盒读数归档读写工具 (C11)

把间隔不等、精度不一、编号可能回绕的浮标读数归档为可独立校验的二进制文件，
并在缺尾、断记录、精度矛盾等损坏情况下，明确区分**可确认记录 / 间断 /
无法确认读数**三类数据。

## 构建与测试

```sh
make            # 产出 build/tidecli 与 build/tide_tests
make test       # 运行全部单元/损坏/4GB/fuzz 测试
```

无外部依赖，仅使用 POSIX（`pread`/`pwrite`/`dup`）。严格警告下零警告编译。

## 需求对应

| 需求 | 实现方式 |
|---|---|
| ① 保留读数与顺序；回绕 ≠ 重启 | 32B 定长记录含编号/时间/精度/原始整数读数；回绕用记录 `WRAP` 标志，重启用新 `install_cycle` + 片段 `FIRST_EPOCH`，两类独立事件 |
| ② 多设备混合 + 按设备/编号区间查询，周期不串 | 片段头携带 `(device_id, install_cycle)`；查询按三元组过滤，不同安装周期物理隔离 |
| ③ 片段独立校验 + 首个不可确认位置 + 后续片段可读 | 头/载荷/单记录三层 CRC32；损坏后逐字节魔数重同步；`first_bad_offset` 给出首个坏位置，之后完好片段照常读出 |
| ④ 完整/不完整同一口径 | 统一事件流：`RECORD / GAP / UNCONFIRMED / RESTART / WRAP`，与归档尾是否存在无关 |
| ⑤ 4GB 不全载入，额外内存 ≤32MB，坏输入有限终止 | 流式 `pread` + 128KiB 缓冲 + 8MiB 片段缓冲 + 有界索引；所有分配经硬上限 32MiB 记账；线性重同步保证 O(文件大小) 终止 |

## 命令行

```sh
# 由 CSV 建归档 (列: device,cycle,seq,modulus,time_ms,raw,precision,flags)
tidecli create out.arc readings.csv

# 校验并输出摘要 + 全事件流
tidecli verify out.arc

# 流式导出全部可确认记录/事件为 CSV
tidecli dump out.arc

# 跳查: 设备 100、安装周期 1、编号 0..500
tidecli query out.arc 100 1 0 500

# 跳查: 设备 100、任意安装周期、编号 0..500
tidecli query out.arc 100 * 0 500

tidecli devices out.arc      # 列出归档内设备
```

## 库 API（供调用端集成）

```c
#include "tide_archive.h"

tide_writer_t *w = tide_writer_open("a.arc", /*records_per_fragment=*/1024);
tide_writer_put(w, &rec);            // 同流精度矛盾返回 TIDE_ERR_CONFLICT
tide_writer_close(w);                // 不 close 掉电 => 不完整归档但可读

tide_reader_t *r = tide_reader_open("a.arc");
tide_reader_is_complete(r);          // 合法归档尾是否存在且自洽

tide_cursor_t *c = tide_cursor_open(r);   // 物理顺序事件流
tide_event_t ev;
while (tide_cursor_next(c, &ev) > 0) {    // 统一三分类口径
    switch (ev.kind) {
    case TIDE_EV_RECORD:      /* ev.record 可确认 */        break;
    case TIDE_EV_GAP:         /* 编号缺失间断 */            break;
    case TIDE_EV_UNCONFIRMED: /* ev.reason 损坏原因 */      break;
    case TIDE_EV_RESTART:     /* 设备重启 */                break;
    case TIDE_EV_WRAP:        /* 编号回绕 */                break;
    }
}

tide_cursor_t *q = tide_query_open(r, 100, /*cycle=*/1, 0, 500);
// 索引超 10 万条自动退化为带过滤的顺序扫描, 内存仍有界

tide_summary_t s;
tide_reader_summary(r, &s);  // first_bad_offset / 各类计数 / 内存峰值
```

## 内存预算

| 用途 | 上限 |
|---|---|
| 读缓冲 | 128 KiB |
| 单片段载荷缓冲 | 8 MiB |
| 片段索引 | 100,000 条 × 40 B ≈ 3.8 MiB（超限退化，不再增长） |
| 事件/状态表 | 动态但受同一 32 MiB 硬记账约束 |

所有库内分配走带 canary 的记账层，超过 `TIDE_MEMORY_LIMIT`(32 MiB)
直接返回 `TIDE_ERR_NOMEM`，`tide_memory_peak()` 可观测实测峰值。

## 损坏处理语义

- **缺尾**：归档标 INCOMPLETE，数据区记录全部仍可确认。
- **断在记录中间**：完整槽确认，残槽及之后报 `TRUNCATED_RECORD`，
  给出残槽起始偏移。
- **片段头损坏/错魔数**：该区域报 UNCONFIRMED，线性重同步到下一完好片段。
- **单记录 CRC 坏**：仅该槽隔离，相邻记录不受影响。
- **精度声明矛盾**：矛盾片段整体隔离，记录首个矛盾偏移。

详见 [docs/FORMAT.md](docs/FORMAT.md)。

## 测试覆盖

`tests/tide_tests.c` 共 15 组、3900+ 项断言，含往返保序、多设备周期隔离、
回绕/重启区分（含跨片段回绕、重复编号不误判）、各类损坏恢复、GAP 检测、
多流精度表增长、4GB 稀疏文件跳查、千轮随机破坏 fuzz、内存硬上限与垃圾文件
容错；`tests/tide_memtest.c` 单独验证记账分配器的 32MiB 硬上限。全部测试在
AddressSanitizer + UndefinedBehaviorSanitizer 下零诊断通过。
