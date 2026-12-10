"""分析编排：把流式 ParsedRow 喂进可合并的 CheckState，并产出报告。

统计口径（与 README / 验收脚本一致）
------------------------------------
* ``raw_readings`` ：两个读数 x、y 本身的加权 Pearson —— 经典“成对读数相关”，
  用稳定中心矩计算，不再走原始矩相减。
* ``absolute_deviation``：``ex=x-b``、``ey=y-b`` 的加权 Pearson，
  对“基准整体平移”严格不变。
* ``relative_deviation``（校准主指标）：``u=(x-b)/b``、``v=(y-b)/b``
  的加权 Pearson。各工位基准相差很多个数量级时，只有归一化到自身基准
  之后，跨工位合并的相关程度才是可比较、不会被大基准的抵消吃掉的。
* 误差块给出相对基准的带符号偏差（bias）、RMSE、MAE、最大绝对误差，
  以及相对基准的同名量；另有两读数互差 ``x-y`` 的一致性指标。
"""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass
from typing import Any, Dict, Iterable, List, Optional, Tuple

from .accum import (
    FingerprintSet64,
    PairMoments,
    UniMoments,
    WeightLeader,
)
from .ingest import ParsedRow, iter_records

STATE_FORMAT = "calcheck-state/v1"
BUNDLE_FORMAT = "calcheck-bundle/v1"


def q12(x: Any) -> Any:
    """报告输出统一截到 12 位有效数字（相对舍入 ~5e-13），便于分片比对。"""
    if x is None or isinstance(x, bool):
        return x
    if isinstance(x, int):
        return x
    if isinstance(x, float):
        if not math.isfinite(x):
            return None
        return float(f"{x:.12g}")
    return x


def _corr_block(pm: PairMoments) -> Dict[str, Any]:
    r, reason = pm.correlation()
    return {
        "r": q12(r),
        "status": "ok" if r is not None else "undefined",
        "reason": reason,
        "n": pm.n,
        "weight_sum": q12(pm.w),
    }


def _uni_block(u: UniMoments) -> Dict[str, Any]:
    return {
        "n": u.n,
        "weight_sum": q12(u.w),
        "bias": q12(u.bias()),
        "rmse": q12(u.rmse_about_zero()),
        "mae": q12(u.mae()),
        "max_abs": q12(u.max_abs if u.n else None),
        "max_line": u.max_line,
        "max_record_id": u.max_id,
    }


def _weight_block(leader: WeightLeader) -> Dict[str, Any]:
    return {
        "n": leader.n,
        "weight_sum": q12(leader.w_sum.value() if leader.n else 0.0),
        "ess": q12(leader.ess()),
        "max_weight": q12(leader.max_w if leader.n else None),
        "max_share": q12(leader.max_share()),
        "max_line": leader.max_line,
        "max_record_id": leader.max_id,
    }


class StationState:
    """单个工位的全部可合并状态。"""

    __slots__ = (
        "name", "rows", "valid", "raw", "dev", "rel",
        "err_x", "err_y", "rel_x", "rel_y", "pair_d", "pair_q",
        "leader", "base_n", "base_min", "base_max",
    )

    def __init__(self, name: str) -> None:
        self.name = name
        self.rows = 0
        self.valid = 0
        self.raw = PairMoments()
        self.dev = PairMoments()
        self.rel = PairMoments()
        self.err_x = UniMoments()
        self.err_y = UniMoments()
        self.rel_x = UniMoments()
        self.rel_y = UniMoments()
        self.pair_d = UniMoments()
        self.pair_q = UniMoments()
        self.leader = WeightLeader()
        self.base_n = 0
        self.base_min: Optional[float] = None
        self.base_max: Optional[float] = None

    def add(self, rec: ParsedRow, w: float) -> None:
        self.rows += 1
        self.valid += 1
        x, y, b = rec.x, rec.y, rec.base
        self.raw.add(x, y, w, )
        self.leader.add(w, rec.line, rec.rec_id)
        self.pair_d.add(x - y, w, rec.line, rec.rec_id)
        if b is not None and math.isfinite(b):
            self.base_n += 1
            self.base_min = b if self.base_min is None else min(self.base_min, b)
            self.base_max = b if self.base_max is None else max(self.base_max, b)
            ex = x - b
            ey = y - b
            self.dev.add(ex, ey, w)
            self.err_x.add(ex, w, rec.line, rec.rec_id)
            self.err_y.add(ey, w, rec.line, rec.rec_id)
            if b != 0.0:
                u = ex / b
                v = ey / b
                self.rel.add(u, v, w)
                self.rel_x.add(u, w, rec.line, rec.rec_id)
                self.rel_y.add(v, w, rec.line, rec.rec_id)
                self.pair_q.add((x - y) / abs(b), w, rec.line, rec.rec_id)

    def merge(self, other: "StationState") -> None:
        self.rows += other.rows
        self.valid += other.valid
        self.raw.merge(other.raw)
        self.dev.merge(other.dev)
        self.rel.merge(other.rel)
        self.err_x.merge(other.err_x)
        self.err_y.merge(other.err_y)
        self.rel_x.merge(other.rel_x)
        self.rel_y.merge(other.rel_y)
        self.pair_d.merge(other.pair_d)
        self.pair_q.merge(other.pair_q)
        self.leader.merge(other.leader)
        self.base_n += other.base_n
        if other.base_min is not None:
            self.base_min = other.base_min if self.base_min is None else min(self.base_min, other.base_min)
        if other.base_max is not None:
            self.base_max = other.base_max if self.base_max is None else max(self.base_max, other.base_max)

    def to_state(self) -> Dict[str, Any]:
        return {
            "name": self.name, "rows": self.rows, "valid": self.valid,
            "raw": self.raw.to_state(), "dev": self.dev.to_state(),
            "rel": self.rel.to_state(),
            "err_x": self.err_x.to_state(), "err_y": self.err_y.to_state(),
            "rel_x": self.rel_x.to_state(), "rel_y": self.rel_y.to_state(),
            "pair_d": self.pair_d.to_state(), "pair_q": self.pair_q.to_state(),
            "leader": self.leader.to_state(),
            "base_n": self.base_n, "base_min": self.base_min, "base_max": self.base_max,
        }

    @classmethod
    def from_state(cls, st: Dict[str, Any]) -> "StationState":
        obj = cls(st["name"])
        obj.rows = int(st.get("rows", 0))
        obj.valid = int(st.get("valid", 0))
        obj.raw = PairMoments.from_state(st["raw"])
        obj.dev = PairMoments.from_state(st["dev"])
        obj.rel = PairMoments.from_state(st["rel"])
        obj.err_x = UniMoments.from_state(st["err_x"])
        obj.err_y = UniMoments.from_state(st["err_y"])
        obj.rel_x = UniMoments.from_state(st["rel_x"])
        obj.rel_y = UniMoments.from_state(st["rel_y"])
        obj.pair_d = UniMoments.from_state(st["pair_d"])
        obj.pair_q = UniMoments.from_state(st["pair_q"])
        obj.leader = WeightLeader.from_state(st["leader"])
        obj.base_n = int(st.get("base_n", 0))
        obj.base_min = st.get("base_min")
        obj.base_max = st.get("base_max")
        return obj

    def report(self, dominant_threshold: float) -> Dict[str, Any]:
        slope, intercept = self.raw.regression()
        orders = None
        if self.base_min and self.base_max and self.base_min > 0 and self.base_max > 0:
            orders = math.log10(self.base_max / self.base_min)
        return {
            "station": self.name,
            "rows": self.rows,
            "valid_records": self.valid,
            "baseline_records": self.base_n,
            "baseline_min": q12(self.base_min),
            "baseline_max": q12(self.base_max),
            "baseline_scale_orders": q12(orders),
            "correlation": {
                "raw_readings": _corr_block(self.raw),
                "absolute_deviation": _corr_block(self.dev),
                "relative_deviation": _corr_block(self.rel),
            },
            "fit_raw": {"slope": q12(slope), "intercept": q12(intercept)},
            "errors": {
                "x_vs_baseline": _uni_block(self.err_x),
                "y_vs_baseline": _uni_block(self.err_y),
                "relative_x": _uni_block(self.rel_x),
                "relative_y": _uni_block(self.rel_y),
                "pair_disagreement": _uni_block(self.pair_d),
                "relative_pair_disagreement": _uni_block(self.pair_q),
            },
            "weights": _weight_block(self.leader),
            "dominance": dominance(self.leader, dominant_threshold),
        }


def dominance(leader: WeightLeader, threshold: float) -> Dict[str, Any]:
    share = leader.max_share()
    ess = leader.ess()
    if share is None:
        return {"flag": False, "level": "no_data", "threshold": threshold,
                "max_share": None, "ess": None, "message": "无有效权重记录。"}
    if share >= 0.95:
        level = "critical"
    elif share >= threshold:
        level = "dominant"
    else:
        level = "balanced"
    flag = share >= threshold
    loc = f"第 {leader.max_line} 行" if leader.max_line is not None else "未知行"
    if leader.max_id:
        loc += f"（记录号 {leader.max_id}）"
    pct = share * 100.0
    if level == "critical":
        msg = (f"单样本极端主导：{loc} 的权重占总权重 {pct:.6f}%，"
               f"有效样本量 ESS≈{ess:.4g}；几乎全部信息来自这一个样本，"
               f"相关与误差指标实质上由它决定，不能代表整批数据。")
    elif level == "dominant":
        msg = (f"权重集中：{loc} 占总权重 {pct:.4f}%（≥ 阈值 {threshold:.0%}），"
               f"ESS≈{ess:.4g}；结论主要受该样本影响，请核对该记录。")
    else:
        msg = f"权重分布相对均衡：最大单样本占比 {pct:.3f}%，ESS≈{ess:.4g}。"
    return {
        "flag": flag, "level": level, "threshold": threshold,
        "max_share": q12(share), "ess": q12(ess),
        "max_line": leader.max_line, "max_record_id": leader.max_id,
        "message": msg,
    }


class CheckState:
    """一次核对的全部可变状态；可逐行 add，也可与另一个状态 merge。"""

    def __init__(self, dominant_threshold: float = 0.5,
                 track_duplicates: bool = True,
                 max_diagnostics: int = 20) -> None:
        self.dominant_threshold = dominant_threshold
        self.track_duplicates = track_duplicates
        self.max_diagnostics = max_diagnostics
        self.counts: Dict[str, int] = {
            "data_rows": 0,              # 非空数据行（不含表头）
            "blank_lines": 0,
            "unparsable_records": 0,     # JSON 整行无法解析等
            "paired_complete": 0,        # x、y 都是 ok
            "baseline_present": 0,       # base 解析 ok
            "baseline_zero": 0,
            "missing_x": 0,
            "missing_y": 0,
            "missing_base": 0,
            "missing_weight_cell": 0,    # 权重列存在但单元格空/缺测标记
            "weight_column_absent_rows": 0,
            "bad_x": 0, "bad_y": 0, "bad_base": 0, "bad_weight": 0,
            "weight_invalid": 0,
            "weight_defaulted": 0,
            "zero_weight": 0,
            "valid_records": 0,          # 成对完整且权重可用 -> 进入核心统计
            "relative_records": 0,       # 其中基准可用且非零 -> 相对指标
            "duplicate_extra": 0,        # 同 工位+时间 重复出现的行数
            "duplicate_keys": 0,         # 去重后的键数（指纹口径）
        }
        self.global_raw = PairMoments()
        self.global_dev = PairMoments()
        self.global_rel = PairMoments()
        self.err_x = UniMoments()
        self.err_y = UniMoments()
        self.rel_x = UniMoments()
        self.rel_y = UniMoments()
        self.pair_d = UniMoments()
        self.pair_q = UniMoments()
        self.leader = WeightLeader()
        self.stations: Dict[str, StationState] = {}
        self.diagnostics: List[Dict[str, Any]] = []
        self.diagnostic_total = 0
        self.dup_set = FingerprintSet64() if track_duplicates else None

    # ------------------------------------------------------------------ add
    def _diagnose(self, line: int, kind: str, detail: str, raw: str = "") -> None:
        self.diagnostic_total += 1
        if len(self.diagnostics) < self.max_diagnostics:
            self.diagnostics.append(
                {"line": line, "kind": kind, "detail": detail, "raw": raw[:200]})

    def add_record(self, rec: ParsedRow) -> None:
        st = rec.status
        if st.get("_blank") == "blank":
            self.counts["blank_lines"] += 1
            return
        if st.get("_json"):
            self.counts["data_rows"] += 1
            self.counts["unparsable_records"] += 1
            self._diagnose(rec.line, "unparsable_record",
                           f"记录无法解析（{st['_json']}）", rec.raw)
            return

        self.counts["data_rows"] += 1

        # 字段级计数
        for canon, cnt_key in (("x", "missing_x"), ("y", "missing_y"),
                               ("base", "missing_base")):
            s = st.get(canon, "absent")
            if s == "missing":
                self.counts[cnt_key] += 1
            elif s == "bad":
                self.counts[f"bad_{canon}"] += 1
                self._diagnose(rec.line, f"bad_{canon}",
                               f"{canon} 数值无法解析: {self._raw_cell(rec, canon)}",
                               rec.raw)
        w_status = st.get("weight", "absent")
        if w_status == "missing":
            self.counts["missing_weight_cell"] += 1
        elif w_status == "absent":
            self.counts["weight_column_absent_rows"] += 1
        elif w_status == "bad":
            self.counts["bad_weight"] += 1
            self._diagnose(rec.line, "bad_weight",
                           f"weight 数值无法解析: {self._raw_cell(rec, 'weight')}",
                           rec.raw)

        if rec.base is not None:
            self.counts["baseline_present"] += 1
            if rec.base == 0.0:
                self.counts["baseline_zero"] += 1

        pair_ok = st.get("x") == "ok" and st.get("y") == "ok" and rec.x is not None and rec.y is not None
        if pair_ok:
            self.counts["paired_complete"] += 1

        # 权重解析与缺省
        if w_status == "ok" and rec.weight is not None:
            w = float(rec.weight)
            if not math.isfinite(w) or w < 0:
                self.counts["weight_invalid"] += 1
                self._diagnose(rec.line, "bad_weight",
                               f"权重非有限或为负: {rec.weight}", rec.raw)
                return
        elif w_status in ("missing", "absent"):
            w = 1.0
            self.counts["weight_defaulted"] += 1
        else:  # bad
            self.counts["weight_invalid"] += 1
            return

        if w == 0.0:
            self.counts["zero_weight"] += 1

        # 重复时间键（工位 + 时间；缺时间用行号占位，不制造假重复）
        if self.dup_set is not None and rec.time is not None:
            key = f"{rec.station or '__ALL__'}\x1f{rec.time}"
            if not self.dup_set.add_key(key):
                self.counts["duplicate_extra"] += 1
            self.counts["duplicate_keys"] = len(self.dup_set)

        if not pair_ok:
            return

        self.counts["valid_records"] += 1
        # 每行只更新其所属工位的状态；全局统计在定稿 / 序列化时由
        # 全部工位合并得到（工位对行是互斥划分，合并即统一读取结论），
        # 这样热路径上的累加器更新量减半，且全局与分工位天然一致。
        name = rec.station or "__ALL__"
        station = self.stations.get(name)
        if station is None:
            station = StationState(name)
            self.stations[name] = station
        station.add(rec, w)
        if rec.base is not None and math.isfinite(rec.base) and rec.base != 0.0:
            self.counts["relative_records"] += 1

    def build_global(self) -> None:
        """把所有工位状态合并成全局充分统计量（幂等）。"""
        self.global_raw = PairMoments()
        self.global_dev = PairMoments()
        self.global_rel = PairMoments()
        self.err_x = UniMoments()
        self.err_y = UniMoments()
        self.rel_x = UniMoments()
        self.rel_y = UniMoments()
        self.pair_d = UniMoments()
        self.pair_q = UniMoments()
        self.leader = WeightLeader()
        for st in self.stations.values():
            self.global_raw.merge(st.raw)
            self.global_dev.merge(st.dev)
            self.global_rel.merge(st.rel)
            self.err_x.merge(st.err_x)
            self.err_y.merge(st.err_y)
            self.rel_x.merge(st.rel_x)
            self.rel_y.merge(st.rel_y)
            self.pair_d.merge(st.pair_d)
            self.pair_q.merge(st.pair_q)
            self.leader.merge(st.leader)

    @staticmethod
    def _raw_cell(rec: ParsedRow, canon: str) -> str:
        # ParsedRow 不保留逐字段原始串；raw 是整行，诊断里给整行即可。
        return rec.raw[:120]

    # ---------------------------------------------------------------- merge
    def merge(self, other: "CheckState") -> None:
        for k, v in other.counts.items():
            self.counts[k] = self.counts.get(k, 0) + v
        for name, st in other.stations.items():
            if name in self.stations:
                self.stations[name].merge(st)
            else:
                # 拷贝一份属于 self 的工位状态，避免别名挂载后在后续
                # merge 中原地修改调用方仍在使用的源状态。
                fresh = StationState(st.name)
                fresh.merge(st)
                self.stations[name] = fresh
        self.diagnostic_total += other.diagnostic_total
        for d in other.diagnostics:
            if len(self.diagnostics) < self.max_diagnostics:
                self.diagnostics.append(d)
        # 指纹表不跨进程/分片合并；重复计数按分片口径相加。
        # 全局矩由合并后的工位状态重建，保证与分工位同源。
        self.build_global()

    # --------------------------------------------------------- serialization
    def to_state(self) -> Dict[str, Any]:
        self.build_global()
        return {
            "format": STATE_FORMAT,
            "dominant_threshold": self.dominant_threshold,
            "track_duplicates": self.track_duplicates,
            "max_diagnostics": self.max_diagnostics,
            "counts": dict(self.counts),
            "global_raw": self.global_raw.to_state(),
            "global_dev": self.global_dev.to_state(),
            "global_rel": self.global_rel.to_state(),
            "err_x": self.err_x.to_state(),
            "err_y": self.err_y.to_state(),
            "rel_x": self.rel_x.to_state(),
            "rel_y": self.rel_y.to_state(),
            "pair_d": self.pair_d.to_state(),
            "pair_q": self.pair_q.to_state(),
            "leader": self.leader.to_state(),
            "stations": {k: v.to_state() for k, v in self.stations.items()},
            "diagnostics": list(self.diagnostics),
            "diagnostic_total": self.diagnostic_total,
        }

    @classmethod
    def from_state(cls, st: Dict[str, Any]) -> "CheckState":
        obj = cls(
            dominant_threshold=float(st.get("dominant_threshold", 0.5)),
            track_duplicates=bool(st.get("track_duplicates", True)),
            max_diagnostics=int(st.get("max_diagnostics", 20)),
        )
        obj.dup_set = None  # 合并产物不重建指纹表
        obj.counts = {k: int(v) for k, v in st.get("counts", {}).items()}
        obj.global_raw = PairMoments.from_state(st["global_raw"])
        obj.global_dev = PairMoments.from_state(st["global_dev"])
        obj.global_rel = PairMoments.from_state(st["global_rel"])
        obj.err_x = UniMoments.from_state(st["err_x"])
        obj.err_y = UniMoments.from_state(st["err_y"])
        obj.rel_x = UniMoments.from_state(st["rel_x"])
        obj.rel_y = UniMoments.from_state(st["rel_y"])
        obj.pair_d = UniMoments.from_state(st["pair_d"])
        obj.pair_q = UniMoments.from_state(st["pair_q"])
        obj.leader = WeightLeader.from_state(st["leader"])
        obj.stations = {
            name: StationState.from_state(sst)
            for name, sst in st.get("stations", {}).items()
        }
        obj.diagnostics = list(st.get("diagnostics", []))
        obj.diagnostic_total = int(st.get("diagnostic_total", len(obj.diagnostics)))
        return obj


def analyze_iterable(records: Iterable[ParsedRow],
                     dominant_threshold: float = 0.5,
                     track_duplicates: bool = True) -> CheckState:
    state = CheckState(dominant_threshold=dominant_threshold,
                       track_duplicates=track_duplicates)
    for rec in records:
        state.add_record(rec)
    return state


def analyze_file(path: str, fmt: str = "auto",
                 overrides: Optional[Dict[str, str]] = None,
                 delimiter: str = ",", encoding: str = "auto",
                 dominant_threshold: float = 0.5,
                 track_duplicates: bool = True) -> CheckState:
    state = CheckState(dominant_threshold=dominant_threshold,
                       track_duplicates=track_duplicates)
    for rec in iter_records(path, fmt=fmt, overrides=overrides,
                            delimiter=delimiter, encoding=encoding):
        state.add_record(rec)
    return state


def finalize_report(state: CheckState, source: Optional[Dict[str, Any]] = None,
                    memory: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    state.build_global()
    slope, intercept = state.global_raw.regression()
    dom = dominance(state.leader, state.dominant_threshold)

    warnings: List[str] = []
    for label, pm in (("两个读数原始值", state.global_raw),
                       ("绝对基准偏差", state.global_dev),
                       ("基准相对偏差", state.global_rel)):
        r, reason = pm.correlation()
        if r is None:
            warnings.append(f"{label}的相关程度无法计算（{reason}）：方差为零或样本不足，"
                             f"报告为 undefined 而不是 0。")
    if dom["flag"]:
        warnings.append(dom["message"])
    if state.counts["weight_invalid"]:
        warnings.append(f"{state.counts['weight_invalid']} 条记录权重非法，已排除出统计。")
    if state.diagnostic_total:
        warnings.append(f"共 {state.diagnostic_total} 条记录存在解析/字段问题，"
                        f"报告仅展示前 {len(state.diagnostics)} 条诊断。")

    stations = [
        st.report(state.dominant_threshold)
        for st in sorted(state.stations.values(), key=lambda s: s.name)
    ]

    dup_mode = "fingerprint64-compact" if state.dup_set is not None else "off"
    report: Dict[str, Any] = {
        "tool": "calcheck",
        "version": "1.0.0",
        "source": source or {},
        "options": {
            "dominant_threshold": state.dominant_threshold,
            "duplicate_tracking": dup_mode,
        },
        "counts": dict(state.counts),
        "correlation": {
            "primary": "relative_deviation",
            "raw_readings": _corr_block(state.global_raw),
            "absolute_deviation": _corr_block(state.global_dev),
            "relative_deviation": _corr_block(state.global_rel),
        },
        "fit_raw": {"slope": q12(slope), "intercept": q12(intercept)},
        "errors": {
            "x_vs_baseline": _uni_block(state.err_x),
            "y_vs_baseline": _uni_block(state.err_y),
            "relative_x": _uni_block(state.rel_x),
            "relative_y": _uni_block(state.rel_y),
            "pair_disagreement": _uni_block(state.pair_d),
            "relative_pair_disagreement": _uni_block(state.pair_q),
        },
        "weights": _weight_block(state.leader),
        "dominance": dom,
        "stations": stations,
        "diagnostics": list(state.diagnostics),
        "diagnostic_total": state.diagnostic_total,
        "warnings": warnings,
    }
    if memory is not None:
        report["memory"] = memory
    return report


def make_bundle(state: CheckState, report: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "format": BUNDLE_FORMAT,
        "state_format": STATE_FORMAT,
        "state": state.to_state(),
        "report": report,
    }


def merge_bundles(bundles: Iterable[Dict[str, Any]],
                  dominant_threshold: Optional[float] = None) -> CheckState:
    merged: Optional[CheckState] = None
    for bundle in bundles:
        st = CheckState.from_state(bundle["state"])
        if dominant_threshold is not None:
            st.dominant_threshold = dominant_threshold
        if merged is None:
            merged = st
        else:
            merged.merge(st)
    if merged is None:
        merged = CheckState()
    return merged
