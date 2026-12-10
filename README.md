# wvpk — 本地波形包读写工具

纯 C11、无第三方依赖的多通道波形录制容器（WVPK）读写库与命令行工具。
面向记录器导出的本地大文件，解决三类实际问题：

- 分析员通常只读取中间几秒 —— 读取按绝对帧号范围查询，不加载整文件；
- 录制末尾缺字节 —— 未齐的一段不会被当成完整记录，只返回经
  magic + 双重 CRC 全部确认的记录，并明确上报不可读字节区间；
- 停录后恢复 —— 每段带绝对采样位置，空隙显式可见，不会被拼成连续信号。

## 目录结构

```
include/wvpk.h            库 API
src/wvpk.c                读写实现(定长缓冲, pread, 流式 CRC)
src/cli.c                 命令行工具
tests/wvpk_tests.c        库级测试(3.9 万项断言, 含 180 个切点的截断矩阵)
scripts/verify_wvpk.py    独立 Python 参考解析/校验器(不依赖 C 库)scripts/run_experiments.sh 可复现长录制实验(含内存测量与截断演示)
FORMAT.md                 容器格式规范
```

## 构建与测试

```bash
make            # 产出 build/wvpk 与 build/wvpk_tests
make test       # 单元测试
```

要求：C11 编译器（clang/gcc）、POSIX（`pread`/`pwrite`）、Python 3（仅
参考校验器需要，运行时用 `python3 -I` 隔离环境）。

## 命令行

```bash
# 生成确定性合成录制(可复现实验用; 也可通过库 API 写入真实数据)
wvpk gen rec.wvpk --rate 48000 --channels 4 --bytes 2300000000 \
      --block-frames 60000 --gap-frame 5000000 --gap-len 120000

wvpk info rec.wvpk [--json]              # 头信息、索引、损坏区间
wvpk check rec.wvpk                      # 全量 CRC 回放
wvpk read rec.wvpk --record 3 [--verify] # 读整条记录
wvpk read rec.wvpk --start-frame A --end-frame B [--verify] [--raw out.i16]
wvpk window rec.wvpk --start-sec 1.5 --end-sec 2.0 [--json]
wvpk window rec.wvpk --start-frame A --end-frame B
```

退出码：`0` 正常；`1` IO 错误；`2` 参数错误；`3` 文件含损坏/截断
（已确认的记录仍可正常使用，批处理应继续下一份）；`4` 数据比对失败。

## 库 API 速览

```c
wvpk_create / wvpk_write_record / wvpk_sync / wvpk_close;
wvpk_open;                               /* 流式扫描建索引, 损坏不致命 */
wvpk_get_info / wvpk_get_records / wvpk_get_damage / wvpk_channel_name;
wvpk_query / wvpk_query_time;            /* 段 + 空隙, 不拼接 */
wvpk_read_record / wvpk_read_segment / wvpk_read_channel;
```

设计约束见 `FORMAT.md`。关键内存特性：读取路径只有 64 KiB 定长弹跳
缓冲与每记录 40 字节的索引项，不按文件大小分配内存。

## 可复现实验

```bash
scripts/run_experiments.sh                 # 完整 >2 GiB 长录制实验
SMOKE=1 scripts/run_experiments.sh <目录>  # 几分钟内的小规模冒烟
```

完整实验产出 `longrun/results.txt`（目录已 gitignore，大文件不进仓库；
整理后的关键结果见 `RESULTS.md`），包含：

1. >2 GiB 录制的实际大小与记录数；
2. C 读取器全量 CRC 校验结果；
3. 独立 Python 实现的全量 CRC、抽样逐值复核；
4. 连续半秒时间窗的峰值 RSS（硬阈值 64 MiB，实测约 2 MiB 量级）；
5. C 与 Python 两个独立实现对同一时间窗的段/空隙/绝对位置逐字段比对；
6. 任意位置截断后只确认完整记录、damage 终点对齐切口的验证；
7. 批处理中混入损坏文件时，进程继续处理后续文件；
8. 跨相邻记录与停录空隙的时间窗查询。

## 需求对照

| 需求 | 实现与验证 |
|---|---|
| 通道顺序、采样值、绝对位置；整段/范围取数字节一致 | 记录内交错 int16 + 绝对 frame_index；`test_byte_identical` 用原始 `pread` 字节逐一比对 |
| 时间窗跨记录/空隙，不拼接位置不同的段 | `wvpk_query` 按帧号求交集，gap 显式返回；`test_gap_not_stitched` |
| 任意截断只返回完整记录并说明不可读范围，继续下一份 | magic + 双重 CRC 确认 + damage 列表 + 重新同步；`test_truncation`（180 个切点）、`test_mid_corruption`、实验第 6/7 节 |
| 重复开关、交叉多路查询，绝对位置一致 | 无游标 `pread` 设计；`test_reopen_interleaved` 四轮重开交叉读五通道 |
| ≥2 GiB 文件、半秒窗内存 ≤64 MiB、可复现 | 定长缓冲流式 IO；`scripts/run_experiments.sh` 实测峰值 RSS 并落盘结果 |
