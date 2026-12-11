"""印色检测离线批处理 —— 确定性数值内核。

口径约定（全仓库唯一事实来源）：

* 每条样本是一段不等长的配对序列 ``(readings[j], references[j])``，
  ``valid[j]`` 为 True 表示该位置已测且读数/参考都有限。
* 校准是一元仿射变换 ``calibrated = gain * reading + offset``。
  每段的误差与校准后序列一律用**同一初始参数** theta0 计算，
  与批次如何切分、样本顺序、进程数、回执重复无关。
* 整批结束后只做**一次**更新：对所有去重后有效位置做最小二乘
  ``reference ~ gain * reading + offset``。更新所需的二阶矩用
  可合并的稳定矩（parallel Welford 形式）累加，因此分块/分进程的
  归并结果只相差浮点舍入（远小于 1e-5）。
* 缺测位置（缺测标记、null、NaN/Inf）既不进入段误差，也不进入更新。
"""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass, field
from typing import Any, Iterable, Iterator, Optional, Sequence

# 验收口径要求的偏差上限（十万分之一）。内部自检用更紧的阈值。
ACCEPT_TOL = 1e-5
INTERNAL_TOL = 1e-9


class RecordError(ValueError):
    """输入记录不符合数据契约。"""


# ---------------------------------------------------------------------------
# 数据类型
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class Calibration:
    gain: float
    offset: float

    def apply(self, x: float) -> float:
        return self.gain * x + self.offset

    def pair(self) -> tuple[float, float]:
        return (self.gain, self.offset)

    def to_dict(self) -> dict[str, float]:
        return {"gain": self.gain, "offset": self.offset}

    @classmethod
    def from_dict(cls, d: Mapping_like) -> "Calibration":
        return cls(float(d["gain"]), float(d["offset"]))


# 仅用于类型提示，避免在签名里写 typing.Mapping 的导入噪音。
Mapping_like = Any


@dataclass(frozen=True)
class Segment:
    """一条规范化后的样本段。"""

    sample_id: str
    readings: tuple[float, ...]
    references: tuple[float, ...]
    valid: tuple[bool, ...]
    issues: tuple[str, ...] = ()

    @property
    def length(self) -> int:
        return len(self.readings)

    @property
    def valid_count(self) -> int:
        return sum(1 for v in self.valid if v)


@dataclass(frozen=True)
class ErrorMetrics:
    n: int
    bias: Optional[float]      # mean(calibrated - reference)
    mae: Optional[float]
    rmse: Optional[float]
    max_abs: Optional[float]

    def to_dict(self) -> dict[str, Optional[float]]:
        return {
            "n": self.n,
            "bias": self.bias,
            "mae": self.mae,
            "rmse": self.rmse,
            "max_abs": self.max_abs,
        }


@dataclass(frozen=True)
class SampleResult:
    sample_id: str
    length: int
    valid_count: int
    missing_count: int
    calibration: Calibration
    calibrated: tuple[Optional[float], ...]
    metrics: ErrorMetrics
    status: str  # "ok" | "no_valid_measurements"

    def to_dict(self) -> dict[str, Any]:
        return {
            "sample_id": self.sample_id,
            "length": self.length,
            "valid_count": self.valid_count,
            "missing_count": self.missing_count,
            "status": self.status,
            "calibration": self.calibration.to_dict(),
            "metrics": self.metrics.to_dict(),
            "calibrated": list(self.calibrated),
        }


@dataclass
class FitInfo:
    applied: bool
    reason: str
    n_points: int
    gain: Optional[float] = None
    offset: Optional[float] = None
    cxx: float = 0.0
    cxy: float = 0.0
    cyy: float = 0.0
    r2: Optional[float] = None
    sse_fit: Optional[float] = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "applied": self.applied,
            "reason": self.reason,
            "n_points": self.n_points,
            "gain": self.gain,
            "offset": self.offset,
            "cxx": self.cxx,
            "cxy": self.cxy,
            "cyy": self.cyy,
            "r2": self.r2,
            "sse_fit": self.sse_fit,
        }


# ---------------------------------------------------------------------------
# 补偿求和与可合并矩统计
# ---------------------------------------------------------------------------

class CompensatedSum:
    """Neumaier 补偿求和，O(1) 内存，顺序误差极小。"""

    __slots__ = ("_sum", "_comp")

    def __init__(self) -> None:
        self._sum = 0.0
        self._comp = 0.0

    def add(self, x: float) -> None:
        t = self._sum + x
        if abs(self._sum) >= abs(x):
            self._comp += (self._sum - t) + x
        else:
            self._comp += (x - t) + self._sum
        self._sum = t

    def value(self) -> float:
        return self._sum + self._comp


class Moments:
    """二元配对 (x=reading, y=reference) 的稳定可合并矩。

    保存 ``n`` 与均值、以及中心化交叉矩：
    ``cxx=Σ(x-mx)^2, cxy=Σ(x-mx)(y-my), cyy=Σ(y-my)^2``。
    合并两个矩概要使用 Chan/并行 Welford 公式，满足结合律（仅差舍入），
    因此任意分块/进程/返回顺序得到同一更新。
    """

    __slots__ = ("n", "mx", "my", "cxx", "cxy", "cyy")

    def __init__(self) -> None:
        self.n = 0
        self.mx = 0.0
        self.my = 0.0
        self.cxx = 0.0
        self.cxy = 0.0
        self.cyy = 0.0

    def add_point(self, x: float, y: float) -> None:
        n0 = self.n
        n1 = n0 + 1
        dx = x - self.mx
        dy = y - self.my
        mx_new = self.mx + dx / n1
        my_new = self.my + dy / n1
        shift = n0 / n1
        self.cxx += dx * dx * shift
        self.cxy += dx * dy * shift
        self.cyy += dy * dy * shift
        self.mx = mx_new
        self.my = my_new
        self.n = n1

    def merge(self, other: "Moments") -> "Moments":
        if other.n == 0:
            return self
        if self.n == 0:
            self.n = other.n
            self.mx = other.mx
            self.my = other.my
            self.cxx = other.cxx
            self.cxy = other.cxy
            self.cyy = other.cyy
            return self
        n_a = self.n
        n_b = other.n
        n = n_a + n_b
        dx = other.mx - self.mx
        dy = other.my - self.my
        k = n_a * n_b / n
        self.mx = self.mx + dx * n_b / n
        self.my = self.my + dy * n_b / n
        self.cxx = self.cxx + other.cxx + dx * dx * k
        self.cxy = self.cxy + other.cxy + dx * dy * k
        self.cyy = self.cyy + other.cyy + dy * dy * k
        self.n = n
        return self

    def fit(self, fallback: Calibration) -> FitInfo:
        if self.n == 0:
            return FitInfo(False, "no_valid_points", 0)
        # 退化保护：读数几乎恒定（相对尺度）时无法稳健拟合斜率，
        # 保留初始参数并显式诊断，而不是产出巨大增益。
        scale = max(1.0, abs(self.mx))
        variance_x = self.cxx / self.n
        if self.cxx <= 0.0 or variance_x <= 1e-18 * scale * scale:
            return FitInfo(
                False,
                "constant_reading_keep_initial",
                self.n,
                gain=fallback.gain,
                offset=fallback.offset,
                cxx=self.cxx,
                cxy=self.cxy,
                cyy=self.cyy,
            )
        gain = self.cxy / self.cxx
        offset = self.my - gain * self.mx
        sse_fit = self.cyy - self.cxy * self.cxy / self.cxx
        if sse_fit < 0.0 and sse_fit > -1e-12 * max(1.0, self.cyy):
            sse_fit = 0.0
        r2: Optional[float] = None
        if self.cyy > 0.0:
            r2 = 1.0 - sse_fit / self.cyy
        return FitInfo(
            True,
            "least_squares",
            self.n,
            gain=gain,
            offset=offset,
            cxx=self.cxx,
            cxy=self.cxy,
            cyy=self.cyy,
            r2=r2,
            sse_fit=sse_fit,
        )

    def to_dict(self) -> dict[str, float]:
        return {
            "n": self.n,
            "mx": self.mx,
            "my": self.my,
            "cxx": self.cxx,
            "cxy": self.cxy,
            "cyy": self.cyy,
        }

    @classmethod
    def from_dict(cls, d: Mapping_like) -> "Moments":
        m = cls()
        m.n = int(d["n"])
        m.mx = float(d["mx"])
        m.my = float(d["my"])
        m.cxx = float(d["cxx"])
        m.cxy = float(d["cxy"])
        m.cyy = float(d["cyy"])
        return m


@dataclass
class Reduction:
    """一个归并单元的全部可加/可合并统计：更新矩 + theta0 下的误差总量。"""

    moments: Moments = field(default_factory=Moments)
    sum_err: float = 0.0
    sum_abs_err: float = 0.0
    sum_sq_err: float = 0.0
    max_abs_err: float = 0.0

    @property
    def n_points(self) -> int:
        return self.moments.n

    def merge(self, other: "Reduction") -> "Reduction":
        self.moments.merge(other.moments)
        self.sum_err += other.sum_err
        self.sum_abs_err += other.sum_abs_err
        self.sum_sq_err += other.sum_sq_err
        if other.max_abs_err > self.max_abs_err:
            self.max_abs_err = other.max_abs_err
        return self

    def pooled_metrics(self) -> dict[str, Optional[float]]:
        n = self.n_points
        if n == 0:
            return {"n_points": 0, "bias": None, "mae": None,
                    "rmse": None, "max_abs": None, "sse": 0.0}
        return {
            "n_points": n,
            "bias": self.sum_err / n,
            "mae": self.sum_abs_err / n,
            "rmse": math.sqrt(max(0.0, self.sum_sq_err / n)),
            "max_abs": self.max_abs_err,
            "sse": self.sum_sq_err,
        }

    def to_dict(self) -> dict[str, Any]:
        return {
            "moments": self.moments.to_dict(),
            "sum_err": self.sum_err,
            "sum_abs_err": self.sum_abs_err,
            "sum_sq_err": self.sum_sq_err,
            "max_abs_err": self.max_abs_err,
        }

    @classmethod
    def from_dict(cls, d: Mapping_like) -> "Reduction":
        return cls(
            moments=Moments.from_dict(d["moments"]),
            sum_err=float(d["sum_err"]),
            sum_abs_err=float(d["sum_abs_err"]),
            sum_sq_err=float(d["sum_sq_err"]),
            max_abs_err=float(d["max_abs_err"]),
        )


# ---------------------------------------------------------------------------
# 记录适配与指纹
# ---------------------------------------------------------------------------

_READING_KEYS = ("readings", "reading", "x", "values")
_REF_KEYS = ("references", "reference", "refs", "ref", "y", "target")
_ID_KEYS = ("sample_id", "id", "sid", "样本编号")


def _first_key(rec: dict[str, Any], keys: Sequence[str]) -> Any:
    for k in keys:
        if k in rec and rec[k] is not None:
            return rec[k]
    return None


def _to_float(v: Any) -> Optional[float]:
    if v is None or isinstance(v, bool):
        return float(v) if isinstance(v, bool) else None
    if isinstance(v, (int, float)):
        f = float(v)
        return f if math.isfinite(f) else None
    if isinstance(v, str):
        s = v.strip()
        if not s:
            return None
        try:
            f = float(s)
        except ValueError:
            return None
        return f if math.isfinite(f) else None
    return None


def _is_scalar(v: Any) -> bool:
    return isinstance(v, (int, float, str, bool))


def content_fingerprint(rec: dict[str, Any]) -> str:
    """回执内容指纹：规范化 JSON 后 sha256。

    只依赖数据内容，与键顺序、空格、到达次序无关；相同回执重复送达时
    指纹一致，载荷不同（哪怕只改一个位置）指纹不同。
    """
    blob = json.dumps(rec, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False, default=str)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def segment_from_record(rec: dict[str, Any]) -> Segment:
    """把外部回执 dict 规范化为 :class:`Segment`。

    支持的契约（字段名取第一个命中的）：

    * 编号：``sample_id`` / ``id`` / ``sid``（统一转成字符串保留原值）。
    * 读数：``readings``（序列；也接受标量，视为长度 1 的段）。
    * 参考值：``references``（等长序列；标量则广播到整段）。
    * 缺测标记：``missing``（序列，1/True=该位置缺测）或
      ``missing_indices``（缺测位置下标列表）；
      或 ``mask`` / ``valid_mask``（序列，1/True=有效）。
    * 读数/参考为 null 或非有限数的位置一律按缺测处理。
    """
    if not isinstance(rec, dict):
        raise RecordError(f"记录必须是 JSON 对象，实际为 {type(rec).__name__}")

    raw_id = _first_key(rec, _ID_KEYS)
    if raw_id is None or (isinstance(raw_id, str) and not raw_id.strip()):
        raise RecordError("记录缺少稳定样本编号（sample_id/id/sid）")
    sample_id = str(raw_id)

    x_raw = _first_key(rec, _READING_KEYS)
    y_raw = _first_key(rec, _REF_KEYS)
    if x_raw is None:
        raise RecordError(f"样本 {sample_id} 缺少读数序列（readings）")
    if y_raw is None:
        raise RecordError(f"样本 {sample_id} 缺少参考值序列（references）")

    if _is_scalar(x_raw):
        xs_raw = [x_raw]
    else:
        try:
            xs_raw = list(x_raw)
        except TypeError as exc:
            raise RecordError(f"样本 {sample_id} 的 readings 不是序列") from exc

    if _is_scalar(y_raw):
        ys_raw = [y_raw] * len(xs_raw)
    else:
        try:
            ys_raw = list(y_raw)
        except TypeError as exc:
            raise RecordError(f"样本 {sample_id} 的 references 不是序列") from exc

    length = len(xs_raw)
    if len(ys_raw) != length:
        raise RecordError(
            f"样本 {sample_id} 读数长度 {length} 与参考值长度 {len(ys_raw)} 不一致"
        )
    if length == 0:
        raise RecordError(f"样本 {sample_id} 的读数段为空（长度 0）")

    # 标记解析。
    missing_flags = [False] * length
    mask_present = False
    mask_valid = [True] * length

    mf = rec.get("missing", rec.get("missing_flags"))
    if mf is not None:
        if isinstance(mf, (bool, int, float)):
            flag = bool(mf)
            missing_flags = [flag] * length
        else:
            seq = list(mf)
            if len(seq) != length:
                raise RecordError(
                    f"样本 {sample_id} 的 missing 标记长度 {len(seq)} "
                    f"与段长 {length} 不一致"
                )
            for j, item in enumerate(seq):
                if isinstance(item, str):
                    missing_flags[j] = item.strip().lower() in (
                        "1", "true", "yes", "y", "t", "缺测", "是"
                    )
                else:
                    missing_flags[j] = bool(item)

    mi = rec.get("missing_indices")
    if mi is not None:
        for idx in mi:
            j = int(idx)
            if not 0 <= j < length:
                raise RecordError(
                    f"样本 {sample_id} 的 missing_indices 含越界下标 {j}"
                )
            missing_flags[j] = True

    mk = rec.get("mask", rec.get("valid_mask", rec.get("valid")))
    if mk is not None:
        mask_present = True
        if isinstance(mk, (bool, int, float)):
            flag = bool(mk)
            mask_valid = [flag] * length
        else:
            seq = list(mk)
            if len(seq) != length:
                raise RecordError(
                    f"样本 {sample_id} 的 mask 长度 {len(seq)} "
                    f"与段长 {length} 不一致"
                )
            for j, item in enumerate(seq):
                if isinstance(item, str):
                    mask_valid[j] = item.strip().lower() in (
                        "1", "true", "yes", "y", "t", "有效", "已测"
                    )
                else:
                    mask_valid[j] = bool(item)

    readings: list[float] = []
    references: list[float] = []
    valid: list[bool] = []
    issues: list[str] = []

    for j in range(length):
        x = _to_float(xs_raw[j])
        y = _to_float(ys_raw[j])
        is_valid = (not missing_flags[j]) and (not mask_present or mask_valid[j])
        if x is None:
            is_valid = False
            if xs_raw[j] is not None:
                issues.append(f"unreadable_reading@{j}")
        if y is None:
            is_valid = False
            if ys_raw[j] is not None:
                issues.append(f"unreadable_reference@{j}")
        readings.append(x if x is not None else math.nan)
        references.append(y if y is not None else math.nan)
        valid.append(bool(is_valid))

    return Segment(
        sample_id=sample_id,
        readings=tuple(readings),
        references=tuple(references),
        valid=tuple(valid),
        issues=tuple(dict.fromkeys(issues)),
    )


# ---------------------------------------------------------------------------
# 单段评估
# ---------------------------------------------------------------------------

def evaluate_segment(seg: Segment, theta: Calibration) -> tuple[SampleResult, Reduction]:
    """用 theta 计算单段校准序列与误差，并产出该段的归并统计。

    逐位置按原始下标顺序计算；缺测位置输出 None，且不进入任何累加。
    """
    calibrated: list[Optional[float]] = [None] * seg.length
    metrics_se = CompensatedSum()
    metrics_sae = CompensatedSum()
    metrics_sse = CompensatedSum()
    max_abs = 0.0
    moments = Moments()

    for j in range(seg.length):
        if not seg.valid[j]:
            continue
        x = seg.readings[j]
        y = seg.references[j]
        c = theta.gain * x + theta.offset
        calibrated[j] = c
        e = c - y
        ae = abs(e)
        metrics_se.add(e)
        metrics_sae.add(ae)
        metrics_sse.add(e * e)
        if ae > max_abs:
            max_abs = ae
        moments.add_point(x, y)

    n = moments.n
    if n == 0:
        metrics = ErrorMetrics(0, None, None, None, None)
        status = "no_valid_measurements"
    else:
        se = metrics_se.value()
        sae = metrics_sae.value()
        sse = metrics_sse.value()
        metrics = ErrorMetrics(
            n=n,
            bias=se / n,
            mae=sae / n,
            rmse=math.sqrt(max(0.0, sse / n)),
            max_abs=max_abs,
        )
        status = "ok"

    result = SampleResult(
        sample_id=seg.sample_id,
        length=seg.length,
        valid_count=n,
        missing_count=seg.length - n,
        calibration=theta,
        calibrated=tuple(calibrated),
        metrics=metrics,
        status=status,
    )
    reduction = Reduction(
        moments=moments,
        sum_err=metrics_se.value(),
        sum_abs_err=metrics_sae.value(),
        sum_sq_err=metrics_sse.value(),
        max_abs_err=max_abs,
    )
    return result, reduction
