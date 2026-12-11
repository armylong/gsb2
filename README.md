# probe-calib — 三维测头标准件本地复核工具

车间重装三维测头后，用带若干基准平面的标准件重新对坐标。本工具是一个**零依赖 C++17 本地命令行复核程序**：

- 按装夹编号分组，同一次装夹的多批读数合并处理，每次装夹单独出报告；
- 自动剔除亮边反射产生的成串远距误点（确定性 RANSAC 共识 + MAD 门限 + 联合最小二乘）；
- 输出校准后的位置与朝向、各基准面有效点数与点到基准面的偏差统计；
- 给出**指定方向**上位置分量与绕该轴转角的 95% 不确定范围；
- 对只扫到一两个面、或几个面近乎平行的情况，明确标出**无法确定**的运动方向，并让薄弱方向的不确定度反映真实几何精度；
- 支持每批读数不同的单位（米/毫米）、坐标轴置换/反向、以及十亿毫米量级的坐标原点；
- 结果与批次拆分、到达顺序无关；150 万读数 / 12 批 / 4 装夹一轮处理，峰值内存约 56 MiB。

## 1. 构建

需要 clang++ 或 g++（支持 C++17），无需任何第三方库：

```bash
make            # 产物 build/probe_calib
# 或： cmake -S . -B build-cmake && cmake --build build-cmake -j
```

自检与端到端验证（生成全部测试数据，约 10 秒）：

```bash
make selftest          # 内置 160 组精度压力 + 300 次覆盖蒙特卡洛 + 几何/坐标/乱序检查
bash tests/run_all.sh  # 干净构建 + selftest + tests/validate.py（覆盖题目全部 6 条要求）
python3 tests/validate.py
```

## 2. 快速上手

仓库自带一个确定性的小样例（3 个正交面、240 点、每面 12 个同侧误点）：

```bash
./build/probe_calib analyze examples/simple/job.json
```

`examples/simple/job.json` 内用相对路径引用 `readings.jsonl`，直接运行即可在屏幕上看到中文文本报告；加 `--json-out report.json` 同时写出机器可读报告。样例真值见 `examples/simple/truth.json`，校准误差约 0.004 mm / 0.001°。

## 3. 输入格式

输入由一个任务文件（JSON）和若干读数文件（JSONL/NDJSON，每行一条记录；也接受小型 JSON 数组文件）组成。命令行：

```
probe_calib analyze <job.json> [读数1.jsonl 读数2.jsonl ...]
                   [--json-out report.json] [--text-out report.txt]
                   [--format text|json] [--quiet]
probe_calib selftest [--runs N] [--seed S]
```

命令行传入的读数文件与 job 里的 `reading_files`（相对于 job 文件所在目录）合并；大批量请用 JSONL 分片（即“分批上传”），程序流式逐行读取，不把全部原始文本驻留内存。

### 3.1 job.json 字段

```json
{
  "format": "probe-calib-job/1",
  "standard": {
    "planes": [
      {"id": "PX", "name": "X基准面",
       "point": [-60.0, 0.0, 0.0], "normal": [1.0, 0.0, 0.0]},
      {"id": "PZ", "name": "Z基准面",
       "point": [0.0, 0.0, -20.0], "normal": [0.0, 0.0, 1.0]}
    ]
  },
  "initial_pose": {
    "position": [1.0, 2.0, 3.0],
    "orientation": {"kind": "matrix", "value": [9 个数，行优先 3x3]},
    "coordinate": {"unit": "mm", "axes": [[1,0,0],[0,1,0],[0,0,1]], "origin": [0,0,0]}
  },
  "directions": [
    {"name": "X", "vector": [1, 0, 0]},
    {"name": "绕法线", "axis": [0, 0, 1]}
  ],
  "coordinates": {
    "B_meters": {"unit": "m",
                 "axes": [[0,0,1],[1,0,0],[0,1,0]],
                 "origin": [1.234e9, -7.89e8, 4.56e8]}
  },
  "fixtures": {
    "J-A": {
      "initial_pose": { "position": [...], "orientation": {"kind": "rotvec_deg", "value": [0,0,0]} },
      "directions": [ {"name": "自定义方向", "vector": [1,1,0]} ]
    }
  },
  "reading_files": ["batches/b1.jsonl", "batches/b2.jsonl"]
}
```

- `standard.planes`：标准件各基准面在**标准件坐标**下的方程 `normal·x = normal·point`（`point` 是面上任意一点，`normal` 会被归一化，朝向按输入符号使用）。至少一个面。
- `initial_pose`：测头初始位姿，约定 `q = R·p + t`，把（坐标归一化后的）读数坐标映射到标准件坐标；`position` 单位 mm。`orientation.kind` 支持：
  - `matrix`（默认，`value` 为行优先 9 数）；
  - `rotvec_deg` / `rotvec_rad`（旋转向量，即轴角，向量方向为轴、模为角）；
  - `euler_xyz_deg`（内在 X→Y→Z）；
  - `quat_xyzw`。
- `directions`：要评估 95% 范围的方向（标准件坐标下的单位向量；每项同时给“该轴位置分量”和“绕该轴转角”两个结果）。缺省为 X/Y/Z 三轴。程序还会自动加入每个面的法线方向、以及每两个不平行面的交线方向（带 `plane-normal:<id>`、`intersection:<idA>|<idB>` 标签）。
- `coordinates`：按**批次号**声明该批原始读数的坐标表示；查找键还支持 `"<装夹>|<批次>"`。未声明的批次按 `{unit:"mm", axes:单位阵, origin:0}` 处理。
- `fixtures.<装夹编号>`：可选的每装夹初始位姿/方向覆盖（一轮多装夹时使用，见 `tests/validate.py` 的大规模场景）。

### 3.2 批次坐标归一化（对应要求 4）

每个批次的原始读数 `r=(x,y,z)` 先按其 `coordinate` 描述还原到统一的工作坐标（即 `initial_pose` 所在坐标，单位 mm）：

```
m = axes · ( unitScale · r ) + origin
```

- `unit`：`"mm"`→1，`"m"`→1000；也可直接给数字（每原始单位合多少 mm）。
- `axes`：3×3 正交矩阵，通常是带符号的坐标轴置换；也接受 `"zyx"` 这类三字符置换串（第 i 个规范分量取原始第 i 个轴）或 `"x,-y,z"` 带符号写法。
- `origin`：加到规范坐标上的平移（mm）。十亿毫米级的原点偏移直接以 double 参与运算，求解器内部再做质心中心化，避免大数相消影响秩与协方差。
- `initial_pose.coordinate`（内联）或 `initial_pose.coordinate_ref`（引用 `coordinates` 中的键）表示**初始位姿本身**也用该批次坐标表示；位置按同一点变换转换，朝向按 `R_c = R_raw · Aᵀ` 共轭转换。

### 3.3 读数记录（JSONL 每行一条）

```json
{"fixture": "J-001", "batch": "B3", "plane": "PX", "x": 12.3, "y": -4.5, "z": 78.0}
```

也接受 `{"fixture_id":..., "batch_id":..., "plane_id":..., "p":[x,y,z]}` 等别名（`fixture/setup/装夹编号`、`batch/批次`、`plane/datum/基准面编号` 等均识别）。`fixture` 缺省归到 `_default`，`batch` 缺省 `_`。同一装夹可拆成任意多文件/多批，按 `(装夹, 基准面)` 汇总，与到达顺序无关。

## 4. 报告内容

文本报告直接打印到 stdout；JSON 报告（`--json-out`）结构稳定，便于下游系统消费。每个装夹包含：

- `status`：`ok`（几何秩 6）/ `partial`（秩 3–5，存在不可确定方向）/ `insufficient`（有效几何不足）；
- `calibrated_pose`：`position_mm`、`rotation_matrix_rowmajor`、`rotation_vector_deg`、`euler_intrinsic_xyz_deg`、`quaternion_xyzw`，均为 `q = R p + t` 约定；
- `planes[]`：每个基准面的 `total_points / valid_points / rejected_points / valid_fraction`，以及校准后有效点到给定基准面的 `mean_signed_mm / rms_mm / max_abs_mm / robust_sigma_mm`，还有拟合面在读数坐标系下的法向、偏移与面内展开半径；
- `uncertainty_95`：
  - `sigma_mm`（联合最小二乘残差标准差，自由度 `有效点数-秩`）、`rank`、`dof`、Student-t 97.5% 分位数乘子；
  - `directions[]`：每个指定/自动方向的 `kind=position|rotation`、`determinable`、`half_range_mm`（或 `half_range_deg`）、区间 `interval_*`、标签与不可确定原因；
  - `undetermined_motions[]`：由法方程零空间基直接给出的无法确定平移/转轴方向；
- `warnings[]`：有效点比例低于 0.80、展开过小、几何秩不足、缺面等。

不确定度按联合雅可比 `JᵀJ` 的秩揭示伪逆计算协方差 `σ²(JᵀJ)⁺`，在报告位姿的左扰动约定下给出；近并行面的弱特征值会自然产生大区间，精确退化方向则标为 `null`/无法确定，而不是给出虚假的小误差。

## 5. 算法概要

1. **归一化与分组**：流式解析 JSONL，按批次坐标描述变换到统一 mm 坐标，按装夹/面紧凑存储（double，每点 24 字节）。
2. **每面稳健拟合**：以初始朝向变换出的参考法向作符号锚定；先做**确定性 RANSAC 共识**（10 个等间隔结构化三元组 + 180 个固定种子三元组，0.25 mm 共识带；有效点 ≤0.05 mm、误点 ≥1 mm 的口径下可干净分离），再以 MAD 稳健尺度做 4.5σ 门限与加权/普通 PCA 迭代求精，得到有效点掩码、稳健 σ 与展开度。全过程无随机抽样依赖运行顺序。
3. **联合位姿校准**：以输入初始位姿为初值，对所有面的有效点最小化 `Σ (n_j·(Rp+t) − d_j)²`；6 维参数 `[Δt; θ]` 采用左旋转扰动 `R←exp(θ)R`，雅可比行 `[n | (R(p−c))×n]`（内部质心中心化 `c`）；6×6 对称矩阵 Jacobi 特征分解做秩揭示求解，带回溯线搜索与 LM 阻尼兜底。
4. **不确定度与可确定方向**：在报告位姿约定下构造 Fisher 矩阵 `H_o = T⁻ᵀ H_s T⁻¹`，相对特征值 cutoff `1e-11` 定秩；协方差与 Student-t 区间逐方向计算；方向在零空间有分量即判不可确定。
5. **确定性与内存**：归约只依赖点集合（与分批/顺序无关）；不物化雅可比矩阵，正规方程单次遍历累加；点存储之外只有每面 O(N) 的残差/掩码临时数组。

## 6. 需求与验证证据

`tests/validate.py`（纯标准库，自动调用构建好的 CLI）与 `src/selftest.cpp`（`probe_calib selftest`）把题目六条要求全部变成可重复断言。最近一次完整运行（Apple clang 21 / macOS arm64）：

| 要求 | 验证方式 | 实测结果 |
|---|---|---|
| 2 三垂直面+同侧误点+边界初值 | C++ 160 组随机压力（含恰好 10 mm/3°、±0.045 有界噪声、边缘成簇误点）+ Python 专用样例与 6 组端到端 | C++ 最差 0.019 mm / 0.0053°；Python 专用样例 0.0083 mm / 0.0024°；每面有效点与生成内点数完全一致（340/340） |
| 3 单面/两面/近平行 | 秩与方向标志断言；4°/3° 近并行面弱方向比值 | 单面秩 3（沿面滑动、绕法线转动标不可确定）；两面秩 5（交线位移不可确定，带 intersection 标签）；近并行秩 6，弱 X 半宽为强 Z 的 ~20×、弱绕 Z 转角为绕 X 的 ~21× |
| 4 坐标表示差异 | 同一物理读数编码为：1e9 mm 原点 mm、米+循环轴置换+大原点（含初始位姿同步编码）、带符号轴置换 | 还原后位姿差 ≤ 9e-9 mm、朝向差 0；各面有效点数与可确定方向完全一致（门槛 0.005 mm / 0.002°） |
| 5 分批/乱序 + 覆盖 | 6 批→3 批重分+打乱→单文件全打乱；200 次已知真值 CLI 重复标定 | 三种分区位姿漂移 ~2e-14 mm、计数/标志一致；200 次中六方向 95% 区间覆盖率 93.5%–98.0%（要求 90%–98%）；C++ 内置 300 次蒙特卡洛在多个种子下覆盖率 91.7%–97.2% |
| 6 规模与内存 | 1,500,000 条、12 个分片、4 装夹（3 面×2、1 面、2 面） | 生成 4.9 s、分析 1.5 s；`/usr/bin/time -l` 峰值 RSS **56.2 MiB**（限 128 MiB）；J3a/J3b 误差 8e-5 mm / 4e-5°；J1 秩 3、J2 秩 5 的不可确定方向在规模下仍正确 |
| 工程质量 | 干净 Make/CMake 构建零警告；ASan+UBSan 跑 2556 项自检与 150 万点 CLI | 0 条 sanitizer 报告、0 失败 |

复现：

```bash
bash tests/run_all.sh        # 一键：构建 + C++ 自检 + Python 端到端（约 15 秒）
```

生成的全部中间数据与报告在 `tmp/validate/`（已被 .gitignore 忽略），可直接查看 `tmp/validate/large/report.json`、`tmp/validate/req2/report.json` 等。

## 7. 目录

```
src/
  json.hpp      零依赖 JSON DOM 解析/序列化
  math3d.hpp    Vec3/Mat3、旋转/四元数/欧拉、Jacobi 特征、Student-t 分位、RNG
  engine.hpp/.cpp  配置解析、流式入库与坐标归一化、稳健平面拟合、联合校准、秩/不确定度
  report.hpp/.cpp JSON 报告与中文文本报告
  selftest.hpp/.cpp  内置自检（精度压力/覆盖/几何/坐标/乱序）
  main.cpp      CLI（analyze / selftest）
tests/
  validate.py   六条要求的端到端验证与数据生成（纯标准库）
  run_all.sh    一键构建与验证
examples/simple/  确定性快速样例（job.json + readings.jsonl + truth.json）
Makefile / CMakeLists.txt
```

## 8. 适用边界

- 模型假设读数已带正确的基准面编号与装夹编号，且同一装夹的各批坐标可通过各自的 `coordinates` 描述归一到同一工作坐标；
- 稳健门限针对题设口径（有效点偏差约 0.05 mm 内、误点偏离真面 1 mm 以上、每面有效点占多数）；极端噪声或有效点不足时程序会降低秩/报 `insufficient` 并保留输入初始位姿，而不会输出虚假的高精度结论；
- 不确定度是局部线性化 + 稳健内点协方差口径，覆盖验证见第 6 节；它刻画测量噪声与几何构型，不包含基准面本身的标定误差。
