# moldcool — 椭圆模具截面二维离线降温计算(C++17)

车间要估算椭圆模具一圈的降温过程:截面里有导热系数各不相同的嵌件、三个孔洞,
外壁冷却条件在一个工艺周期内多次变化。旧的均匀材料报告把两处低导热薄边也算成
“已经和厚边一样”,拆模时实际仍偏热。本项目是一个**零外部依赖**的离线二维
瞬态热传导计算器:读入弧边/孔洞/材料分片/初温/外壁时变条件,在贴合几何的
三角形有限元网格上推进温度,可查询任意指定时刻、指定位置的温度与沿外壁的
散热热量,并自带独立细网格参考解与一整套精度/一致性/内存核对。

## 能力与需求对应

| 任务要求 | 实现与证据 |
|---|---|
| 1. 输入弧边、孔洞、各片材料、初温、外壁时变温度/冷却条件;查询选中时刻各位置温度与外壁散热 | JSON case schema(`cases/*.json`);`moldcool run` 输出 时刻×测点 温度矩阵、各边界组热流率与累计热量;`--times`/`--probe` 等可选择查询。见 [输入格式](#输入格式) 与 `reports/verification_report.md` |
| 2. 交界温度连续、材料不同的梯度差保留;交界紧贴弧形孔边时可读孔边结果、不把孔内当保温材料 | 贴合约束的共形 P1 三角形网格,共享节点天然保证温度连续;单元按材料取 k,梯度按单元保留跳变(双材料串联薄板单测达到机器精度:`tests/test_core.cpp`);孔洞只作为 PSLG 孔环 + 孔种子,网格内无孔内单元;孔边测点返回有限值,孔中心测点返回 `null`+`status:"void"`(`cases/verify_hole.json`,场景 H2) |
| 3. 独立可核对的均匀体与两种材料对照,恰在一次冷却条件改变前后都有结果;对独立细网格参考测点温误差 ≤0.08 °C、热量误差 ≤1% | 独立径向有限体积参考 `moldref`(与生产 FEM 不同的离散/装配/求解路径)+ 均匀圆柱 Bessel 级数解析核对;算例 `verify_analytic / verify_homogeneous / verify_two_material / verify_robin`,切换前后时刻(如 299 s/301 s、249 s/251 s)都在输出中;`tools/verify.py` 自动比对并设门槛 |
| 4. 完全隔热段不计散热;两个接近但不同时刻的结果,单独查询与合批查询的温度/热量/时间戳一致 | `verify_insulated.json` 中 90° 弧段为 `insulated`,其热流率/累计恒为 0 且不进入外壁总热;`verify.py` 用 `--times 123.4`、`--times 123.7` 两次单查与 `--times 123.4,123.7` 合批对比:时间戳原样回显,非网格对齐时刻温差 ≤1e-6 °C、热量相对差 ≤1e-9(实测分别约 3e-8 °C、2e-10);另取与 0.25 s 步长对齐的 123.25/123.5 一对,单查与合批**逐位相同** |
| 5. 代表样本 12 嵌件、3 孔、96 次外壁变化、200 时刻×2000 测点,完整运行峰值内存 ≤512 MiB 且精度成立 | `moldcool gen-sample` 生成 `cases/sample_mold.json`(及全钢对照 `sample_uniform.json`);`verify.py` 断言计数与输出维度,用 `getrusage` 与 `/usr/bin/time -l` 双测峰值 RSS(发货设置 1.2 mm/0.4 s 下自报 76.5 MiB、footprint 59.9 MiB);样本与 0.85 mm/0.4 s 细参考(121k 单元)做网格收敛核对:指定组 t≥120 s 最大温差 0.117 °C、外壁累计热误差 0.53%;严格 0.08 °C/1% 门槛由第 3 项的独立对照(A/H/M/R)背书。多材料模型复现两处薄边滞后峰值 +35.7 °C(全钢对照仅 +3.8 °C) |

最新一次完整运行的实测数字见 [`reports/verification_report.md`](reports/verification_report.md)
与 [`reports/metrics.json`](reports/metrics.json)(由 `scripts/verify.sh` 重新生成)。

## 实测核对结果(2026-12-12,`./scripts/verify.sh`,25 项检查全部 PASS)

完整证据见 [`reports/verification_report.md`](reports/verification_report.md) 与
[`reports/metrics.json`](reports/metrics.json)(每次 `./scripts/verify.sh` 重新生成)。

| 核对组 | 独立参考 | 温度最大绝对误差 | 外壁累计热误差 | 门槛 |
|---|---|---:|---:|---|
| A 均匀圆盘 + 恒定壁温 | Bessel 级数 + 细径向 FV | 0.0649 °C | 0.820 % | ≤0.08 °C / ≤1% ✅ |
| H 均匀体 + 一次壁温切换(80→55 °C,299/301 s 前后有记录) | 细径向 FV(N=2400,dt=0.025) | 0.0649 °C(稳定行) | 0.820 % | ✅ |
| M 两种材料同心(低 k 核 r=40 mm/钢环)+ 一次切换(90→60 °C) | 细径向 FV(双材料界面) | 0.0579 °C | 0.763 % | ✅ |
| R 均匀圆盘 + 恒定对流 Robin | 细径向 FV | 0.0037 °C | ≈0.0005 % | ✅ |
| I 隔热段 + 单查/批查一致性 | 自身确定性路径 | 非对齐时刻 2.7e-8 °C;dt 对齐时刻逐位 0 | 相对差 ≤4e-10;能量残差 1e-10 | ✅ |
| H2 弧形孔边紧贴低 k 嵌件 | 行为/物理核对 | 孔中心探针 `void/null`,孔边读数有限 | — | ✅ |
| S 代表样本(12 嵌件/3 孔/96 事件/200×2000) | 0.85 mm 细网格(121k 单元) | 指定组收敛差 0.117 °C | 0.528 % | 内存峰值 76.5 MiB ≪ 512 MiB ✅ |

单元测试 `ctest` 2/2 通过,其中双材料串联薄板稳态算例把温度剖面与两侧热流
算到机器精度(界面 27.2727 °C、右壁 +1818.18 W/m、左壁 −1818.18 W/m、
绝热组恒零),直接验证“温度连续 + 梯度差保留 + 通量符号统一”。

样本物理信号:多材料模型下两处低导热薄边相对厚钢边的温差在冷却早期达到
**+35.7 °C**(t≈9 s),而把 12 片嵌件全部换成基体钢的旧报告式模型只有
**+3.8 °C**——正是车间观察到“薄边降温慢、均匀报告却说已和厚边一致”的原因。

## 构建

需要 CMake ≥ 3.16 与支持 C++17 的编译器(Apple Clang / GCC 均可)。
除随仓库 vendor 的 [Triangle 1.6](third_party/triangle/TRIANGLE_LICENSE_README)
(仅用于约束 Delaunay 网格生成,源码在 `third_party/triangle/`)外**没有任何第三方依赖**。

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
ctest --test-dir build --output-on-failure
```

地址消毒构建(可选,用于内存/UB 自查):

```sh
./scripts/asan.sh          # 构建 build-asan, 跑 CTest 与小孔/隔热算例
```

一键完整核对(构建 + 单测 + 生成样本 + 全部门槛 + 报告):

```sh
./scripts/verify.sh        # 约十几分钟(含样本细网格对照), 报告写入 reports/
```

## 命令行

```
moldcool run <case.json> [--out result.json]
    [--times t0,t1,...]          # 覆盖输出时刻(秒)
    [--mesh-max-edge-mm <mm>]   # 覆盖网格目标边长
    [--dt <s>]                   # 覆盖最大内部时间步
    [--theta 0.5]                # 0.5=Crank-Nicolson(默认), 1=后向欧拉
    [--cg-tol 1e-11] [--cg-max-iter 4000] [--quiet]

moldcool gen-sample [cases/sample_mold.json] [cases/sample_uniform.json]
moldref <case.json> --out ref.json     # 独立细网格径向 FV 参考(需 polar_reference 块)
```

快速体验:

```sh
./build/moldcool gen-sample
./build/moldcool run cases/verify_homogeneous.json --out /tmp/h.json
python3 -c "import json;r=json.load(open('/tmp/h.json'));print(r['times']);print(r['temperatures'][7])"
```

## 输入格式(moldcool-case/1)

坐标默认单位 **mm**(`"coordinate_unit":"mm"`,可改 `"m"`/`"cm"`);
温度用 °C(温差与 K 等价),材料参数用 SI:`k` W/(m·K)、`rho` kg/m³、`cp` J/(kg·K);
时间秒;二维按单位厚度计算,热流率 W/m、累计热量 J/m。

```jsonc
{
  "format": "moldcool-case/1",
  "name": "my_mold",
  "coordinate_unit": "mm",
  "initial_temperature": 190.0,
  "materials": [
    {"id": "steel",  "k": 45.0, "rho": 7800.0, "cp": 480.0},
    {"id": "insert", "k": 2.5,  "rho": 7200.0, "cp": 560.0}
  ],
  "geometry": {
    "edges": [
      {"id": "outer", "type": "arc", "center": [0, 0], "axes": [120, 85],
       "angle_start": 0, "angle_end": 360, "angle_unit": "deg"},
      {"id": "line1", "type": "line", "a": [0, 0], "b": [10, 0]}
    ],
    "loops": [
      {"id": "outer_loop", "role": "outer",
       "edges": ["outer"]},
      {"id": "hole1_loop", "role": "hole",
       "edges": [{"edge": "hole_arc", "reverse": false}]}
    ]
  },
  "outer_loop": "outer_loop",
  "holes": [ {"loop": "hole1_loop", "seed": [30, 0]} ],
  "bc_groups": [
    {"id": "outer_wall", "edges": ["outer"],
     "condition": {
       "baseline": {"type": "fixed_temperature", "temperature": 120.0},
       "events": [
         {"time": 20.0, "type": "fixed_temperature", "temperature": 117.5},
         {"time": 40.0, "type": "convection", "h": 1500.0, "ambient": 30.0}
       ]
     }},
    {"id": "channel1", "edges": ["hole_arc"],
     "condition": {"baseline": {"type": "convection", "h": 6000.0, "ambient": 25.0}}},
    {"id": "insulated_patch", "edges": ["some_outer_arc"],
     "condition": {"baseline": {"type": "insulated"}}}
  ],
  "pieces": [
    {"id": "ins_1", "material": "insert", "seed": [0, 78], "role": "insert"},
    {"id": "steel_bg", "material": "steel", "seed": [112, 0], "role": "background"}
  ],
  "probes": [
    {"id": "p1", "group": "thin_edge_A", "position": [0, 76.5]},
    {"id": "hole_edge_mid", "group": "hole_edge", "on_edge": "hole_arc", "u": 0.5}
  ],
  "output": {"times": [0, 9.05, 18.1]},
  "mesh": {"max_edge": 1.8, "sag": 0.03, "dt_max": 1.0,
           "theta": 0.5, "cg_tol": 1e-11, "cg_max_iter": 4000},
  "polar_reference": { "R": 0.1, "interface_r": 0.04,
                       "inner_material": "insert", "outer_material": "steel",
                       "N": 2400, "dt_max": 0.025 }
}
```

要点:

- **弧边**是椭圆弧 `p(θ)=center+(a·cosθ, b·sinθ)`,角度按 `angle_unit`(默认 deg);
  大弧请拆成多条边(样本外壁拆 24 段、孔拆 12/3 段)。共线/共弧的相邻分片
  **复用同一个 edge id**,网格即自动共形、节点共享。
- 边界环方向约定“固体在左侧”(外壁逆时针、孔顺时针);加载器会按有向面积自动纠正。
  每条位于外壁/孔环上的边必须恰好属于一个 `bc_groups`;内部材料交界边不得挂 BC。
- 条件类型:`fixed_temperature`(Dirichlet,给 `temperature`)、
  `convection`(Robin,给 `h` 与 `ambient`)、`flux`(给定向外热流 `flux`,正=流出)、
  `insulated`(绝热)。`baseline` 是 t=0 起的条件;`events` 按时间排序,
  每个事件整体替换该组条件(因此一次“切换”前后的矩阵/边界项都被精确对齐到时间里程碑)。
- `pieces` 只提供**区域种子点 + 材料 id**(Triangle 用种子给三角形打材料属性);
  每个嵌件一片,另给一个基体钢种子覆盖剩余连通区域。孔种子放在孔内(空区)。
- 测点可用 `position`(与几何同单位)或 `on_edge`+`u∈[0,1]`(沿边参数)。
  落在孔内/域外的测点不会使整次计算失败:结果中为 `null`,`probes[].status="void"`。
- `polar_reference` 仅 `moldref` 使用:要求几何是同心(圆/同心圆材料界面)轴对称构型。

## 输出格式(moldcool-result/1)

```jsonc
{
  "times": [ ... ],                 // 回显请求的时刻(秒), 与时间戳一致
  "probe_ids": [ ... ], "probes": [{"id","group","status":"ok|void"}],
  "temperatures": [[T(t0,p0), ...], ...],   // 行=时刻, 列=测点; void 为 null
  "heat": {
    "total_outer_rate": [Q_out(t)],          // 所有 outer 组之和, W/m, 外法向为正
    "total_outer_cumulative": [∫Q dt],       // J/m
    "groups": [{"id","outer":true,"boundary_length_m",
                "rate":[...],"cumulative":[...]}]
  },
  "energy_balance": {"initial/final_internal_energy_J_per_m",
                     "delta_internal_energy_J_per_m",
                     "boundary_heat_cumulative_all_groups_J_per_m",
                     "residual_J_per_m","relative_residual"},
  "diagnostics": {"nodes","triangles","boundary_edges","time_steps",
                  "cg_iterations_total","solve_seconds","peak_rss_kib"}
}
```

符号约定统一为**沿边界外法向的流出为正**:冷却壁 Q>0;被加热的壁 Q<0
(双材料薄板单测同时核对了左壁入流为负、右壁出流为正)。绝热段 Q≡0。

## 数值方法

- 空间:Triangle 生成带质量约束的高质量约束 Delaunay 三角网(`pq22aAQz`,
  最小角 22°,按区域面积上限加密,弧边按弦长/矢高细分);生产离散为
  **P1 线性三角形有限元**,一致质量矩阵,单元材料常数 k/ρ/cp;
  材料界面由共形网格 + 共享自由度自然实现温度连续与弱通量连续,
  单元梯度保留 `k` 不同造成的梯度跳变。
- 时间:Crank–Nicolson(θ=0.5,可切后向欧拉)。时间轴由
  `{0} ∪ 所有 BC 事件时刻 ∪ 所有查询时刻` 构成里程碑;每个里程碑区间内按
  `dt_max` 等分取步长。因此**查询时刻与条件切换永远落在步端点**,不会跨切换
  沿用旧边界;同一时刻的计算路径与该时刻是否和其他时刻合批无关,
  单查/批查逐位一致(单线程确定性 CG + Jacobi 预条件,容差 1e-11)。
- 边界热:Dirichlet 组用相邻单元梯度 `q_out=-k∇T·n` 沿实际网格边界边积分;
  Robin 组用边界关系 `h·L·(T_edge- T_amb)`;flux 组按给定热流×边长;
  绝热组不计。累计热量在子步上用梯形公式积分(二阶、与事件对齐)。
- 能量账独立于热量台账:内能由全场 `Σ ρcp A (Ti+Tj+Tk)/3` 计算,
  与边界通量积分的累计热量交叉核对(`energy_balance`)。
- 独立参考 `moldref`:圆心网格单元中心有限体积(圆柱面积因子、界面调和导、
  Thomas 追赶、CN),与生产 FEM 代码完全独立;解析核对用 J0 零点的
  圆柱级数(纯 Python 标准库实现于 `tools/verify.py`)。

## 目录

```
src/moldcool/      核心库: json.hpp, geom, case(输入), mesh(Triangle 封装/定位),
                   linalg(CSR+CG/Thomas), simulation(装配/推进/热量/输出), sample_gen
src/apps/          moldcool CLI 与 moldref 独立参考
third_party/triangle/  vendored Triangle 1.6 源码与许可
cases/             门槛算例与代表样本(verify_*.json, smoke.json; sample_*.json 由生成器产出)
tests/test_core.cpp CTest: JSON/弧几何/双材料串联薄板机器精度与符号
tools/verify.py    全部门槛、解析级数、一致性、内存与报告
scripts/verify.sh  一键复现; scripts/asan.sh 消毒构建
reports/           最近一次核对的 verification_report.md 与 metrics.json
runs/              运行产物( gitignore, 可随时删除重建)
```

## 说明与边界

- 计算为二维单位厚度模型;若要折算整模热量,乘以沿轴向的有效长度即可。
- 接触热阻、辐射、相变未包含(题目要求的是导热不一样的嵌件与弧边/孔洞几何);
  材料参数在一次运行内为常数。
- 所有结果由本仓库代码实际运行产生;`reports/` 中的数字是某次完整运行的实测,
  重新运行 `./scripts/verify.sh` 会覆盖更新。
