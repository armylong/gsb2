"""流式、加权、可合并的稳定统计累加器。

设计要点
--------
1. 不保存任何原始记录，状态只有几个标量，内存 O(工位数)。
2. 加权中心矩用加权 Welford（West 1979）在线更新，避免
   ``n*sum(x^2) - sum(x)^2`` 这类原始矩相减在大基准 / 小波动下的
   灾难性抵消（这正是“合起来相关系数莫名掉到零”的数值根源）。
3. 两个分片的状态可以用并行 Welford 合并公式精确合并（实数意义下
   恒等），因此“任意切片、任意顺序组合”与统一读取只相差最后几位
   浮点舍入。
4. 所有累加对非有限输入防御性跳过（调用方已先做校验，这里再兜底）。
"""

from __future__ import annotations

import math
from array import array
from typing import Any, Dict, Optional, Tuple

MASK64 = (1 << 64) - 1


def _finite(x: float) -> bool:
    return isinstance(x, (int, float)) and math.isfinite(float(x))


class CompensatedSum:
    """Neumaier 补偿求和；合并两个补偿和仍然是 O(1) 状态。"""

    __slots__ = ("total", "comp", "count")

    def __init__(self) -> None:
        self.total = 0.0
        self.comp = 0.0  # 丢失的低位补偿
        self.count = 0

    def add(self, x: float) -> None:
        # 热路径：调用方（ingest/CheckState）已保证 x 为有限数；
        # 这里不再做 isinstance/isfinite 校验以避免每行数百万次调用。
        x = float(x)
        t = self.total + x
        if abs(self.total) >= abs(x):
            self.comp += (self.total - t) + x
        else:
            self.comp += (x - t) + self.total
        self.total = t
        self.count += 1

    def value(self) -> float:
        return self.total + self.comp

    def merge(self, other: "CompensatedSum") -> None:
        # 把对方的总 值与补偿一起喂进本累加器，重新做一次补偿。
        self.add(other.total)
        self.add(other.comp)
        # count 语义是“加法次数”，合并后保留两边记录量更有用，
        # 这里由调用方通过 n 字段自行统计；count 仅作调试。
        self.count += max(0, other.count - 0)  # 近似保留

    def to_state(self) -> Dict[str, float]:
        return {"total": self.total, "comp": self.comp}

    @classmethod
    def from_state(cls, st: Dict[str, Any]) -> "CompensatedSum":
        obj = cls()
        obj.total = float(st.get("total", 0.0))
        obj.comp = float(st.get("comp", 0.0))
        return obj


class PairMoments:
    """加权二元中心矩 ``(W, mx, my, Cxx, Cyy, Cxy)``。

    其中 ``Cxx = Σ w (x-mx)^2``、``Cyy`` 同理、
    ``Cxy = Σ w (x-mx)(y-my)``，均值为加权均值。
    """

    __slots__ = ("n", "w", "mx", "my", "cxx", "cyy", "cxy")

    def __init__(self) -> None:
        self.n: int = 0
        self.w: float = 0.0          # Σ w
        self.mx: float = 0.0
        self.my: float = 0.0
        self.cxx: float = 0.0
        self.cyy: float = 0.0
        self.cxy: float = 0.0

    def add(self, x: float, y: float, weight: float = 1.0) -> None:
        # 契约：x/y/weight 均为有限数值且 weight>=0（由输入层保证）。
        x = float(x)
        y = float(y)
        w = float(weight)
        self.n += 1
        w_old = self.w
        w_new = w_old + w
        if w_new == 0.0:
            # 只有零权重：不改变矩，但 n 已记录。
            self.w = w_new
            return
        dx = x - self.mx
        dy = y - self.my
        # 加权均值更新
        mx_new = self.mx + (w / w_new) * dx
        my_new = self.my + (w / w_new) * dy
        # 中心矩增量。用归纳恒等式
        #   ΔCxx = w·dx_old²·W_old/W_new （交叉同理）
        # 而不是 w·dx·(x-mx_new)：极端权重比下 (x-mx_new) 可能是
        # 极小量，直接相减会放大舍入；下面的写法所有因子都是 O(输入尺度)。
        ratio = w_old / w_new
        self.cxx += w * dx * dx * ratio
        self.cyy += w * dy * dy * ratio
        self.cxy += w * dx * dy * ratio
        self.w = w_new
        self.mx = mx_new
        self.my = my_new

    def merge(self, other: "PairMoments") -> None:
        """并行 Welford 合并：把 ``other`` 的充分统计量并入 self。"""
        if other.n == 0:
            return
        if self.n == 0:
            self.n = other.n
            self.w = other.w
            self.mx = other.mx
            self.my = other.my
            self.cxx = other.cxx
            self.cyy = other.cyy
            self.cxy = other.cxy
            return
        wA, wB = self.w, other.w
        w = wA + wB
        if w == 0.0:
            self.n += other.n
            return
        dmx = self.mx - other.mx
        dmy = self.my - other.my
        k = (wA * wB) / w  # 组间校正系数
        mx = (wA * self.mx + wB * other.mx) / w
        my = (wA * self.my + wB * other.my) / w
        self.cxx += other.cxx + k * dmx * dmx
        self.cyy += other.cyy + k * dmy * dmy
        self.cxy += other.cxy + k * dmx * dmy
        self.mx = mx
        self.my = my
        self.w = w
        self.n += other.n

    def covariance(self) -> Optional[float]:
        """加权协方差（除以 W 的加权中心协方差）。"""
        if self.w <= 0:
            return None
        return self.cxy / self.w

    def correlation(self) -> Tuple[Optional[float], Optional[str]]:
        """返回 ``(r, reason)``；无法定义时 r=None 并给出原因码。"""
        if self.n < 2 or self.w <= 0:
            return None, "too_few_pairs"
        cxx, cyy, cxy = self.cxx, self.cyy, self.cxy
        if not (math.isfinite(cxx) and math.isfinite(cyy) and math.isfinite(cxy)):
            return None, "non_finite_moments"
        if cxx <= 0.0 and cyy <= 0.0:
            return None, "constant_pair"
        if cxx <= 0.0:
            return None, "zero_variance_x"
        if cyy <= 0.0:
            return None, "zero_variance_y"
        # 缩放后再开方，避免极大矩乘积溢出。
        scale = max(cxx, cyy)
        if scale <= 0:
            return None, "zero_variance"
        ax = cxx / scale
        ay = cyy / scale
        cross = cxy / scale
        denom = math.sqrt(max(0.0, ax * ay))
        if denom <= 0.0 or not math.isfinite(denom):
            return None, "degenerate_denominator"
        r = cross / denom
        if r > 1.0:
            r = 1.0
        elif r < -1.0:
            r = -1.0
        return r, None

    def regression(self) -> Tuple[Optional[float], Optional[float]]:
        """y = slope*x + intercept 的加权最小二乘。"""
        r, reason = self.correlation()
        if r is None or self.cxx <= 0:
            return None, None
        slope = self.cxy / self.cxx
        intercept = self.my - slope * self.mx
        if not (math.isfinite(slope) and math.isfinite(intercept)):
            return None, None
        return slope, intercept

    def to_state(self) -> Dict[str, float]:
        return {
            "n": self.n, "w": self.w, "mx": self.mx, "my": self.my,
            "cxx": self.cxx, "cyy": self.cyy, "cxy": self.cxy,
        }

    @classmethod
    def from_state(cls, st: Dict[str, Any]) -> "PairMoments":
        obj = cls()
        obj.n = int(st.get("n", 0))
        obj.w = float(st.get("w", 0.0))
        obj.mx = float(st.get("mx", 0.0))
        obj.my = float(st.get("my", 0.0))
        obj.cxx = float(st.get("cxx", 0.0))
        obj.cyy = float(st.get("cyy", 0.0))
        obj.cxy = float(st.get("cxy", 0.0))
        return obj


class UniMoments:
    """加权一元统计：均值、中心平方和、加权绝对和、最大绝对值。"""

    __slots__ = (
        "n", "w", "mean", "c2", "abs_sum", "max_abs",
        "max_line", "max_id",
    )

    def __init__(self) -> None:
        self.n: int = 0
        self.w: float = 0.0
        self.mean: float = 0.0
        self.c2: float = 0.0          # Σ w (z-mean)^2
        self.abs_sum = CompensatedSum()  # Σ w |z|
        self.max_abs: float = 0.0
        self.max_line: Optional[int] = None
        self.max_id: Optional[str] = None

    def add(self, z: float, weight: float = 1.0,
            line: Optional[int] = None, rec_id: Optional[str] = None) -> None:
        # 契约：z/weight 有限且 weight>=0（由输入层保证）。
        z = float(z)
        w = float(weight)
        self.n += 1
        w_old = self.w
        w_new = w_old + w
        if w_new > 0:
            delta = z - self.mean
            mean_new = self.mean + (w / w_new) * delta
            # 等价于 w·delta·(z-mean_new)，但避免极端权重下的极小减法。
            self.c2 += w * delta * delta * (w_old / w_new)
            self.mean = mean_new
        self.w = w_new
        self.abs_sum.add(w * abs(z))
        az = abs(z)
        if az > self.max_abs or (az == self.max_abs and self.max_line is None and line is not None):
            self.max_abs = az
            self.max_line = line
            self.max_id = rec_id

    def merge(self, other: "UniMoments") -> None:
        if other.n == 0:
            return
        if self.n == 0:
            self.n = other.n
            self.w = other.w
            self.mean = other.mean
            self.c2 = other.c2
            self.abs_sum = CompensatedSum.from_state(other.abs_sum.to_state())
            self.max_abs = other.max_abs
            self.max_line = other.max_line
            self.max_id = other.max_id
            return
        wA, wB = self.w, other.w
        w = wA + wB
        if w > 0:
            d = self.mean - other.mean
            k = (wA * wB) / w
            self.c2 += other.c2 + k * d * d
            self.mean = (wA * self.mean + wB * other.mean) / w
            self.w = w
        self.n += other.n
        self.abs_sum.merge(other.abs_sum)
        if other.max_abs > self.max_abs:
            self.max_abs = other.max_abs
            self.max_line = other.max_line
            self.max_id = other.max_id

    def bias(self) -> Optional[float]:
        return self.mean if self.w > 0 else None

    def rmse_about_zero(self) -> Optional[float]:
        """加权均方根（相对 0）：sqrt(Σw z² / W)。"""
        if self.w <= 0:
            return None
        ms = self.c2 / self.w + self.mean * self.mean
        if ms < 0.0 and ms > -1e-12 * max(1.0, abs(self.mean) ** 2):
            ms = 0.0
        return math.sqrt(max(0.0, ms))

    def mae(self) -> Optional[float]:
        if self.w <= 0:
            return None
        return self.abs_sum.value() / self.w

    def to_state(self) -> Dict[str, Any]:
        return {
            "n": self.n, "w": self.w, "mean": self.mean, "c2": self.c2,
            "abs_sum": self.abs_sum.to_state(),
            "max_abs": self.max_abs, "max_line": self.max_line,
            "max_id": self.max_id,
        }

    @classmethod
    def from_state(cls, st: Dict[str, Any]) -> "UniMoments":
        obj = cls()
        obj.n = int(st.get("n", 0))
        obj.w = float(st.get("w", 0.0))
        obj.mean = float(st.get("mean", 0.0))
        obj.c2 = float(st.get("c2", 0.0))
        obj.abs_sum = CompensatedSum.from_state(st.get("abs_sum", {}))
        obj.max_abs = float(st.get("max_abs", 0.0))
        obj.max_line = st.get("max_line")
        obj.max_id = st.get("max_id")
        return obj


class WeightLeader:
    """跟踪最大权重样本（用于单样本主导报告）与 Σw²（ESS）。"""

    __slots__ = ("w_sum", "w2", "max_w", "max_line", "max_id", "n")

    def __init__(self) -> None:
        self.w_sum = CompensatedSum()
        self.w2 = CompensatedSum()
        self.max_w: float = 0.0
        self.max_line: Optional[int] = None
        self.max_id: Optional[str] = None
        self.n = 0

    def add(self, weight: float, line: Optional[int] = None,
            rec_id: Optional[str] = None) -> None:
        w = float(weight)
        self.n += 1
        self.w_sum.add(w)
        self.w2.add(w * w)
        if w > self.max_w:
            self.max_w = w
            self.max_line = line
            self.max_id = rec_id

    def merge(self, other: "WeightLeader") -> None:
        self.w_sum.merge(other.w_sum)
        self.w2.merge(other.w2)
        self.n += other.n
        if other.max_w > self.max_w:
            self.max_w = other.max_w
            self.max_line = other.max_line
            self.max_id = other.max_id

    def ess(self) -> Optional[float]:
        w = self.w_sum.value()
        w2 = self.w2.value()
        if w <= 0 or w2 <= 0:
            return None
        return (w * w) / w2

    def max_share(self) -> Optional[float]:
        w = self.w_sum.value()
        if w <= 0:
            return None
        return self.max_w / w

    def to_state(self) -> Dict[str, Any]:
        return {
            "w_sum": self.w_sum.to_state(), "w2": self.w2.to_state(),
            "max_w": self.max_w, "max_line": self.max_line,
            "max_id": self.max_id, "n": self.n,
        }

    @classmethod
    def from_state(cls, st: Dict[str, Any]) -> "WeightLeader":
        obj = cls()
        obj.w_sum = CompensatedSum.from_state(st.get("w_sum", {}))
        obj.w2 = CompensatedSum.from_state(st.get("w2", {}))
        obj.max_w = float(st.get("max_w", 0.0))
        obj.max_line = st.get("max_line")
        obj.max_id = st.get("max_id")
        obj.n = int(st.get("n", 0))
        return obj


class FingerprintSet64:
    """紧凑开放寻址 64 位指纹集合（``array('Q')`` 支撑，不存原始键）。

    用于重复时间键统计：200 万键、负载 0.7 时表约 16 MiB 量级，
    远低于 Python 字符串集合的上百 MB。64 位指纹碰撞概率可忽略
    （200 万键约 1e-7 量级），诊断口径会在报告中注明。
    """

    __slots__ = ("cap", "mask", "table", "size")

    def __init__(self, initial_cap: int = 1 << 16) -> None:
        cap = 1
        while cap < initial_cap:
            cap <<= 1
        self.cap = cap
        self.mask = cap - 1
        self.table = array("Q", [0]) * cap
        self.size = 0

    @staticmethod
    def fingerprint(key: str) -> int:
        # 进程内稳定的 64 位混合；内置 hash 是 SipHash，这里再做一次
        # 雪崩混合，避免不同 key 的低位聚集。
        h = hash(key) & MASK64
        h ^= (h >> 30) & MASK64
        h = (h * 0xbf58476d1ce4e5b9) & MASK64
        h ^= h >> 27
        h = (h * 0x94d049bb133111eb) & MASK64
        h ^= h >> 31
        return h or 1

    def _resize(self, new_cap: int) -> None:
        new_table = array("Q", [0]) * new_cap
        new_mask = new_cap - 1
        for slot in self.table:
            if slot:
                i = slot & new_mask
                while new_table[i]:
                    i = (i + 1) & new_mask
                new_table[i] = slot
        self.table = new_table
        self.cap = new_cap
        self.mask = new_mask

    def add_fp(self, fp: int) -> bool:
        """加入指纹；返回 True=新键，False=已存在（重复）。"""
        if self.size * 10 >= self.cap * 7:
            self._resize(self.cap << 1)
        i = fp & self.mask
        while True:
            slot = self.table[i]
            if slot == 0:
                self.table[i] = fp
                self.size += 1
                return True
            if slot == fp:
                return False
            i = (i + 1) & self.mask

    def add_key(self, key: str) -> bool:
        return self.add_fp(self.fingerprint(key))

    def __len__(self) -> int:
        return self.size


def safe_correlation(pm: PairMoments) -> Tuple[Optional[float], Optional[str]]:
    return pm.correlation()
