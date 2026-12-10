# 长录制实验结果

本报告由 `scripts/run_experiments.sh` 的实际运行输出整理，完整逐行日志在
运行目录的 `results.txt`（大文件目录已在 `.gitignore`，不进仓库）。
复现命令：

```bash
make
scripts/run_experiments.sh          # 完整实验, 生成约 2.3 GiB 录制
SMOKE=1 scripts/run_experiments.sh  # 小规模冒烟, 数秒完成
```

## 运行环境

- macOS (Darwin arm64)，clang (C11)，Python 3.12（参考校验器，`python3 -I`）
- 合成数据为确定性公式生成（见 `src/cli.c` 的 `synth_sample`，Python 侧
  `scripts/verify_wvpk.py` 同公式独立实现，已逐值交叉验证）

## 1. 录制规模

| 指标 | 实测值 |
|---|---|
| 文件大小 | 2,299,852,592 字节（2.141 GiB，大于 2 GiB） |
| 采样率 / 通道 | 48000 Hz / 4 通道，int16 交错 |
| 确认记录数 | 4791 |
| 总帧数 | 287,460,000 |
| 注入停录空隙 | 绝对帧 [5040000, 5160000)，120000 帧 |

## 2. 正确性（双独立实现）

- C 读取器全量回放 4791 条记录的负载 CRC 与尾部冗余 CRC：全部通过，
  `damage ranges=0`。
- Python 参考实现（不依赖 C 库，独立解析格式并使用 `zlib.crc32`）：
  全量 CRC 通过；对 282 条记录逐值复核，`value_mismatches=0`。
- 同一半秒时间窗 `[5030000, 5054000)`，C 与 Python 各自独立查询，
  段的帧号、帧数、payload 偏移、字节数与空隙范围逐字段比对：
  `cli-json cross-check: OK`。

## 3. 内存（需求硬指标：半秒窗 ≤ 64 MiB）

由 `/usr/bin/time -l` 实测峰值 RSS：

| 操作 | 峰值 RSS |
|---|---|
| 读取连续半秒窗（24000 帧，跨一条记录边界与停录空隙） | **2,080,768 字节 ≈ 1.98 MiB** |
| 全文件 2.3 GiB 校验（4791 条记录） | 2,572,288 字节 ≈ 2.45 MiB |

远低于 64 MiB 预算，且与文件大小无关：读取路径只有 64 KiB 定长
弹跳缓冲与每条记录 40 字节的索引项，不缓存任何样本。

半秒窗查询输出（段 + 空隙，段保留绝对帧号，未被拼接）：

```json
{
  "start_frame": 5030000,
  "end_frame": 5054000,
  "segments": [
    {"frame": 5030000, "n_frames": 10000, "record": 83,
     "payload_offset": 40243136, "byte_length": 80000}
  ],
  "gaps": [
    {"start_frame": 5040000, "end_frame": 5054000,
     "reason": "recording gap (no confirmed samples)"}
  ]
}
```

## 4. 截断与容错

- 在 1,000,000 / 2,000,000 / 999,999,837 字节处截断：均只确认完整落在
  切口之前的记录（分别 2 / 4 / 2083 条），damage 区间终点精确对齐切口，
  已确认记录仍可正常查询与逐值读取。
- 末尾仅缺 37 字节：确认 4790/4791 条记录，上报 1 个 damage，残段未被
  当成完整记录。
- 单元测试 `test_truncation` 覆盖 180 个切点（百分位边界 + 随机点，
  含记录头中、负载中、CRC 中），`test_mid_corruption` 覆盖记录中间字节
  翻转后的 CRC 拒绝、重新同步与后续记录继续可读。
- 批处理依次处理 好文件 / 损坏文件 / 好文件：损坏文件返回退出码 3，
  进程继续，三份文件全部处理完毕。

## 5. 单元测试

`make test`：39102 项断言，0 失败。另以
`-fsanitize=address,undefined` 构建运行，无任何消毒器报告（macOS 下
ASan 不支持泄漏检测，故禁用 `detect_leaks`）。
