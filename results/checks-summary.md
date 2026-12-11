# lathebatch 验收证据汇总

## 测试

- Release 套件：**14 passed / 0 failed / 14 total**
- ASan+UBSan 套件：**14 passed / 0 failed / 14 total**（无 AddressSanitizer / UndefinedBehaviorSanitizer 报告）

## 500 万读数基准（results/bench_5m.json）

- 负载：5,000,000 读数 = 200,000 版本 × 25 尺寸，10,000 零件
- 加载耗时：生成 0.089s，写入版本 5.002s，批量签收 33.613s，压缩 3.21s
- 落盘段大小：89,562,957 字节（压缩块编码）
- **重开 → 首个正确报告：330.04 ms （预算 10000 ms，pass=True，correct=True）**
- 重开后全库顺序核对：1.777s，verify_ok=True
- 核对后继续签收 200 条：首条 2.206 ms，p50 3.964 ms，p99 6.111 ms，max 8.313 ms；批量 2000 条单事务 0.322s
- 进程峰值 RSS：约 1687 MB；结果：**PASS**

## 独立 CLI 核对 5M 库

- `lathe_cli verify`：ok=True，versions=202200，signoffs=202200，windows=1，errors=[]

## 需求 1 叙事演示

- `lathe_cli demo` 全部 7 项绑定不变量自检通过（见 results/sample_demo.txt、sample_report_pass.json、sample_report_fail.json、sample_window.json）。

## 总判定

**ACCEPTANCE PASS**
