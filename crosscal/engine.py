"""交叉测量加权最小二乘核心引擎（纯 numpy 实现）。

模型
----
对每条读数 r（表 m、位置 p、窗口 w、时刻 t、读数 y、精度 σ）：

    y_r = α + b_m + c_p + d_m·(t_r − t0) + g_w + ε_r,   W_r = 1/σ_r²

其中 g_w 是每个测量窗口的共同均值（夜间均值/柜温水平）。窗口指示列在法方程
里天然成对角块，用 Schur 补逐窗口消元，等价于"窗口内加权中心化"，因此无论
多少窗口，核心法方程始终只含 α、表偏移、位置效应、漂移率这些小参数。

关键实现：窗口消元必须对**整个窗口**一次性完成，所以分两遍扫描——
  pass1 聚合每个窗口的 a_w=ΣW、h_w=ΣWy、x_w=ΣWd 以及核心原始矩；
  pass2 用窗口均值做中心化，累加核心法方程 S、u 和残差平方和。
分块切到同一窗口也不影响结果。

秩缺陷（表从未交叉、窗口只有单边数据等）由对称特征值分解揭示：落在零空间里
的对比不可估，结果显式标注，并给出它与哪些参数混淆，而不是硬给一个数字。
"""

from __future__ import annotations

from dataclasses import dataclass, field
import math

import numpy as np


# --------------------------------------------------------------------------- #
# 结果数据结构
# --------------------------------------------------------------------------- #
@dataclass
class Contrast:
    """一个线性对比 c·β 的估计结果。"""

    name: str
    estimate: float          # 不可估时为 NaN
    se: float                # 标准误（按残差方差放大），不可估时为 NaN
    ci_low: float
    ci_high: float
    estimable: bool
    null_norm: float         # 对比向量在零空间中的相对分量（0 才可估）
    confounded_with: list[str] = field(default_factory=list)

    def __float__(self) -> float:  # 方便 assert_allclose 等直接取用
        return float(self.estimate)


@dataclass
class DriftSummary:
    """单台表的漂移率及其在观测时段上的不确定度。"""

    meter: object
    rate: float                 # 每单位时间的漂移率（可估时）
    rate_se: float
    ci_low: float
    ci_high: float
    estimable: bool
    confounded_with: list[str]
    span: float                 # 该表实际覆盖的时间跨度
    span_drift: float           # 跨度上的累计漂移
    span_drift_se: float        # 累计漂移的标准误


class CrossCalResult:
    """拟合结果。所有"差"都以对比形式给出，天然不依赖基准选择。"""

    def __init__(self, *, meters, positions, windows, t0, labels, beta, pinv,
                 eigvals, rank, rcond, rss_scaled, wscale, dof, n_obs,
                 window_names, window_mean, window_se, window_count,
                 window_tmin, window_tmax, meter_count,
                 meter_tmin, meter_tmax, components, fit_drift):
        self.meters = list(meters)
        self.positions = list(positions)
        self.windows = list(windows)
        self.t0 = float(t0)
        self.labels = list(labels)
        self.beta = beta
        self.pinv = pinv
        self.eigvals = eigvals
        self.rank = int(rank)
        self.rcond = rcond
        self.rss_scaled = rss_scaled          # 用缩放后权重算的残差平方和
        self.wscale = wscale                  # W_raw = wscale · W_scaled
        self.dof = int(dof)
        self.n_obs = int(n_obs)
        self.fit_drift = bool(fit_drift)
        self.sigma2 = (rss_scaled / dof) if dof > 0 else float("nan")
        self.window_names = window_names
        self.window_mean = window_mean
        self.window_se = window_se
        self.window_count = window_count
        self.window_tmin = window_tmin
        self.window_tmax = window_tmax
        self.meter_count = meter_count
        self.meter_tmin = meter_tmin
        self.meter_tmax = meter_tmax
        self.components = components          # 连通性诊断（字典）
        self.ref_meter = self.meters[0]
        self.ref_position = self.positions[0]
        # finalize 时填充的谱信息
        self.eigvals_raw = None
        self.eigvecs = None
        self.null_cutoff = 0.0
        self._S = None
        self._u = None

    # ----- 内部索引 -----
    @property
    def M(self) -> int:
        return len(self.meters)

    @property
    def P(self) -> int:
        return len(self.positions)

    def _idx_meter_b(self, m) -> int:
        return 1 + self.meters.index(m)

    def _idx_pos(self, p) -> int:
        return 1 + self.M + self.positions.index(p)

    def _idx_drift(self, m) -> int:
        if not self.fit_drift:
            raise ValueError("本次拟合未启用漂移列（fit_drift=False）")
        return 1 + self.M + self.P + self.meters.index(m)

    # ----- 锚定求解：用外部已知约束解除结构共线 -----
    def anchored_solution(self, known: dict[str, float]) -> dict[str, float]:
        """在已知部分参数值（如参考表漂移率为 0）下求满足约束的最小范数解。

        无约束最小范数解 β̂ 已满足全部法方程。锚定只固定规范（基准）自由度：
        沿零空间加修正 V_null·z 使被锚定坐标取目标值，修正落在 S 的零空间，
        不改变任何法方程与可估对比。

        若某锚定坐标在数据中本就可估（零空间分量为 0），则它没有规范自由度，
        约束必须与估计相容，否则抛出 ValueError 而不是给出被强行扭曲的解。
        """
        beta0 = self.beta.copy()
        eig = getattr(self, "eigvals_raw", self.eigvals)
        null_mask = eig <= self.null_cutoff
        v_null = self.eigvecs[:, null_mask]
        labels = self.labels
        fixed_idx = [labels.index(lab) for lab in known]
        target = np.array([known[lab] for lab in known], dtype=float)
        if v_null.shape[1] == 0:
            for i, lab in zip(fixed_idx, known):
                if abs(beta0[i] - known[lab]) > 1e-8:
                    raise ValueError(
                        f"锚定 {lab}={known[lab]} 与可估估计 {beta0[i]:g} 不相容")
            return {lab: float(beta0[i]) for i, lab in enumerate(labels)}

        A = v_null[fixed_idx, :]
        # 可估坐标在零空间上没有分量：对应 A 行全零，无法通过规范移动改变
        row_norm = np.linalg.norm(A, axis=1)
        for row_i, lab in zip(range(len(fixed_idx)), known):
            i = fixed_idx[row_i]
            if row_norm[row_i] < 1e-12 and abs(beta0[i] - target[row_i]) > 1e-8:
                raise ValueError(
                    f"锚定 {lab}={target[row_i]:g} 作用于可估参数，"
                    f"其数据估计为 {beta0[i]:g}，约束不相容；"
                    f"锚定只能施加在不可估的基准（规范）坐标上")
        # 解 A·z = target − beta0[fixed] 的最小范数解
        b = target - beta0[fixed_idx]
        z, *_ = np.linalg.lstsq(A, b, rcond=None)
        beta = beta0 + v_null @ z
        return {lab: float(beta[i]) for i, lab in enumerate(labels)}

    # ----- 通用对比 -----
    def contrast(self, coeffs: dict[str, float], name: str = "") -> Contrast:
        """按参数标签给系数，如 {"c:下层": 1, "c:上层": -1}。"""
        c = np.zeros(len(self.labels))
        for label, v in coeffs.items():
            c[self.labels.index(label)] = v
        return self._contrast_from_vector(c, name or "+".join(coeffs))

    def _contrast_from_vector(self, c: np.ndarray, name: str) -> Contrast:
        cnorm = np.linalg.norm(c)
        if cnorm == 0.0:
            raise ValueError("对比向量不能为零")
        eig = getattr(self, "eigvals_raw", self.eigvals)
        # rank=0：所有特征值都在零空间，任何对比都不可估
        if self.rank == 0:
            null_mask = np.ones(len(eig), dtype=bool)
        else:
            null_mask = eig <= self.null_cutoff
        vecs_null = self.eigvecs[:, null_mask]
        # 对比向量在零空间上的投影范数（注意：掩码作用于谱轴，不是参数轴）
        null_norm = float(np.linalg.norm(vecs_null.T @ c) / cnorm)
        # 真实共线时 null_norm≈1，纯数值投影 ≤1e-10
        est_tol = 1e-9
        estimable = null_norm <= est_tol
        if not estimable:
            # 找该对比在零空间中的投影，报告它混淆了哪些参数
            proj = vecs_null @ (vecs_null.T @ c)
            cutoff = 0.1 * np.max(np.abs(proj))
            conf = [self.labels[j] for j in range(len(c))
                    if abs(proj[j]) > cutoff]
            return Contrast(name, float("nan"), float("nan"), float("nan"),
                            float("nan"), False, null_norm, conf)
        est = float(c @ self.beta)
        if math.isfinite(self.sigma2):
            var = float(self.sigma2 * (c @ self.pinv @ c))
            se = math.sqrt(max(var, 0.0))
        else:
            se = float("nan")
        z = 1.959963984540054  # 正态 95%
        return Contrast(name, est, se, est - z * se, est + z * se,
                        True, null_norm, [])

    # ----- 需求 1 的三类输出 -----
    def position_diffs(self) -> list[Contrast]:
        """所有位置对之差 c_p − c_q（参考基准无关的可估形式）。"""
        out = []
        for i in range(self.P):
            for j in range(i + 1, self.P):
                p, q = self.positions[i], self.positions[j]
                out.append(self.contrast(
                    {f"c:{p}": 1.0, f"c:{q}": -1.0},
                    name=f"位置差 {p} − {q}"))
        return out

    def meter_offsets(self, t: float | None = None) -> list[Contrast]:
        """各表相对参考表的偏移 (b_m−b_ref)+(d_m−d_ref)(t−t0)。

        默认 t=t0，即纯静态偏移；指定时刻则把漂移差也折算进去。
        fit_drift=False 时任何时刻都只给静态偏移。
        """
        if t is None:
            t = self.t0
        dt = t - self.t0
        ref = self.ref_meter
        out = []
        for m in self.meters[1:]:
            coeffs = {f"b:{m}": 1.0, f"b:{ref}": -1.0}
            name = f"表偏移 {m} − {ref}"
            if self.fit_drift:
                coeffs[f"d:{m}"] = dt
                coeffs[f"d:{ref}"] = -dt
                name += f" @t={t:g}"
            out.append(self.contrast(coeffs, name=name))
        return out

    def drift_rates(self) -> list[Contrast]:
        """各表相对参考表的漂移率之差 d_m − d_ref。"""
        if not self.fit_drift:
            return []
        ref = self.ref_meter
        return [self.contrast({f"d:{m}": 1.0, f"d:{ref}": -1.0},
                              name=f"漂移率差 {m} − {ref}")
                for m in self.meters[1:]]

    def drifts(self) -> list[DriftSummary]:
        """每台表的漂移率与"该表观测时段内累计漂移"的不确定度。"""
        if not self.fit_drift:
            return []
        out = []
        for m in self.meters:
            k = self._idx_drift(m)
            con = self._contrast_from_vector(
                _unit_vec(k, len(self.labels)), f"d:{m}")
            span = float(self.meter_tmax[m] - self.meter_tmin[m])
            if con.estimable:
                out.append(DriftSummary(
                    meter=m, rate=con.estimate, rate_se=con.se,
                    ci_low=con.ci_low, ci_high=con.ci_high, estimable=True,
                    confounded_with=[], span=span,
                    span_drift=con.estimate * span,
                    span_drift_se=con.se * span))
            else:
                out.append(DriftSummary(
                    meter=m, rate=float("nan"), rate_se=float("nan"),
                    ci_low=float("nan"), ci_high=float("nan"),
                    estimable=False, confounded_with=con.confounded_with,
                    span=span, span_drift=float("nan"),
                    span_drift_se=float("nan")))
        return out

    # ----- 预测/残差，供核对 -----
    def predict(self, meters, positions, windows, times) -> np.ndarray:
        meters = np.asarray(meters)
        positions = np.asarray(positions)
        windows = np.asarray(windows)
        times = np.asarray(times, dtype=float)
        y = np.full(len(times), self.beta[0])
        for m in self.meters:
            hit = meters == m
            y[hit] += self.beta[self._idx_meter_b(m)]
            if self.fit_drift:
                y[hit] += self.beta[self._idx_drift(m)] * (times[hit] - self.t0)
        for p in self.positions:
            y[positions == p] += self.beta[self._idx_pos(p)]
        wm = dict(zip(self.window_names, self.window_intercept))
        for i, w in enumerate(windows):
            y[i] += wm[w]
        return y

    def to_summary_dict(self) -> dict:
        """便于 CLI / JSON 输出的摘要。"""
        def cv(x: Contrast) -> dict:
            return {"name": x.name, "estimate": x.estimate, "se": x.se,
                    "ci95": [x.ci_low, x.ci_high], "estimable": x.estimable,
                    "null_norm": x.null_norm,
                    "confounded_with": x.confounded_with}
        return {
            "n_obs": self.n_obs,
            "n_windows": len(self.windows),
            "rank": self.rank,
            "dof": self.dof,
            "sigma2_residual": self.sigma2,
            "rss": self.rss_scaled * self.wscale,
            "t0": self.t0,
            "fit_drift": self.fit_drift,
            "ref_meter": self.ref_meter,
            "ref_position": self.ref_position,
            "position_diffs": [cv(x) for x in self.position_diffs()],
            "meter_offsets_at_t0": [cv(x) for x in self.meter_offsets()],
            "drift_rate_diffs": [cv(x) for x in self.drift_rates()],
            "drifts": [vars(d) for d in self.drifts()],
            "components": self.components,
        }


def _unit_vec(k: int, n: int) -> np.ndarray:
    e = np.zeros(n)
    e[k] = 1.0
    return e


# --------------------------------------------------------------------------- #
# 并查集：交叉关系连通性诊断
# --------------------------------------------------------------------------- #
class _UF:
    def __init__(self, items):
        self.parent = {x: x for x in items}

    def find(self, x):
        root = x
        while self.parent[root] != root:
            root = self.parent[root]
        while self.parent[x] != x:
            self.parent[x], x = root, self.parent[x]
        return root

    def union(self, a, b):
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[rb] = ra

    def groups(self):
        out: dict = {}
        for x in self.parent:
            out.setdefault(self.find(x), []).append(x)
        return list(out.values())


# --------------------------------------------------------------------------- #
# 两遍扫描累加器
# --------------------------------------------------------------------------- #
class _Builder:
    """pass1 聚合窗口量；freeze 后 pass2 做窗口内中心化累加核心法方程。"""

    def __init__(self, meter_names, pos_names, window_names, t0, wscale,
                 fit_drift=True):
        self.meters = list(meter_names)
        self.positions = list(pos_names)
        self.windows = list(window_names)
        self.M, self.P, self.W = len(self.meters), len(self.positions), len(self.windows)
        self.fit_drift = bool(fit_drift)
        self.K0 = 1 + self.M + self.P + (self.M if fit_drift else 0)
        self.t0 = float(t0)
        self.wscale = float(wscale)          # 原始权重 = wscale × 缩放权重
        self.labels = (["alpha"]
                       + [f"b:{m}" for m in self.meters]
                       + [f"c:{p}" for p in self.positions]
                       + ([f"d:{m}" for m in self.meters] if fit_drift else []))
        # pass1 的窗口级聚合（缩放权重下）
        self.acc_a = np.zeros(self.W)
        self.acc_h = np.zeros(self.W)
        self.acc_x = np.zeros((self.W, self.K0))
        self.acc_cnt = np.zeros(self.W, dtype=np.int64)
        self.tmin = np.full(self.W, np.inf)
        self.tmax = np.full(self.W, -np.inf)
        # pass1 的核心原始矩（未中心化）
        self.raw_dd = np.zeros((self.K0, self.K0))
        self.raw_dy = np.zeros(self.K0)
        # 表级统计
        self.mcnt = np.zeros(self.M, dtype=np.int64)
        self.mtmin = {m: np.inf for m in self.meters}
        self.mtmax = {m: -np.inf for m in self.meters}
        self.n_obs = 0
        self._frozen = False
        # freeze 后的窗口均值与 pass2 结果
        self.win_mean_w = None
        self.S = None
        self.u = None
        self.rss = None

    def _design(self, mi, pi, t):
        n = len(t)
        d = np.zeros((n, self.K0))
        d[:, 0] = 1.0
        d[np.arange(n), 1 + mi] = 1.0
        d[np.arange(n), 1 + self.M + pi] = 1.0
        if self.fit_drift:
            d[np.arange(n), 1 + self.M + self.P + mi] = t - self.t0
        return d

    def add_pass1(self, mi, pi, wi, t, y, w):
        """喂入一个分块：聚合窗口量与原始矩（顺序无关、可任意分块）。"""
        if self._frozen:
            raise RuntimeError("freeze 后不能再做 pass1")
        n = len(t)
        if n == 0:
            return
        mi = np.asarray(mi, dtype=np.int64)
        pi = np.asarray(pi, dtype=np.int64)
        wi = np.asarray(wi, dtype=np.int64)
        t = np.asarray(t, dtype=np.float64)
        y = np.asarray(y, dtype=np.float64)
        w = np.asarray(w, dtype=np.float64) / self.wscale
        _check_finite(t, y, w)
        d = self._design(mi, pi, t)
        wd = d * w[:, None]
        self.raw_dd += wd.T @ d
        self.raw_dy += wd.T @ y
        for j in range(self.K0):
            self.acc_x[:, j] += np.bincount(wi, weights=wd[:, j],
                                            minlength=self.W)
        self.acc_a += np.bincount(wi, weights=w, minlength=self.W)
        self.acc_h += np.bincount(wi, weights=w * y, minlength=self.W)
        self.acc_cnt += np.bincount(wi, minlength=self.W)
        np.minimum.at(self.tmin, wi, t)
        np.maximum.at(self.tmax, wi, t)
        np.add.at(self.mcnt, mi, 1)
        for m_idx in np.unique(mi):
            tt = t[mi == m_idx]
            mname = self.meters[int(m_idx)]
            self.mtmin[mname] = min(self.mtmin[mname], float(tt.min()))
            self.mtmax[mname] = max(self.mtmax[mname], float(tt.max()))
        self.n_obs += n

    def freeze(self):
        """pass1 结束：定出窗口均值与 Schur 补法方程，准备 pass2。"""
        nz = self.acc_a > 0
        self.win_mean_w = np.zeros(self.W)
        self.win_mean_w[nz] = self.acc_h[nz] / self.acc_a[nz]
        inv_a = np.zeros(self.W)
        inv_a[nz] = 1.0 / self.acc_a[nz]
        self.S = self.raw_dd - (self.acc_x * inv_a[:, None]).T @ self.acc_x
        self.u = self.raw_dy - self.acc_x.T @ (self.acc_h * inv_a)
        self.rss = 0.0  # 窗口内中心化平方和由 pass2 累计，避免重复
        self._frozen = True

    def add_pass2(self, mi, pi, wi, t, y, w):
        """第二遍：用全局窗口均值中心化，累计中心化残差平方和。

        恒等式：总 RSS = Σ_w[Σr∈w W_r(y_r−ȳ_w)²] − β̂ᵀ u，
        其中 β̂、u 已在 freeze 由 Schur 补给出，这里只需左边的窗口内平方和。
        """
        if not self._frozen:
            raise RuntimeError("必须先 freeze")
        n = len(t)
        if n == 0:
            return
        mi = np.asarray(mi, dtype=np.int64)
        pi = np.asarray(pi, dtype=np.int64)
        wi = np.asarray(wi, dtype=np.int64)
        t = np.asarray(t, dtype=np.float64)
        y = np.asarray(y, dtype=np.float64)
        w = np.asarray(w, dtype=np.float64) / self.wscale
        yc = y - self.win_mean_w[wi]
        self.rss += float(w @ (yc * yc))

    def finalize(self, rcond, raw_components):
        if not self._frozen:
            self.freeze()
        # Schur 补理论上半正定，浮点累加可能产生极小负特征值，先做对称化与 PSD 规整
        S = 0.5 * (self.S + self.S.T)
        eigvals, eigvecs = np.linalg.eigh(S)
        lam_max = eigvals[-1]
        if lam_max <= 0.0:
            # 每个窗口都只有单条读数：窗口中心化耗尽全部信息，核心参数无任何
            # 数据支撑。返回 rank=0 的全不可估结果，而非抛出异常中断分析。
            return self._empty_result(eigvals, eigvecs, raw_components)
        if rcond is None:
            # 稳健秩判定：结构零特征值严格为 0（或 ±1e-15 噪声），最小非零
            # 特征值相对 λmax 通常 ≥1e-3；1e-10 相对阈值可干净分离两者。
            cutoff = 1e-10 * lam_max
        else:
            cutoff = rcond * lam_max
        eigvals_clipped = np.where(eigvals < cutoff, 0.0, eigvals)
        tol = cutoff
        keep = eigvals_clipped > 0.0
        rank = int(keep.sum())
        pinv = (eigvecs[:, keep] * (1.0 / eigvals_clipped[keep])) \
            @ eigvecs[:, keep].T
        beta = pinv @ self.u
        # rss = 窗口内中心化平方和 − 核心参数解释部分 β̂ᵀu
        rss = self.rss - float(beta @ self.u)
        if rss < 0 and rss > -1e-9 * max(1.0, abs(self.rss)):
            rss = 0.0
        dof = self.n_obs - self.W - rank

        nz = self.acc_a > 0
        win_mean = np.full(self.W, np.nan)
        win_se = np.full(self.W, np.nan)
        win_mean[nz] = self.win_mean_w[nz]
        # 原始权重下窗口均值的标准误：1/√(Σ W_raw)
        win_se[nz] = np.sqrt(1.0 / (self.acc_a[nz] * self.wscale))

        # 窗口截距 g_w = 原始窗口均值 − 该窗口核心预测的加权均值。
        # 对每窗：ḡ_w = h_w/a_w − (x_w/a_w)·β̂，x_w 为窗口内核心设计列加权和
        inv_a = np.zeros(self.W)
        inv_a[nz] = 1.0 / self.acc_a[nz]
        window_intercept = np.full(self.W, np.nan)
        window_intercept[nz] = (
            self.acc_h[nz] * inv_a[nz]
            - (self.acc_x[nz] * inv_a[nz, None]) @ beta)

        meter_count = {m: int(self.mcnt[i]) for i, m in enumerate(self.meters)}
        result = CrossCalResult(
            meters=self.meters, positions=self.positions, windows=self.windows,
            t0=self.t0, labels=self.labels, beta=beta, pinv=pinv,
            eigvals=eigvals_clipped, rank=rank, rcond=tol / lam_max,
            rss_scaled=rss, wscale=self.wscale, dof=dof, n_obs=self.n_obs,
            window_names=list(self.windows), window_mean=win_mean,
            window_se=win_se, window_count=self.acc_cnt.copy(),
            window_tmin=self.tmin.copy(), window_tmax=self.tmax.copy(),
            meter_count=meter_count, meter_tmin=dict(self.mtmin),
            meter_tmax=dict(self.mtmax), components=raw_components,
            fit_drift=self.fit_drift)
        result.window_intercept = window_intercept
        result._S = S
        result._u = self.u
        # 保留未截断谱与统一零空间阈值，供可估性/锚定判定复用
        result.eigvals_raw = eigvals
        result.eigvecs = eigvecs
        result.null_cutoff = cutoff
        return result

    def _empty_result(self, eigvals, eigvecs, raw_components):
        """rank=0（所有窗口均为单读数）时的全不可估结果。"""
        nz = self.acc_a > 0
        win_mean = np.full(self.W, np.nan)
        win_se = np.full(self.W, np.nan)
        win_mean[nz] = self.win_mean_w[nz]
        win_se[nz] = np.sqrt(1.0 / (self.acc_a[nz] * self.wscale))
        # 无核心参数时窗口截距即窗口均值
        window_intercept = win_mean.copy()
        beta = np.zeros(self.K0)
        meter_count = {m: int(self.mcnt[i]) for i, m in enumerate(self.meters)}
        result = CrossCalResult(
            meters=self.meters, positions=self.positions, windows=self.windows,
            t0=self.t0, labels=self.labels, beta=beta,
            pinv=np.zeros((self.K0, self.K0)),
            eigvals=np.zeros(self.K0), rank=0, rcond=0.0,
            rss_scaled=0.0, wscale=self.wscale,
            dof=self.n_obs - self.W, n_obs=self.n_obs,
            window_names=list(self.windows), window_mean=win_mean,
            window_se=win_se, window_count=self.acc_cnt.copy(),
            window_tmin=self.tmin.copy(), window_tmax=self.tmax.copy(),
            meter_count=meter_count, meter_tmin=dict(self.mtmin),
            meter_tmax=dict(self.mtmax), components=raw_components,
            fit_drift=self.fit_drift)
        result.window_intercept = window_intercept
        result._S = np.zeros((self.K0, self.K0))
        result._u = self.u
        result.eigvals_raw = eigvals
        result.eigvecs = eigvecs
        result.null_cutoff = 0.0  # 全部特征值都算零空间 → 所有对比不可估
        return result


def _check_finite(t, y, w):
    if not (np.all(np.isfinite(t)) and np.all(np.isfinite(y))
            and np.all(np.isfinite(w)) and np.all(w > 0)):
        raise ValueError("存在非有限读数/时刻或非正权重")


# --------------------------------------------------------------------------- #
# 连通性诊断
# --------------------------------------------------------------------------- #
def _components(meters, positions, windows, meter_names, pos_names):
    """表共现（同窗）连通块 + 位置同表同窗连通块。"""
    uf_m = _UF(meter_names)
    uf_p = _UF(pos_names)
    win_meters: dict = {}
    pair: dict = {}
    for m, p, w in zip(meters, positions, windows):
        win_meters.setdefault(w, set()).add(m)
        pair.setdefault((w, m), set()).add(p)
    for group in win_meters.values():
        g = list(group)
        for x in g[1:]:
            uf_m.union(g[0], x)
    for ps in pair.values():
        g = list(ps)
        for x in g[1:]:
            uf_p.union(g[0], x)
    return {
        "meter_co_occurrence_components": [sorted(g) for g in uf_m.groups()],
        "position_shared_meter_components": [sorted(g) for g in uf_p.groups()],
    }


def _components_from_codes(mi, pi, wi, meter_names, pos_names):
    """整数编码版连通性：用小型布尔邻接矩阵 + 并查集。

    类别数（表数 M、位置数 P）通常很小，邻接矩阵只有 M×M、P×P。
    通过对去重后的 (窗口,表) 等小整数对做 bincount 建邻接，
    避免在 N 规模上跑 np.unique / np.split，内存与类别数而非 N 成正比。
    """
    M, P = len(meter_names), len(pos_names)
    n_win = int(wi.max()) + 1 if len(wi) else 0

    # 表共现：先求每窗出现过哪些表（(窗口,表) 布尔），再对同窗表两两连边。
    # 用一维计数数组，下标 = 窗口*M + 表，大小 n_win*M（远小于 N）。
    wm_flat = wi * M + mi
    seen_wm = np.zeros(n_win * M, dtype=bool)
    seen_wm[np.unique(wm_flat)] = True
    win_table = seen_wm.reshape(n_win, M)
    adj_m = np.zeros((M, M), dtype=bool)
    for w_idx in range(n_win):
        present = np.flatnonzero(win_table[w_idx])
        if len(present) >= 2:
            first = int(present[0])
            adj_m[first, present[1:]] = True
            adj_m[present[1:], first] = True

    # 位置连通：同一 (窗口,表) 下出现过的位置两两连边
    cell_flat = (wi * M + mi) * P + pi
    seen_cell = np.zeros(n_win * M * P, dtype=bool)
    seen_cell[np.unique(cell_flat)] = True
    win_meter_pos = seen_cell.reshape(n_win, M, P)
    adj_p = np.zeros((P, P), dtype=bool)
    present_cells = np.argwhere(win_meter_pos.any(axis=2))
    for w_idx, m_idx in present_cells:
        pos_here = np.flatnonzero(win_meter_pos[w_idx, m_idx])
        if len(pos_here) >= 2:
            first = int(pos_here[0])
            adj_p[first, pos_here[1:]] = True
            adj_p[pos_here[1:], first] = True

    return {
        "meter_co_occurrence_components":
            _groups_from_adjacency(adj_m, meter_names),
        "position_shared_meter_components":
            _groups_from_adjacency(adj_p, pos_names),
    }


def _groups_from_adjacency(adj, names):
    """从布尔邻接矩阵求连通块，返回按名字的分组列表。"""
    k = len(names)
    uf = _UF(list(range(k)))
    for i in range(k):
        for j in np.flatnonzero(adj[i]):
            uf.union(i, int(j))
    return [[names[i] for i in g] for g in uf.groups()]


# --------------------------------------------------------------------------- #
# 公共入口
# --------------------------------------------------------------------------- #
def solve_arrays(meters, positions, windows, times, values,
                 sigma=None, weights=None, rcond=None,
                 fit_drift: bool = True, encoded: bool = False,
                 chunk_bytes: int = 16 * 1024 * 1024) -> CrossCalResult:
    """内存数组入口。

    Parameters
    ----------
    meters, positions, windows : 长度 N 的序列（字符串标签；encoded=True 时
        为 0..K-1 的连续整数索引，走低内存快速路径）
    times, values : 长度 N 的浮点序列
    sigma : 每条读数的测量精度（标准差），权重取 1/σ²
    weights : 可直接给权重；与 sigma 二选一
    rcond : 秩判定阈值（相对最大特征值），None 取机器精度自适应值
    fit_drift : 是否建模每台表的线性慢漂 d_m·(t−t0)
    encoded : 三个分类参数是否已是整数编码（百万级 + 内存受限时推荐）
    chunk_bytes : 分块临时数组的目标内存
    """
    meters = np.asarray(meters)
    positions = np.asarray(positions)
    windows = np.asarray(windows)
    times = np.asarray(times, dtype=np.float64)
    values = np.asarray(values, dtype=np.float64)
    n = len(times)
    if not (len(meters) == len(positions) == len(windows) == len(values) == n):
        raise ValueError("各输入数组长度必须一致")
    if n == 0:
        raise ValueError("没有任何读数")

    w = _resolve_weights(sigma, weights)
    if np.any(~np.isfinite(times)) or np.any(~np.isfinite(values)):
        raise ValueError("时刻与读数必须为有限值")

    if encoded:
        # 整数快速路径：调用方已把标签编码成 0..K-1 的连续索引，
        # 类别名用占位名，跳过昂贵的字符串 unique（百万级省上百 MB）。
        mi = np.asarray(meters, dtype=np.int64)
        pi = np.asarray(positions, dtype=np.int64)
        wi = np.asarray(windows, dtype=np.int64)
        meter_names = [f"meter{i}" for i in range(int(mi.max()) + 1)]
        pos_names = [f"pos{i}" for i in range(int(pi.max()) + 1)]
        win_names = [f"win{i}" for i in range(int(wi.max()) + 1)]
        comps = _components_from_codes(mi, pi, wi, meter_names, pos_names)
    else:
        # 字符串标签：向量化建表与映射，避免百万级 Python 推导
        meter_names, mi = _factorize(meters)
        pos_names, pi = _factorize(positions)
        win_names, wi = _factorize(windows)
        # 连通性诊断在去重三元组上做，规模远小于 N
        comps = _components_from_codes(mi, pi, wi, meter_names, pos_names)

    t0 = float(times.min())
    builder = _Builder(meter_names, pos_names, win_names, t0,
                       float(w.max()), fit_drift=fit_drift)
    chunk = max(4096, int(chunk_bytes / max(1, builder.K0 * 8)))
    for s in range(0, n, chunk):
        e = min(n, s + chunk)
        builder.add_pass1(mi[s:e], pi[s:e], wi[s:e],
                          times[s:e], values[s:e], w[s:e])
    builder.freeze()
    for s in range(0, n, chunk):
        e = min(n, s + chunk)
        builder.add_pass2(mi[s:e], pi[s:e], wi[s:e],
                          times[s:e], values[s:e], w[s:e])
    return builder.finalize(rcond, comps)


def _resolve_weights(sigma, weights):
    if weights is not None:
        if sigma is not None:
            raise ValueError("sigma 与 weights 只能给一个")
        w = np.asarray(weights, dtype=np.float64)
    else:
        if sigma is None:
            raise ValueError("必须提供 sigma 或 weights")
        sig = np.asarray(sigma, dtype=np.float64)
        if np.any(sig <= 0) or np.any(~np.isfinite(sig)):
            raise ValueError("sigma 必须全部为正有限值")
        w = 1.0 / (sig * sig)
    if np.any(~np.isfinite(w)) or np.any(w <= 0):
        raise ValueError("权重必须全部为正有限值")
    return w


def _factorize(values):
    """把标签数组编码为整数索引，类别按首次出现顺序排列。

    返回 (类别列表, int64 索引数组)。纯 numpy 向量化：不在 N 规模上生成
    Python 对象列表，避免百万级 tolist 的内存与时间开销。
    """
    arr = np.asarray(values)
    uniq_sorted, inv_sorted = np.unique(arr, return_inverse=True)
    n_uniq = len(uniq_sorted)
    # 每个排序类别在原数组中的首次出现位置（minimum.at 保留最小值）
    first_pos = np.full(n_uniq, len(arr), dtype=np.int64)
    np.minimum.at(first_pos, inv_sorted, np.arange(len(arr)))
    # 按首次出现位置稳定排序，得到首次出现顺序的类别排列
    order = np.argsort(first_pos, kind="stable")
    # inv_sorted 指向排序类别，经逆置换映到首次顺序
    inv_perm = np.empty(n_uniq, dtype=np.int64)
    inv_perm[order] = np.arange(n_uniq)
    codes = inv_perm[inv_sorted].astype(np.int64, copy=False)
    ordered = uniq_sorted[order].tolist()  # 仅类别数个元素，规模小
    return ordered, codes
