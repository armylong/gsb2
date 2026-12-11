# energy_review — 分块数值复核工具

分析设备重启前后的能耗变化。给定一串 `(时间戳 t, 能耗值 y, 权重 w)` 记录，报告：

* **加权最小二乘趋势**（斜率 + 标准误 + 置信区间），以及**总量**（加权 / 非加权）；
* **可判定的范围**（第一条/最后一条可用记录、窗内记录数、缺测数、非有限数）；
* 每条辅助列的独立判定（趋势、常数、缺测、**不可判定**）；
* 重启前 / 重启后两个分段的斜率，便于直接对比。

核心保证：**时间原点改变（午夜 vs 开机计时）后，斜率与误差逐位相同**；
**任意切分、任意次序合并与一次性读入的报告逐位相同**；滚动窗口只包含窗口内的记录。

## 为什么原报告会出错

朴素实现用双精度在**绝对时钟**上求解正规方程：

```
Δ = Σw·Σwt² − (Σwt)²,   slope = (Σw·Σwty − Σwt·Σwy) / Δ
```

`Σwt²` 与 `(Σwt)²` 都是 `O(n·T²)`（T≈1.7e9 秒），而它们的差只有 `O(n·s²)`
（s 是观测跨度）。当跨度远小于绝对时钟时，相减损失约 12 位有效数字，
改变时间原点就会改变被舍入掉的那些位——于是**趋势随原点变化**。
加权后，分子 `Σw·Σwty − Σwt·Σwy` 是两个大数相减，权重极端时符号纯粹由
舍入噪声决定，于是**长期趋势莫名翻号**。

## 解决办法

**所有求和都是精确的定点整数，斜率是这些整数的精确有理函数。**

* 每个 `double` 都是二进制有理数 `m·2^e`。两个 double 的乘积用 `std::fma(a,b,-a*b)`
  给出精确的舍入残差，从而无损拆成若干 64 位「词」；`t²` 拆成精确的 53 位分块。
  每个词都按固定二进制比例（`2^-4300`，低于最小次正规数）加进一个
  大整数累加器（`include/et/exact.hpp`）。加法是整数加法，**结合律、交换律、
  精确可逆**。

* 因此下列矩都是精确整数：

  ```
  A=Σw  B=Σwt  C=Σwt²  D=Σwy  E=Σwty  F=Σwy²  G=Σw²
  A0=Σ1  B0=Σt  C0=Σt²  D0=Σy  E0=Σty  F0=Σy²
  ```

* 斜率只在最后做一次除法：

  ```
  Δ   = A·C − B²          （精确整数）
  Num = A·E − B·D          （精确整数）
  slope = Num / Δ
  ```

  对 `t → t+c`，有 `Num(c) = A(E+cD) − (B+cA)D = Num`，`Δ(c) = Δ`，
  且 `c` 是整数秒，累加本身精确——所以 **slope 与时间原点无关，逐位相同**。

* 标准误（频率权重语义，尺度无关）：

  ```
  SSE = F − slope·E − intercept·D ,  intercept = (D·C − B·E)/Δ
  n_eff = A²/G                       （Kish 有效样本量）
  var = SSE / ((n_eff − 2)·(Δ/A))
  ```

  同样全程精确有理数，所以误差也满足原点不变与合并不变。

* 切割合并：`State` 的合并就是逐项整数相加，精确且与次序无关，
  因此「任意切分 + 任意次序合并」== 「一次读入」，逐位相同。
  滚动窗口用「进一条、出一条」，出队是入队的**精确逆运算**。

详细推导见 [`docs/design.md`](docs/design.md)。

## 判定语义（不会把「无法判定」当成「没变化」）

| 情况 | 状态 |
|---|---|
| 范围内无记录 | `missing` |
| 有记录但 y 全是 NaN | `all_missing` |
| 有记录但 y 全是 ±inf | `non_finite_only` |
| 所有可用 y 逐位相同（`n·Σy² − (Σy)² = 0`，精确） | `constant`（**证明**无变化） |
| 所有可用时间戳相同（`n·Σt² − (Σt)² = 0`，精确） | `coincident_times`（不可判定） |
| 有效样本量 ≤ 2 / 总权重为 0 | `too_few_effective` |
| 其它 | `trend` |

列判定额外有 `indeterminate`：数值几乎常数（相对离散度 < 1e-13）时报告
`indeterminate`，而不是把几个 ulp 的抖动当成趋势。

此外，如果**加权斜率与不加权斜率符号相反**，报告会给出
`weight_sign_flip` 警告——这正是「加权重后趋势翻号」的直接指示。

## 输入格式

每行一条记录，空白分隔，`#` 开始为注释：

```
t  y  [w]  [col0 col1 ...]
```

* `t`：无符号整数时间戳（秒，任意单调时钟）。
* `y`：数字；`-` / `nan` / `missing` / `NA` 表示**缺测**。
* `w`：非负权重，默认 1。当声明了列（`#columns` 或 `--columns`）时，
  第 3 个字段按 `剩余字段数 == 列数+1` 判定为权重；用 `--no-weight` 表示没有权重列。
* 其余字段为辅助列。

指令行（可出现在数据之前）：

```
#columns temp,volt          声明辅助列名（固定列数）
#segment 1700003000 1700009000   请求一个 [lo,hi) 分段报告
```

## 命令行

```
energy_review [options] <input|- ...>

  --columns a,b,c  声明辅助列
  --no-weight      记录为 `t y [cols...]`（无权重字段）
  --origin O       显示原点（uint64，按 2^64 环绕）；只影响时间戳显示
  --split T        报告 [..,T) 与 [T,..) 两个分段
  --range LO HI    只报告 [LO,HI)
  --window W       滚动窗口（秒），每个不同的窗口起点输出一份报告，只含窗内记录
  --json           机器可读输出
  --verbose        额外诊断（条件数、有效权重、非加权斜率等）
```

### 示例

```bash
# 全量报告
energy_review data.txt

# 改成从午夜计时：斜率与误差不变
energy_review --origin 1699920000 data.txt

# 重启前后对比
energy_review --split 1700003000 data.txt

# 用 JSON 做机器校验
energy_review --json data.txt

# 滚动窗口
energy_review --window 600 data.txt
```

## 构建与测试

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
ctest --test-dir build --output-on-failure

# 百万行规模 + 内存上限
N=1000000 bash tests/scale_test.sh
```

* `tests/unit_tests.cpp`：原点不变、切分/合并/次序不变、各判定、
  极端权重、共时时间戳、近常数/缺测列、滚动窗口隔离——1700+ 条断言。
* `tests/oracle.py` + `tests/oracle_test.sh`：用 Python `fractions.Fraction`
  独立精确计算作对照（不共享任何 C++ 代码），斜率/误差/总量吻合。
* `tests/scale_test.sh`：一百万个点，相对误差 1.5e-9（限 1e-6），
  增量内存 0.42 MB（限 48 MB），切分/逆序合并与一次性结果逐位相同。

## 目录

```
include/et/  bigint.hpp  exact.hpp   types.hpp  state.hpp  regress.hpp  engine.hpp  io.hpp
src/         energy.cpp  regress.cpp engine.cpp io.cpp
tools/       energy_review.cpp  gen_big.py
tests/       unit_tests.cpp  oracle.py  oracle_test.cpp  oracle_test.sh  scale_test.sh
docs/        design.md
```
