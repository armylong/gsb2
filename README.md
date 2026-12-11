# 滤砂柱染色水求解器

一维多层滤砂柱中染色剂的输运计算：水相对流、机械弥散与分子扩散、瞬时吸附位点和速率受限吸附位点，支持按流量供料、截断进水和零流量停留（停机再开）等边界。输出各处水相/砂相浓度、出水曲线、分层存量和整体质量账。

## 模型

每个控制体满足

```
d/dt [ A·dx·(φ·c + ρb·q_fast(c) + ρb·q_slow) ]
    = Q·(c_up − c) + G_up·(c_up − c) − G_down·(c − c_down)
```

- `c` 水相浓度，`q_fast` 瞬时平衡位点（线性或 Langmuir 等温线），`q_slow` 速率受限位点；
- `φ` 有效孔隙率，`ρb` 干容重，`A` 截面积，`Q` 体积流量；
- `G = A·φ·(D_m + α·|u|) / Δ` 为界面弥散/扩散传导，两侧都为 0 时该界面不通量。

慢位点采用积分因子精确更新（对线性等温线严格精确，对非线性也保持稳定与正值），

```
λ = k·(1 + ρb·K'_slow / (φ + ρb·K'_fast))
q_slow^{n+1} = e^{−λΔt}·q_slow^n + (1 − e^{−λΔt})·q_slow_eq(c^{n+1})
```

时间推进为隐式（向后 Euler）+ 正性保持牛顿迭代（三对角雅可比、带步长回溯），并用步长倍增控制器自适应调整步长：停机过夜等长时间静止可用大步长，急变处自动降到对流时间尺度。空间为有限体积，默认带 minmod 限制器的二阶重构（延迟修正，不破坏正值性），`spatial_order: 1` 可退回一阶迎风。

所有界面通量都累计下来，因此每个时刻的整体质量、进出口累计质量和逐层界面累计量严格闭合（求解器容差内）。

## 编译与运行

```
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
./build/filtersand_cli --print-example > example.json
./build/filtersand_cli example.json --csv curve.csv --profiles profiles.csv
```

输出：

- 标准输出：单元数、快照数、步数、最大质量账误差、出口浓度最小值、牛顿迭代统计；
- `curve.csv`：每个输出时刻的出水浓度、出口质量流率、流量、进出口累计质量与水量、各相总存量、整体质量账误差、逐层水相/快吸附/慢吸附存量；
- `profiles.csv`：`profile_times` 时刻各单元位置、水相浓度、快/慢吸附量。

输出通过回调逐行写盘，不随输出时刻数增长内存。库接口同样可以只挂回调（`setSnapshotCallback` / `setProfileCallback`）而不保留快照，适合大规模长时程计算。

## 配置文件

```json
{
  "end_time": 20.0,
  "max_step": 0.02,
  "cfl": 1.0,
  "diffusion_cfl": 2.0,
  "time_tolerance": 1e-4,
  "spatial_order": 2,
  "adaptive_time": true,
  "layers": [
    {
      "name": "细砂",
      "length": 0.10,
      "cells": 40,
      "area": 0.002,
      "porosity": 0.38,
      "bulk_density": 1500.0,
      "dispersivity": 0.001,
      "molecular_diffusivity": 1e-9,
      "initial_water": 0.0,
      "initial_slow": 0.0,
      "fast": {"type": "langmuir", "qmax": 0.004, "b": 12.0},
      "slow": {"type": "linear", "kd": 1.2e-5},
      "slow_rate": 0.002
    }
  ],
  "schedule": [
    {"time": 0.0,  "flow": 1.0e-6, "inlet_concentration": 1.0},
    {"time": 5.0,  "flow": 1.0e-6, "inlet_concentration": 0.0},
    {"time": 8.0,  "flow": 0.0,    "inlet_concentration": 0.0},
    {"time": 12.0, "flow": 1.0e-6, "inlet_concentration": 0.0}
  ],
  "output": {"count": 200, "include_profiles": true, "profile_times": [5.0, 12.0, 20.0]}
}
```

字段说明：

| 字段 | 含义 |
| --- | --- |
| `end_time` | 终止时间（>0） |
| `max_step` | 最大步长，0 表示不限 |
| `cfl` | 对流 Courant 目标 |
| `diffusion_cfl` | 扩散 `DΔt/Δx²` 目标 |
| `time_tolerance` | 步长倍增相对误差目标（默认 1e-4） |
| `adaptive_time` | 是否启用自适应步长（默认 true；false 时按稳定性上限定步长） |
| `spatial_order` | 1 = 一阶迎风，2 = 二阶受限重构（默认） |
| `layers[].fast` / `slow` | `{"type":"linear","kd":...}` 或 `{"type":"langmuir","qmax":...,"b":...}` |
| `layers[].slow_rate` | 慢位点一阶趋近速率 [1/s]，0 表示该位点冻结 |
| `layers[].initial_water` / `initial_slow` | 非零初始水相浓度 / 慢位点吸附量 |
| `schedule` | 时间必须严格递增且从 0 开始；`flow` 与 `inlet_concentration` 均非负 |
| `output.count` | 均匀输出时刻数，`count=1` 只输出终点 |
| `output.times` | 显式输出时刻（优先于 `count`） |
| `output.profile_times` | 需要输出全剖面（水相、快、慢吸附）的时刻 |

面积 `area` 缺省为 1；各层可使用不同截面积。若某层 `area` 与相邻层不同，界面按两侧平均面积计算流量；生产上建议全柱统一截面。

## 边界行为

- **按流量供料**：入口按 `Q·c_in` 计量，入口面不做扩散进料（不引入上游储库）。
- **截断进水**：`inlet_concentration = 0` 时只进清水，已吸附染料按慢位点速率解吸。
- **零流量停留**：`flow = 0` 时无对流、无出水，只剩慢位点松弛与内部扩散；恢复通水后出水由当时库存决定，不会凭空产生负浓度或与库存不相容的读数。
- **急剧变化**：入口阶跃、断水/复水等事件点被强制对齐为步长边界；浓度保持非负（时间推进带正性回溯，空间重构带限制器）。
- **质量账**：每个时刻同时给出按层的水相/快吸附/慢吸附存量、逐层界面累计通量、进出口累计质量。任一层的净增量等于其上下界面累计通量之差；整体账的相对误差以初始存量与全程可进料总量中的较大者为分母，初始空柱也有意义。

## 测试

```
ctest --test-dir build --output-on-failure
```

- `solver_tests`：解析阻滞穿透时间（单层与两层，误差 < 1%）、Ogata-Banks 弥散穿透（< 1%）、封闭系统 100 个扩散时间的相对质量漂移（实测 ~1e-15）、流动/停机/复水全过程逐层质量账、正性、过夜停机前后短时出水一致、速率跨 5 个数量级的快慢极限、截断进水后的慢解吸拖尾、初始空柱的小量级质量账、以及逐位可复现性。
- `config_tests`：严格 JSON 解析与配置校验。
- `reference_tests`：封闭系统吸附平衡、半无限柱穿透、不同分层拆分的等价性。
- `memory_budget`：50,000 单元 + 10,000 输出时刻的峰值内存（实测约 18–32 MiB，预算 96 MB），并验证流式输出不随快照数增长。
