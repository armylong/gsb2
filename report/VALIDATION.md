# 验证记录 (VALIDATION)

本文件记录题目五项要求对应的可复现验证。所有命令均在仓库根目录
`tasks/71129/repo` 下、macOS + Homebrew Python 3.12.14 执行;
代码本身只依赖标准库, 系统 `/usr/bin/python3` (3.9.6) 亦可运行核心路径。

## 1. 单元/集成测试

命令:

```bash
python3 -m unittest discover -s tests
```

结果 (最终代码):

```
.......................................................................
Ran 39 tests in ~2.0s

OK
```

覆盖与题目要求的对应:

| 题目要求 | 测试 |
|---|---|
| 要求1 班次/全线率与时长 | `tests/test_curated.py::TestCuratedHandCalc` (D1=310s/86400s, N1=210s/82800s, 全线 520s/169200s=0.3073%, CI 与手工 V=12200 一致) |
| 要求2 覆盖一串相邻记录、双人分歧、不重复累计 | `tests/test_overlap_dispute.py` (两轮 q=0.75 单计一次; 同段双人分歧 100s 报警软标签 0.5→50s; 补报去重; `test_curated` 核对 disputes.csv 双方判定) |
| 要求3 千次模拟偏差/覆盖率 | `tests/test_mc_smoke.py` (60 次冒烟); 正式 1000 次见下节 |
| 要求4 未抽到工况识别、稀少/偏重不自动零、拆合并不变 | `tests/test_unsampled.py` (unsampled/not_observed/zero_false_evidence 状态与识别界/Wilson 正上界); `tests/test_invariance.py` (running/conditions 任意拆分 3/7 段、相邻合并、全行序 shuffle 后报告数值等价) |
| 要求5 百万/两万规模内存 | `python3 -m falseaudit bench` (见第 4 节) |
| 输入兼容性 | `tests/test_chinese_schema.py` (中文表头+中文判定)、`tests/test_cli.py` (子进程 demo/config/退出码/help)、`tests/test_timeutil.py`、`tests/test_intervals.py` |

## 2. 一千次已知真值模拟抽查 (要求 3 的硬性门槛)

命令:

```bash
python3 -m falseaudit mc --reps 1000 --seed 71129 --out report/mc_1000.json
```

退出码 0 (四个门槛全部 PASS)。逐次记录在 `report/mc_1000.json` 的
`records` 字段 (1000 条, 含每次真值/估计/区间覆盖/争议数/缺口单元格数)。

汇总 (取自 `report/mc_1000.json`):

```
误报时长率(主口径): 真值均值 2.979%  估计均值 2.995%  偏差 +0.016 pp
  门槛 |偏差| <= 0.5 pp ............ PASS (余量 0.484 pp)
  95% 区间覆盖率 93.9% ............ 门槛 [92%, 98%] PASS
  平均区间宽度 1.373 pp
报警误报率(辅助口径): 偏差 +0.093 pp; 覆盖率 94.2% ... 两项均 PASS
朴素等权复核报告率 30.83% vs 真实报警误报率 25.55%
  -> 偏重抽查 (异响工位 S02 p=0.35, 其余 0.10) 造成 +5.3 pp 虚高,
     q-HT 加权估计把它消掉 (偏差 +0.016/+0.093 pp)
平均每轮未覆盖工况单元格 13.6 个 (工具逐次显式列出, 不记零)
1000 次耗时 31.0 s (纯标准库 + SQLite)
```

场景设计 (`falseaudit/simulate.py::generate_world`, 固定种子可复现):

* 6 个班次 × 4 工位, 每班 8 小时; 15% 工位-班次含一次 60–600s 停机缝;
* 每运行段内切 3–7 个工况块: 正常 (时间权重 .75, 报警 10/h, 误报率 .06)、
  异响 (.18, 40/h, .30)、换型稀少 (.07, 6/h, .12);
* S02 为异响工位: 报警率 ×1.6, 各工况误报率抬高 (如异响 .30→.66);
  其主轮抽查几率 0.35, 其余工位 0.10 (偏重抽查);
* 每轮把相邻报警按 6 条一串成候选录像段, 按 p 独立 Bernoulli 抽段;
  40% 工位-班次加 p=0.12 的复检轮 (8 条一串), 产生跨轮重叠覆盖;
* 抽中段 30% (复检轮 50%) 安排第二名复核员; 千次验收中判定等于潜伏真值,
  以隔离检验抽样校正与区间覆盖率; 分歧账目由确定性小样/单测覆盖。

统计方法与区间校准的原型阶段曾用独立原型在 1000 次上比较过三种区间:
朴素原子方差覆盖率仅 81.9% (忽略段内聚集, 欠覆盖); 错误的簇 bootstrap
因每轮仅 2–7 个观测段而失真; 最终采用段簇 Horvitz–Thompson 方差
`V=Σ(1−π_i)C_i²` + 正态区间, 产品引擎复跑得到 93.9%/94.2% 的覆盖。

## 3. 手工精算小样 (要求 1、2、4 的可核对证据)

命令:

```bash
python3 -m falseaudit demo --out examples/demo
```

产物在 `examples/demo/` (`data/` 七张 CSV + `report/` 五件输出)。
关键数字可纸笔复核 (测试 `test_curated.py` 逐条断言):

```
T_line  = 3 工位 × 班次运行时长合计 = 169,200 s
F̂_line = A001 60/0.75=80 + A002 30·0.5/0.75=20
        + A003 120 + A004 60·0.5=30 + A006 60 + A009 60/0.5=120 + A010 90
        = 520 s
R̂_line = 520/169200 = 0.3073%; 簇方差 V=0.5·100²+0.5·120²=12200
SE=√12200/169200=0.0006528 -> 95%CI [0.1794%, 0.4353%]
D1: 310/86400=0.3588%; N1: 210/82800=0.2536%
争议: A002 (RV1:true/RV2:false, 30s, 跨 R1/R4) + A004 (RV3:false/RV4:true, 60s)
      = 2 条 / 90 s; disputes.csv 含双方判定与段 id
缺口: D1/S3/换型稀少 = not_observed (识别上界 40/3600=1.11%)
      N1/S3/正常工况 = unsampled (识别上界 50/25200=0.198%)
      N1/S2/正常工况 = not_observed (该格无报警, 界 0)
全线识别界: [(520)/169200, (520+50)/169200] = [0.3073%, 0.3369%]
```

## 4. 规模与常驻内存 (要求 5)

命令 (生成 + 子进程分析 + 子进程 rusage 测量):

```bash
python3 -m falseaudit bench --out tmp/bench
```

最近一次最终代码复测结果 (`tmp/bench/bench_result.json`; `tmp/` 已在 .gitignore;
多次复跑峰值在 90–94 MiB):

```
alarms 1,000,000 行 (alarms.csv 40 MB); segments 20,000; reviews 200,100;
rounds 200; running 200; conditions 600
数据生成 1.7 s; 分析子进程墙钟 15.7 s
分析进程峰值常驻内存 (RUSAGE_CHILDREN.ru_maxrss, macOS 单位字节 -> MiB): 91.5 MiB
memory_pass = true (预算 128 MiB)
```

QC 视角的独立测量 (对同一份数据直接跑 CLI, 最终代码):

```bash
/usr/bin/time -l python3 -m falseaudit analyze \
    --config tmp/bench/data/config.json --out tmp/bench/time_report_final
# 15.22 real
# 98,254,848  maximum resident set size        (= 93.7 MiB)
# 90,079,784  peak memory footprint              (= 85.9 MiB)
```

两次测量均低于 128 MiB (此前一轮调优后测量为 90.5 / 91.7 MiB, 差异属
正常进程间波动)。内存措施: 流式 csv 解析与批量插入; SQLite 临时库
落盘 + `cache_size=-4096` (4 MiB) + `temp_store=FILE`; 结果游标每批 5000 行;
Python 不持有全量报警/复核行; 三张核对 CSV 流式写出。

## 5. 复现实验的清理

```bash
# 生成的压测数据与报告都在 tmp/ (.gitignore 已忽略), 可直接删除
rm -rf tmp/
# 示例产物可重新生成
rm -rf examples/demo && python3 -m falseaudit demo --out examples/demo
# 千次验收结果重新生成 (约 31 s)
python3 -m falseaudit mc --reps 1000 --out report/mc_1000.json
# 全量测试
python3 -m unittest discover -s tests
```
