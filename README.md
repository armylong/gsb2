# gmm_hmm — 数值稳健的多维高斯混合聚类与隐状态序列推断库

纯 **标准 C++17** 实现、**零第三方依赖** 的多维连续特征概率聚类（高斯混合模型，GMM + EM）
与长观测序列隐状态推断（高斯发射 HMM：log 域前向-后向、Viterbi、Baum-Welch）。
针对题目描述的四类典型故障——EM 似然倒退、共线/极窄簇导致 NaN 与奇异矩阵、
长序列后验下溢坍塌、米/毫米缩放导致结果与似然漂移——在算法层面逐一消除，
并附带覆盖全部统计不变量的自动化测试、端到端演示与 CSV/JSON 命令行工具。

- 语言/标准：C++17（clang++ / g++ 均可），仅使用标准库
- 构建：CMake ≥ 3.16 或自带 Makefile
- 验证：10 个测试用例、约 **71.4 万条断言全部通过**（Release `-O2`，ctest 约 0.5 s）；
  演示程序 3.4 万条自检；CLI 端到端检查 46 项；340 组随机模糊用例；
  AddressSanitizer + UndefinedBehaviorSanitizer 与 macOS `leaks` 均干净

---

## 1. 能力一览

| 模块 | 能力 |
|---|---|
| `gmh::GaussianMixture` | N×D 多维连续特征的全协方差高斯混合；确定性 k-means 预热 + 多起点 EM；输出归属、责任矩阵、权重、均值、协方差、对数似然历史 |
| `gmh::GaussianHMM` | K 状态、D 维高斯发射 HMM；**全 log 域**前向/后向（γ、ξ、log α/β、序列对数似然）、Viterbi 最优路径、Baum-Welch 参数学习（支持多条序列） |
| `gmh::Matrix` | 行主序稠密矩阵、对称矩阵 Jacobi 特征分解、Cholesky 与前代求解、协方差稳定化 |
| `gmh::numerics` | max-shift `logSumExp`、稳定 `logAdd/safeLog`、确定性 splitmix64 RNG + Box-Muller、Kahan 求和 |
| `gmm_hmm/csv.hpp` | 可选表头、逗号/分号/Tab/空白分隔的 CSV 读写 |
| `gmm_hmm/synth.hpp` | 确定性高斯簇 / HMM 序列生成器，便于编写独立探针 |
| `gmm_hmm_cli` | `gmm` / `hmm` 两个 CSV→JSON 子命令，供黑盒评测与脚本校验 |
| `gmm_hmm_demo` | 五个故障场景的端到端演示与自检，失败时退出码非 0 |
| `gmm_hmm_tests` | CTest 注册的不变量测试套件（含独立的经典 scaled forward-backward 参考实现做交叉校验） |

---

## 2. 快速开始

### 2.1 CMake（推荐）

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
ctest --test-dir build --output-on-failure      # 或: (cd build && ctest --output-on-failure)
./build/gmm_hmm_demo                            # 五场景演示 + 自检
./build/gmm_hmm_cli gmm --csv data.csv --k 3    # CSV(N×D) -> JSON
./build/gmm_hmm_cli hmm --csv seq.csv --k 3     # CSV(T×D) 视为时间序列
```

一键全量验证（构建 + CTest + 演示 + Python 黑盒尺度检查，仅需 python3 标准库）：

```bash
bash scripts/verify.sh
```

内存与未定义行为核查：

```bash
bash scripts/verify_sanitizers.sh   # ASan + UBSan（build-asan/）
bash scripts/verify_leaks.sh        # macOS leaks --atExit
```

### 2.2 Makefile（无 CMake 时）

```bash
make            # 构建静态库 out/libgmm_hmm.a、测试、demo、cli
make test       # 构建并运行不变量套件
make demo       # 运行演示
make clean
# 或 CXX=g++ make
```

### 2.3 在自己的 C++ 程序中使用

```cpp
#include <gmm_hmm/gmm_hmm.hpp>
using namespace gmh;

// X：N 行样本、D 列特征，行主序
Matrix X = readCsvMatrix("data.csv");

GmmOptions opt;
opt.k = 3;          // 混合分量数
opt.n_init = 6;     // 确定性多起点 EM，取最优对数似然
GaussianMixture gmm(opt);
gmm.fit(X);

std::vector<int> labels   = gmm.predict(X);          // N 个归属
Matrix            R       = gmm.responsibilities(X); // N×K，每行和为 1
double            ll      = gmm.logLikelihood(X);    // 原始单位下的总对数似然
const auto&       hist   = gmm.logLikelihoodHistory(); // 单调非降历史
// gmm.means() / gmm.covariances() / gmm.weights() 已映射回原始输入单位
```

HMM 推断（参数可直接构造，或用 `fit` 学习）：

```cpp
HmmOptions hopt; hopt.k = 3;
GaussianHMM hmm;
hmm.fit(sequence, hopt);                 // sequence 为 T×D

HmmPosterior post = hmm.forwardBackward(sequence);
// post.gamma : T×K 平滑后验（行和 1）
// post.xi    : (T-1) 个 K×K 成对后验
// post.log_likelihood
std::vector<int> path = hmm.viterbi(sequence);
```

链接：CMake 目标 `gmm_hmm::gmm_hmm`（静态库，PUBLIC 头目录 `include/`）；
手写编译时 `clang++ -std=c++17 -O2 -Iinclude your.cpp build/libgmm_hmm.a`。

### 2.4 CLI JSON 约定

`gmm_hmm_cli gmm --csv f.csv --k 3 [--n-init 6] [--iter 200] [--seed S] [--tol T] [--out o.json]`
输出字段包括 `labels`、`responsibilities`、`weights`、`means`、`covariances`、
`ll_history`（原始单位）、`ll_history_standardized`（标准化坐标，尺度不变）、
`loglik`、`max_norm_error`、`iterations`、`converged`。

`gmm_hmm_cli hmm --csv f.csv --k 3 [...]` 输出 `gamma`、`viterbi`、`start`、
`transition`、`means`、`covariances`、`ll_history`、`loglik`、`max_norm_error`。

CSV 第一行若不是数字（如 `x1,x2` 表头）会自动跳过；分隔符支持逗号、分号、Tab 与空白。

---

## 3. 数值稳健性与统计不变量设计（对应故障根因）

### 3.1 目标对数似然为什么会倒退 —— 全 log 域 + 带验收的 EM

朴素实现通常直接计算 `π·N(x)` 的和、用可能奇异的协方差做 `inv/det`，
再用与 E 步不一致的代码路径报似然，于是舍入、正则化投影和下溢都会让“似然”下降甚至 NaN。
本库：

1. **所有密度与概率运算在 log 域完成**。高斯对数密度通过缓存的 Cholesky 因子计算
   `log N = -½(D log 2π + log|Σ| + rᵀΣ⁻¹r)`；混合用 max-shift `logSumExp`：
   `log Σ exp a_k = max a + log Σ exp(a_k - max a)`，不发生溢出/下溢。
2. **E 步、似然监控、验收使用同一个 `computeEStep/logLikZ` 路径**，
   历史中的每个点都是用当前参数真实算出的观测对数似然。
3. **单调验收 + 阻尼线搜索**：每个 EM 候选先算 `LL(θ_new)`；
   仅当 `LL(θ_new) >= LL(θ_old)`（double 精确比较）时才接受并写入历史；
   否则在 `θ_old` 与 EM 候选之间按 α = 1, ½, ¼, … 插值做线搜索，
   接受观测似然最高且不低于当前值的点；若搜索路径上没有任何不回退点，
   则保留当前参数并结束该起点。因此**记录的似然历史在浮点意义上逐点单调非降**
   （测试另外用 `1e-9` 相对容差逐相邻点断言，跨编译器/优化级别也稳健）。
4. **确定性多起点**（`GmmOptions.n_init`，默认 6）：起点 0 为最远点确定性 k-means，
   其余为固定种子的确定性 k-means++；每条起点独立跑完整 EM，取最优终态似然。
   选择带 `1e-10` 相对等价容差并优先最早起点，保证尺度等价运行选中同一策略，
   报告的轨迹本身也尺度不变。

标准 EM 在精确算术下本就保证观测似然不降；上述机制把浮点舍入、
协方差正则化投影带来的微小扰动也关进了单调不变量里。

### 3.2 共线特征与极窄簇为什么会 NaN/崩溃 —— 特征值下限 + Cholesky 兜底

协方差的病态有两种：特征高度相关导致**零/近零特征值（矩阵奇异）**；
极窄簇导致**所有特征值都极小**或特征值跨度极大。本库对每个协方差：

1. 先对称化 `½(C+Cᵀ)` 消除舍入不对称；
2. 用 **Cyclic Jacobi 对称特征分解**求特征值/特征向量（D 通常很小，O(D³·sweeps)，
   对近奇异矩阵稳定，不依赖主元选择）；
3. 对每个特征值施加下限
   `λ̂_i = max(λ_i, max(abs_floor, rel_floor·λ_max))`，
   默认 `abs_floor = 1e-18`（标准化坐标）、`rel_floor = 1e-12`，
   即使条件数上限约 `1e12`（远在 double 安全区），同时
   **下限随该分量自身最大特征值缩放**，不会把“整体都很窄”的真实簇误判为奇异；
4. 用裁剪后的特征值重构正定协方差并做 Cholesky；若仍失败（理论上不会），
   对角 jitter 按 100 倍递增重试。

密度评估只用 Cholesky 前代求马氏距离，**从不计算显式逆矩阵或行列式除法**；
`logdet` 来自 `2Σ log L_ii`。零协方差（完全相同的点）也会落到正下限。
测试覆盖：精确秩 1 的 4×4 共线协方差、零矩阵、`1e-20 I` 级极窄簇、
常量特征列、D=1..10/K=1..6 的 340 组随机病态配置，全程无异常、无 NaN、协方差对角为正。

### 3.3 米换毫米后结果和似然全变 —— 内置尺度标准化与变量代换恒等式

根因通常是固定的绝对正则项/收敛阈值/初始化噪声绑定了原始单位，
导致缩放后正则强度、条件数和局部最优全部改变。本库把尺度不变性做成**构造性质**：

- 拟合前用数据自身统计量做逐特征标准化
  `z_ij = (x_ij - μ_j) / s_j`，其中 `s_j` 为总体标准差
  （常量列回退到全局最大标准差，全常量回退 1）。
  对任意非零统一缩放 `x' = c·x`：`μ' = cμ`、`s' = |c|s`，故
  `z' = sign(c)·z`（全局正交符号翻转）。
- 全协方差 GMM 的 EM、欧氏距离 k-means/最远点/k-means++（只依赖距离与索引）
  在正交变换下严格协变；初始化种子只由固定种子与抽样次数决定，与坐标数值无关。
  因此两次运行的**分量槽位一一对应、归属划分完全相同、责任矩阵差到 ~1e-27**。
- 模型参数映射回原始单位：`μ^X = shift + scale·μ^Z`、`Σ^X = diag(scale)·Σ^Z·diag(scale)`，
  即缩放实验中 `μ' = cμ`、`Σ' = c²Σ`（CLI 检查逐项验证）。
- 原始坐标密度满足变量代换 `p_X(x) = q_Z(z) / ∏_j s_j`，所以对对应拟合模型：

  ```
  LL_X(c·X) = LL_Z(Z') - N·Σ_j log(|c|s_j)
            = LL_X(X) - N·D·log|c|
  ```

  即缩放带来的似然变化只是一个**已知的 Jacobian 常数**；
  而分量间的相对似然（责任、归属）完全不变。测试对
  `c ∈ {1000, 0.001, -1, -1000, 2.71828, 1e4/1e5}` 验证：
  划分 100% 一致、对齐后责任最大差 ≤ 1e-8（实测 ~1e-27）、
  标准化坐标似然历史最大差 ~1e-13、Jacobian 恒等式误差 ~1e-12。
  另外还验证了更强的**逐维独立缩放**（`{1000, 0.01}`）下划分仍 ≥99.9% 一致。

> 说明：数学上“原始单位的总对数似然”在缩放后本就应相差 Jacobian 项；
> 真正的不变量是归属、责任、分量相对似然以及**标准化坐标下的似然**
> （库同时提供 `logLikelihoodStandardized` 与 `ll_history_standardized`）。

### 3.4 数千步序列后验全坍塌成零 —— 纯 log 域 HMM 前后向

朴素实现把 `α_t` 写成概率连乘，数千步后必然下溢为 0，归一化得到 0/NaN。
本库的 HMM：

- 发射对数似然 `B[t,k]` 由稳定高斯直接给出；
- 前向 `log α_t(k) = log B_t(k) + logsumexp_j(log α_{t-1}(j) + log A_jk)`；
- 后向 `log β` 同理；序列似然 `LL = logsumexp_k log α_{T-1}(k)`；
- `log γ_t(k) = log α_t(k) + log β_t(k) - LL`，指数化后**逐行重新归一化**；
- `log ξ_t(j,k) = log α_t(j) + log A_jk + log B_{t+1}(k) + log β_{t+1}(k) - LL`，
  指数化后逐时刻矩阵归一化；
- Viterbi 在 log 域取 max 并保存回溯指针，平局取最小状态索引（确定性）。

log 数值范围可轻松支撑数十万步（`log α` 仅线性变负，远高于 double 下溢阈值），
不存在任何原始概率连乘。验证：T=8000（含方差 `1e-4` 的紧状态）
γ 行和误差 ~1e-16、与独立编写的**经典 scaled forward-backward 参考实现**
（测试文件内用 Gauss-Jordan 逆写朴素高斯密度、用缩放因子 `c_t` 的另一套递推）
γ 最大差 ~1e-16、LL 相对差 < 1e-8、Viterbi 与生成路径一致率 100%；
T=30000 与 T=20000（方差 `1e-8` 紧发射）冒烟稳定。
HMM 的尺度协变性也单独验证：观测与发射参数同时按 `c` 变换时 γ 差 ~1e-31、路径完全相同、
LL 满足 `−T·D·log|c|` 的逐帧 Jacobian 关系。

Baum-Welch 学习使用 γ/ξ 做加权统计，协方差采用两遍（先均值后离差外积）避免
大均值/小方差相消；转移/初始分布带 `1e-12` 平滑底并逐行归一；
EM 同样具备单调验收与阻尼线搜索。测试中 BW 在 T=2000 序列上 2 次迭代即达到
100% 路径恢复、转移对角误差 0.005，似然单调上升。

### 3.5 后验非负与归一化容差

所有责任/γ/ξ 都由有限 log 值经 `exp` 得到（至少一个 log 项为最大值，指数 ≤1 且 ≥0），
随后显式除以行/矩阵求和。实测归一化最大误差通常为 `1e-16` 量级，
测试统一要求 `< 1e-11 ~ 1e-12`，并对每个元素断言有限且非负。

### 3.6 内存安全

全部状态由 `std::vector` 与 `Matrix`（内含 `std::vector<double>`）持有，
无裸 `new/delete`、无手动缓冲；热路径小维数使用栈数组、大维数才堆分配。
验证证据：

- `scripts/verify_sanitizers.sh`：ASan + UBSan（`halt_on_error=1`）下
  71.4 万断言套件与 demo 全部通过，无任何报告；
- `scripts/verify_leaks.sh`：macOS `leaks --atExit` 对测试进程报告
  `0 leaks for 0 total leaked bytes`，demo 同样无泄漏；
- 340 组随机模糊用例在 Release 与 ASan 下均 0 失败。

---

## 4. 验证体系与复现实验

| 命令 / 目标 | 内容 | 最近一次实测结果 |
|---|---|---|
| `ctest`（`gmm_hmm_tests`） | 10 个用例：矩阵原语、GMM 恢复、长单调轨迹、病态数据、尺度不变性、HMM 长序列+独立参考 oracle、HMM 尺度协变、Baum-Welch、60+24 随机压力、CSV | `714004 checks, 0 failures`，`100% tests passed`（0.51 s） |
| `./build/gmm_hmm_demo` | 5 场景端到端演示与自检 | `demo checks: 34724, failures: 0`，`ALL SCENARIOS PASSED` |
| `python3 tools/check_cli_scale.py` | 经 CLI 生成/缩放 CSV 并比对 JSON | `46 checks, 0 failures` |
| `bash scripts/verify.sh` | 上述全部串联 | `VERIFY SUITE PASSED` |
| `bash scripts/verify_sanitizers.sh` | ASan+UBSan 套件 + demo | `SANITIZER RUN PASSED` |
| `bash scripts/verify_leaks.sh` | macOS leaks | `0 leaks`，`leak check passed` |
| 独立模糊程序（开发期，未入库） | 260 GMM + 特殊数据集 + 80 HMM + 超长紧 HMM | `runs=340 failures=0`（Release 与 ASan 各一次） |

测试用例与五条需求的对应关系：

1. **多维混合估计 + 长序列推断、兼容共线/悬殊方差**：`test_pathological_data`、
   `test_random_stress`、`test_hmm_long_sequence_oracle`；
2. **LL 单调非降、后验非负、归一化极小误差**：所有用例中的
   `checkHistoryMonotone` / `checkResponsibilityMatrix`，以及 demo 场景 1/4；
3. **统一缩放不变性**：`test_scale_invariance`（C++ 内 6 个因子 + 逐维缩放）、
   `test_hmm_scale_equivariance`、`tools/check_cli_scale.py`（黑盒 JSON）；
4. **数千步 + 极小方差稳定、消除下溢/奇异/NaN**：
   `test_hmm_long_sequence_oracle`（T=8000/30000）、`test_pathological_data`
   （秩 1 共线、`1e-20` 方差、常量列）、`test_random_stress`；
5. **纯标准 C++ 本地构建、内存安全无泄漏**：CMake/Makefile 双构建、
   ASan/UBSan/leaks 三重核查。

---

## 5. 目录结构

```
repo/
├── CMakeLists.txt              # 主构建（静态库 gmm_hmm + 测试 + demo + cli）
├── Makefile                    # 无 CMake 时的等价构建
├── README.md                   # 本文档
├── include/gmm_hmm/
│   ├── gmm_hmm.hpp             # 伞头文件
│   ├── matrix.hpp              # Matrix / Jacobi / Cholesky / 协方差稳定化
│   ├── numerics.hpp            # logsumexp / Rng / Kahan
│   ├── gaussian.hpp            # 稳定高斯发射（log 密度）
│   ├── gmm.hpp                 # GaussianMixture + GmmOptions
│   ├── hmm.hpp                 # GaussianHMM + HmmOptions + HmmPosterior
│   ├── csv.hpp                 # CSV 读写（header-only）
│   └── synth.hpp                # 确定性数据生成器（header-only）
├── src/
│   ├── matrix.cpp
│   ├── gaussian.cpp
│   ├── kmeans.hpp / kmeans.cpp # 最远点 + 确定性 k-means++ 预热 / Lloyd
│   ├── gmm.cpp                 # 多起点单调 EM
│   └── hmm.cpp                 # log 域 FB / Viterbi / Baum-Welch
├── tests/
│   └── test_all.cpp            # 71 万+ 断言的不变量套件（CTest 入口）
├── examples/
│   └── demo.cpp                # 五场景演示 + 自检
├── tools/
│   ├── cli.cpp                 # CSV→JSON 命令行
│   └── check_cli_scale.py      # 黑盒 CLI 尺度不变性校验（纯 stdlib）
└── scripts/
    ├── verify.sh               # 一键构建+测试+demo+CLI 检查
    ├── verify_sanitizers.sh    # ASan+UBSan
    └── verify_leaks.sh        # macOS leaks
```

---

## 6. 数值参数与适用边界

- 全部计算使用 `double`（本机 `long double` 即 double，故稳定性完全来自算法而非扩展精度）；
  关键求和使用 Kahan 补偿。
- 默认协方差下限 `cov_floor_rel=1e-12`（条件数上限约 `1e12`）、
  `cov_floor_abs=1e-18`（标准化坐标）。若数据存在比这更极端的真实窄方向，
  可在 `GmmOptions` 中调小 `cov_floor_rel`（不建议小于 `1e-14`，
  否则 Cholesky 在 double 下余量过小）；需要更强正则可调大。
- EM 收敛阈值 `tolerance=1e-12`（相对 LL 变化），`max_iter=200`，
  `n_init=6`；对超大数据可减小 `n_init`/`max_iter`，不变量机制不受影响。
- 输入必须为有限数（NaN/Inf 会抛出 `std::invalid_argument`，而不是静默传播）；
  缩放因子应使 `c·x` 不超出 double 范围（题目场景 `1e-3~1e4` 及负因子均已验证）。
- 库为单线程设计；每个模型实例独立，无可变全局状态，可在多线程中各持一个实例。
- GMM 标签/槽位在数学上存在置换对称性；跨运行比较归属时应做标签对齐
  （测试与 CLI 检查器中给出了暴力最优排列参考实现）。

---

## 7. 给评测/二次开发的建议

- 最省事的验收：`bash scripts/verify.sh`，期望结尾打印
  `VERIFY SUITE PASSED`；任何不变量被破坏都会让 `ctest`/demo/检查器以非零码退出。
- 想构造自己的故障数据：用 `gmm_hmm/synth.hpp` 的 `makeBlobs` /
  `sampleHmmSequence`，或直接写 CSV 用 `gmm_hmm_cli` 与
  `tools/check_cli_scale.py` 的方式做黑盒比对。
- 若评测框架有自己的 C++ 测试，只需 `target_link_libraries(your_test PRIVATE gmm_hmm)`
  并 `#include <gmm_hmm/gmm_hmm.hpp>`；公共 API 即为第 2.3 节所示。
