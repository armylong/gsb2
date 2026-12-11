# 印刷线色标套准核对工具（C++ 核心 · Python 直调）

把多卷、多色版扫描里的 64×64 色标与校样逐候选比对，找出搜索范围内所有
“深浅符合比例最高”的位置；对重复印记造成的并列给出 **无法唯一定位**，
对遮挡/贴边导致有效像素不足的位置按规则判无效，没有任何有效位置时单独报告。
结果始终保留 **卷号 / 色版 / 色标编号**，直接交给下一班重查。

- 核心：C++17，位平面 + POPCNT + 精确有理比较 + 色标级多线程，暴露稳定 C ABI
  （`cpp/regcheck.h`），Python 用标准库 `ctypes` 直接调用，**不需要 pybind11/cmake**。
- 数据：全部为本地确定性合成数据（`tools/make_samples.py`、`tools/make_scale.py`）。
- 独立核对：`ref/numpy_ref.py` 是另一套最直白的 NumPy 全枚举实现，与 C++ 无共享逻辑。
- 实测（本机 Apple Silicon / clang 21 / Python 3.12 / numpy 2.5）：
  4 卷 × 3 版 × 8192×1024、累计 **7200 个 64×64 色标、每个 ±8 共 289 候选**，
  整轮（Python 读入图/失效掩码/校样 → 全部位置与计数回到 Python）
  **约 0.43 s（默认 8 线程）/ 0.68 s（单线程）**，门限 12 s；
  峰值 RSS **约 125 MiB**（`/usr/bin/time -l` 实测 130,711,552 字节），门限 256 MiB；
  7200/7200 与独立参考期望逐字段一致。

---

## 1. 核对口径（与题目逐条对应）

### 坐标与编码

- 预计坐标 `(x, y)` 是校样窗口**左上角**在当前读入方向图像中的像素坐标，
  x 向右、y 向下。候选 `(dx, dy)` 表示窗口左上角在 `(x+dx, y+dy)`，
  `dx, dy ∈ [-radius, radius]`（规模样片 radius=8）。
- 校样 `proof` 为 `uint8` 的 `H×W` 数组（本任务 W=H=64；C++ 当前支持宽 ≤ 64）：
  - `0`：该像素不核对（校样里其余位置）；
  - `1`：要求**深**；
  - `2`：要求**浅**。
- 扫描图为 `uint8` 灰度；按**该卷登记的分界值** `threshold` 二值化：
  `gray < threshold ⇒ 深`，否则（含恰好等于分界值）⇒ 浅。
- 失效掩码 `invalid` 为同尺寸 `uint8`，非 0 即失效（漏拍条带、接缝等）；
  超出图边的像素同样按失效处理。**失效/图外像素既不计入有效分母，也绝不当作浅色。**

### 每个候选的统计与裁决

对候选位置 c：

- `T`：校样待核对像素总数（所有候选相同）；
- `V`：落在图内且不在失效掩码上的待核对像素数（有效核对像素数）；
- `M`：其中扫描深浅与校样一致的像素数（深浅对上的像素数）；
- 符合比例 `r = M / V`（用 int64 交叉相乘做**精确**比较，不用浮点排序）。

规则：

1. 候选有效当且仅当 `4·V ≥ 3·T`（有效像素不足校样待核对像素的 3/4 → 该位置无效）；
2. 在所有有效候选中取 `M/V` 最大者；**比例严格相同的候选全部保留**
   （交叉相乘相等判定，不存在浮点 tie 误差）；
3. 最佳候选只有 1 个 → `unique`（唯一定位）；
4. 最佳候选 ≥ 2 个 → `ambiguous`（无法唯一定位，返回全部并列位置）；
5. 没有任何通过 3/4 门槛的候选 → `no_valid`（无有效位置）。

`ambiguous` 与 `no_valid` 是两种独立状态，不会与“有位置但比例低”混淆：
只要存在有效候选，就一定给出比例最高的位置及其计数（即使最高比例不高）。

### 镜像（从相反一边读入）

一卷反向读入时，图像、失效掩码、每张校样、预计坐标都按水平镜像给出。
包内 `mirror_job_to_paper()` / `run_manifest(normalize_mirror=True)` 会把四者
一起换回统一纸面方向：图像与掩码 `[:, ::-1]`、校样 `proof[:, ::-1]`、
`x_paper = W - x_read - proof_w`（y 不变），随后同一套核对。

不做归一化也可以直接核对反向数据；此时候选偏移满足
`dx_paper = -dx_read, dy_paper = dy_read`，`V/M` 等统计逐像素相同。
`tools/verify_samples.py` 对 `flip_roll` 的正/反两份数据同时验证了
“原始反向结果映射”和“归一化后直跑”两条路径与正向结果完全一致。

### 顺序无关

核对是无状态的：每个色标独立，C++ 调用只依赖本版图像/掩码与该批色标。
`tools/verify_order.py` 用四种调度跑同一批 7200 个色标并逐键比对：
清单顺序整批、12 个色版乱序、每版切成 7–41 的小块共 299 次调用、
R1/R2 两版小块跨卷交错 88 块——结果按 `(roll_id, plate, mark_id)` 完全相同。

---

## 2. 目录结构

```
repo/
├── cpp/
│   ├── regcheck.h          # 稳定 C ABI（rc_check_plate / rc_free_result_set ...）
│   ├── regcheck.cpp        # 位平面+POPCNT 核心、精确有理 tie、多线程
│   └── test_core.cpp       # C++ 内置单测（完美/并列/接缝/全遮/贴边/线程一致）
├── regcheck/               # Python 包（ctypes 绑定 + 数据加载 + 运行器 + CLI）
│   ├── native.py           # ctypes 结构签名、库查找、缺失时自动 make
│   ├── model.py            # Mark / Candidate / MarkReport 与状态常量
│   ├── dataset.py          # manifest 与 .u8 读取、rtl→paper 镜像归一化
│   ├── runner.py           # check_plate / run_manifest / JSONL/CSV 报告
│   └── cli.py              # python -m regcheck.cli run ...
├── ref/
│   └── numpy_ref.py        # 独立 NumPy 全枚举参考（核对 Oracle）
├── tools/
│   ├── synth_common.py     # 合成公共件（确定性 RNG、盖印、失效矩形、参考标注）
│   ├── make_samples.py     # 生成四组小样 samples/
│   ├── make_scale.py       # 生成 4 卷 7200 色标规模样片 data/scale/（约 226MB）
│   ├── verify_samples.py   # 小样 C++ vs NumPy 全候选 + 翻卷等价
│   ├── verify_scale.py     # 7200 全量期望比对 + 96 个分层 NumPy 复核
│   ├── verify_order.py     # 批次乱序/拆批/跨卷交错等价
│   ├── run_benchmark.py    # 12s / 256MiB 门限 + 全量正确性 + 报告产物
│   ├── verify_all.py       # 一键自检编排
│   └── scale_common.py     # 清单期望比对/覆盖统计/计时
├── scripts/build.sh        # 直接 clang++/g++ 编译共享库
├── samples/                # 已生成的四组小样（含 manifest 与期望）
├── data/scale/             # 已生成的规模样片（.gitignore 忽略，可脚本复现）
├── reports/                # 核验/基准结果与交接报告（运行后生成）
├── Makefile
├── requirements.txt
└── README.md
```

---

## 3. 构建与安装

仅需 C++17 编译器（macOS 自带 clang++ 或 Linux g++）和 Python 3.9+、numpy。

```sh
make lib                 # 生成 build/libregcheck.dylib（Linux 为 .so）
make test                # 编译并运行 C++ 单元测试（当前全部通过）
# 或：bash scripts/build.sh
pip install -r requirements.txt   # 仅 numpy
```

Python 包在仓库根目录下可直接 `import regcheck`；若找不到库，首次调用会
自动执行 `scripts/build.sh`。也可用环境变量 `REGCHECK_LIB=/path/to/libregcheck.dylib`
指定库位置，`REGCHECK_THREADS=N` 控制基准/运行线程数（C++ 默认取硬件并发并上限 8）。

---

## 4. Python 用法

### 4.1 跑一份 manifest（推荐，对应交接流程）

```python
from regcheck import run_manifest, write_report_bundle, summarize

reports, elapsed = run_manifest(
    "data/scale/manifest.json",
    normalize_mirror=True,   # rtl 卷自动镜像换回纸面方向
)
print(elapsed, summarize(reports))

paths = write_report_bundle(reports, "reports/scale", name="scale")
# reports/scale/scale_report.jsonl   每个色标一条，含全部并列候选与计数
# reports/scale/scale_candidates.csv 每个最佳候选一行（ambiguous 多行）
# reports/scale/scale_marks.csv      每个色标一行的交接表
# reports/scale/scale_summary.json   状态/tag 计数
```

`reports` 是 `MarkReport` 列表，每个候选是 `Candidate(dx, dy, valid, matches,
total_checked, ratio)`，全部可在 Python 端直接读取；结果按
`(roll_id, plate, mark_id)` 排序。

命令行：

```sh
python3 -m regcheck.cli run --manifest samples/seam_occlusion/manifest.json \
        --out reports/demo --name seam --progress
python3 -m regcheck.cli version
```

### 4.2 直接核对单个色版（图和校样在内存里）

```python
import numpy as np
from regcheck import check_plate, Mark

# image: uint8 (H, W) 灰度；invalid: uint8 (H, W)，None 表示无失效记录
proof = np.zeros((64, 64), np.uint8)   # 0 不核对 / 1 深 / 2 浅
proof[10:54, 10:54] = np.where((np.indices((44, 44)).sum(0) % 2) == 0, 1, 2)

marks = [Mark(mark_id=7, x=120, y=40, radius=8, proof=proof,
              plate=0, roll_id="R2")]
reports = check_plate(image, invalid, threshold=124, marks=marks)

r = reports[0]
print(r.status)                 # unique / ambiguous / no_valid
for c in r.candidates:          # 全部并列最佳位置
    print(c.dx, c.dy, c.valid, c.matches, c.ratio)
```

### 4.3 直接用 C ABI（其他语言/FFI 亦可）

`cpp/regcheck.h` 是纯 C 接口：填 `rc_mark_input` 数组（校样字节 0/1/2），
调 `rc_check_plate`，读 `rc_result_set`，最后 `rc_free_result_set`。
Python ctypes 绑定见 `regcheck/native.py`，结构体布局与头文件一致。

---

## 5. 样片与复现实验

### 5.1 四组小样（`samples/`，已生成）

| 目录 | 场景 | 关键预期（独立 NumPy 参考与 C++ 完全一致） |
| --- | --- | --- |
| `ghost_side_by_side/` | 重影并列 | 色标 1 两份平移 8 px 的条带副本，`ambiguous`，最佳恰为 `(0,0)` 与 `(8,0)`，各 V=M=2048；色标 2 干净对照唯一 `(2,-3)` |
| `edge_clip/` | 贴边截断 | 左/上/右三个印记分别在 `(-6,0)`、`(0,-5)`、`(6,0)` 唯一命中，且 `V<T`（图外列/行不计有效） |
| `seam_occlusion/` | 接缝/漏拍遮一部分 | 竖接缝遮 12 列、横漏拍条遮 12 行：均唯一命中 `(0,0)`、`M=V<T`；整窗失效色标 3 为 `no_valid`、候选为空 |
| `flip_roll/canonical/` 与 `flip_roll/mirrored/` | 翻卷 | 同一卷正/反两份；反向结果映射 `(dx,dy)→(-dx,dy)` 后与正向逐候选统计相等；归一化路径直跑也相等 |

每条 manifest 的 `marks[].expected` 是生成时由 NumPy 参考写入的期望；
`tools/verify_samples.py` 会**重新**跑独立参考并与 C++ 逐字段比对，还打印
每个色标的候选表。运行：

```sh
make samples          # 重新生成小样（确定性）
python3 tools/verify_samples.py
```

### 5.2 4 卷规模样片（`data/scale/`）

- 4 卷 `R1..R4`，阈值分别 `128 / 124 / 132 / 128`；每卷 3 版，
  每版 `8192×1024`；每版 600 个 `64×64` 色标（95×6 网格 570 + 四边贴边 30），
  全量 **7200**；每色标横纵 ±8（289 候选）。
- `R4` 是镜像卷（`orientation: "rtl"`，文件与坐标均镜像，`expected` 为纸面方向）。
- 场景保留（manifest `tag`/`injection`/`expected`，报告 `tag` 列可筛）：

| tag | 数量 | 期望状态 | 含义 |
| --- | --- | --- | --- |
| `clean` | 4993 | unique | 真实偏移 ±5 内的干净有效匹配，M=V=T |
| `duplicate` | 861 | ambiguous | 条带校样两份相距 8 px 的副本，两个并列最佳 |
| `occluded` | 522 | unique 但 `V<T` | 接缝/漏拍矩形遮约 10/64，剩余像素全对上 |
| `edge_left/right/top/bottom` | 96/96/84/84 | unique 但 `V<T` | 四边贴边截断 |
| `lost` | 464 | no_valid | 大失效区遮约 48/64，所有候选都不过 3/4 门槛 |

合计：`unique 5875 / ambiguous 861 / no_valid 464`；882 个色标带有
“可见像素少于 T”的遮挡/贴边统计。另每版在页边留白区放了整高接缝与整宽
漏拍条记录，不接触任何色标搜索窗。

```sh
make scale            # 生成 data/scale（约 23s、226MB；种子固定可逐字节复现）
python3 tools/run_benchmark.py     # 门限 + 7200 全量比对 + 出报告
python3 tools/verify_scale.py      # 全量期望比对 + 96 个分层 NumPy 复核
python3 tools/verify_order.py      # 顺序/拆批/交错等价
python3 tools/verify_all.py        # 以上全部 + 小样 + 基准，一键自检
```

最近一次机器上的实测结果保存在 `reports/benchmark.json`、
`reports/samples_verification.json`、`reports/scale_verification.json`、
`reports/order_verification.json`、`reports/verify_all.json`。

### 5.3 性能与内存是怎么做到的

- 整版只做一次二值化打包：扫描深位平面、有效位平面（横向 128 列零填充），
  约 100 MP 像素的打包是一次性顺序写；
- 校样按行打包成 `uint64` 深/浅/核对掩码（64 宽恰一字）；
- 每候选每行用非对齐 64 位取窗 + 3 次 `POPCNT` 完成 V/M 统计，
  7200×289×64 ≈ 1.33 亿行内层迭代，无逐像素 Python 封送；
- 色标间无共享可变状态，按块多线程（默认 ≤8）；
- Python 侧按“版”流式读入、处理完即释放；结果只有 7200 条小对象；
  不把 12 张 8MP 图同时驻留内存。

---

## 6. 给下一班的报告怎么读

`reports/scale/scale_marks.csv` 每个色标一行：

- `status=unique`：`best_offsets` 即相对预计位置的偏移，
  `best_valid/best_matches` 是有效/对上像素数，`best_ratio` 是符合比例；
- `status=ambiguous`：`best_offsets` 列出全部并列位置（如 `(0,0);(8,0)`），
  说明这一处需要人工/下一色版交叉确认，不能直接取第一个；
- `status=no_valid`：所有候选有效像素都不足 3/4（多为整段接缝/漏拍/严重贴边），
  需重扫或重查；
- 每行都带 `roll_id, plate, mark_id`，可直接定位到卷、色版和色标号。

`scale_candidates.csv` 把每个并列候选展开成一行（含精确计数与比例），
`scale_report.jsonl` 保留完整结构供其他系统读取。
