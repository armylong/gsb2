"""Sequential significance tests with strict repeated-look error control.

Two complementary engines are provided.

1. :class:`AlwaysValidSequential` -- an *anytime-valid* two-proportion test
   built from a mixture of bounded betting martingales.  Data are grouped into
   fine-grained contrast blocks (minimal ratio units of the design split);
   for every block with arm rate difference ``d in [-1, 1]`` and every fixed
   betting multiplier ``lam in [-1, 1]`` the wealth

   .. math::  M_n(\\lambda) = \\prod_{k\\le n} (1 + \\lambda d_k)

   is a non-negative martingale under the null ``p_control = p_treatment``
   (each block contrast has conditional mean zero, regardless of the unknown
   common baseline rate).  A fixed grid mixture ``E_n = \\sum w_j M_n(\\lambda_j)``
   is again a martingale, so by Ville's inequality

   .. math::  P_{H0}(\\exists n: E_n \\ge 1/\\alpha) \\le \\alpha.

   Therefore inspecting the result at *arbitrary* times (every day, every
   hour, adaptively) and stopping on crossing keeps the overall false
   positive rate at or below the nominal level -- no look schedule or
   alpha-spending plan is required.  The full state is JSON-serializable so
   a running experiment can be paused, persisted and resumed.

2. :class:`GroupSequentialTest` -- the classic planned-look design with
   Lan-DeMets alpha-spending (O'Brien-Fleming / Pocock / linear) and
   boundaries obtained by one-dimensional Gaussian recursion on the
   Brownian information process.  Use it when look times are pre-registered
   (e.g. fixed daily snapshots up to a planned horizon).

Both are pure standard library, deterministic and reproducible.
"""

from __future__ import annotations

import json
import math
from collections import deque
from dataclasses import dataclass, asdict, field
from fractions import Fraction
from typing import Any, Iterable, Optional, Sequence

from .mathx import norm_ppf, norm_sf

__all__ = [
    "SequentialVerdict",
    "AlwaysValidSequential",
    "GroupSequentialTest",
    "LookResult",
    "reduce_ratio",
    "run_always_valid",
]

_ARM_ALIASES = {
    "control": 0, "c": 0, "ctrl": 0, "0": 0, 0: 0, False: 0,
    "对照组": 0, "对照": 0, "控制组": 0, "基准组": 0, "a": 0, "a组": 0,
    "treatment": 1, "t": 1, "trt": 1, "exp": 1, "experiment": 1,
    "实验": 1, "实验组": 1, "试验组": 1, "试验": 1, "处理组": 1,
    "1": 1, 1: 1, True: 1, "b": 1, "b组": 1,
}


def _arm_index(arm: Any) -> int:
    if isinstance(arm, str):
        key = arm.strip().lower()
    else:
        key = arm
    if key not in _ARM_ALIASES:
        raise ValueError(f"unknown arm label {arm!r}; use 'control'/'treatment'")
    return _ARM_ALIASES[key]


def reduce_ratio(ratio: Sequence[float] | Sequence[int],
                 max_denominator: int = 200) -> tuple[int, int]:
    """Reduce a two-arm allocation ratio to a minimal integer unit pair.

    ``(0.5, 0.5) -> (1, 1)``, ``(0.9, 0.1) -> (9, 1)``,
    ``(0.6, 0.4) -> (3, 2)``.  Integer pairs are passed through (gcd-reduced).
    """
    if len(ratio) != 2:
        raise ValueError("ratio must be a pair (control_share, treatment_share)")
    a, b = float(ratio[0]), float(ratio[1])
    if a <= 0 or b <= 0 or not math.isfinite(a) or not math.isfinite(b):
        raise ValueError(f"ratio components must be positive finite, got {ratio!r}")
    if isinstance(ratio[0], int) and isinstance(ratio[1], int):
        g = math.gcd(int(ratio[0]), int(ratio[1]))
        return int(ratio[0]) // g, int(ratio[1]) // g
    frac = Fraction(a / b).limit_denominator(max_denominator)
    return frac.numerator, frac.denominator


# ---------------------------------------------------------------------------
# Always-valid betting e-process
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class SequentialVerdict:
    alpha: float
    side: str
    engine: str
    e_value: float
    peak_e: float
    anytime_p: float
    threshold: float
    reject: bool
    crossed_block: Optional[int]
    n_blocks: int
    n_control: int
    x_control: int
    n_treatment: int
    x_treatment: int
    control_rate: Optional[float]
    treatment_rate: Optional[float]
    cumulative_diff: Optional[float]
    direction: str
    message: str

    def to_dict(self) -> dict:
        return asdict(self)


def _default_lambdas(side: str, n_mag: int = 20) -> list[float]:
    """Deterministic multiplier grid: dense near zero plus full range."""
    mags = {round(m / n_mag, 6) for m in range(1, n_mag + 1)}
    mags.update((1.0 / (4.0 * n_mag), 1.0 / (2.0 * n_mag)))
    magnitudes = sorted(mags)
    if side == "greater":
        return magnitudes
    if side == "less":
        return [-m for m in magnitudes]
    return sorted([-m for m in magnitudes] + magnitudes)


class AlwaysValidSequential:
    """Stateful, JSON-serializable anytime-valid two-proportion sequential test.

    Typical usage with a user-level event stream::

        seq = AlwaysValidSequential(alpha=0.05, side="two-sided",
                                   ratio=(0.5, 0.5))
        seq.feed_records((user["arm"], user["converted"]) for user in events)
        verdict = seq.verdict()          # call as often as you like
        seq.to_json()                    # persist / resume later
        seq2 = AlwaysValidSequential.from_json(open("state.json").read())

    You may also drive it block by block with :meth:`add_counts` where each
    block is a disjoint group of users (the finer the blocks, the more
    power; ratio-unit blocks are built automatically by ``feed_records``).
    """

    ENGINE = "always_valid_betting_v1"

    def __init__(self, alpha: float = 0.05, side: str = "two-sided",
                 ratio: Sequence[float] | Sequence[int] = (1, 1),
                 lambdas: Optional[Sequence[float]] = None,
                 n_lambda_mag: int = 20):
        if not 0.0 < alpha < 1.0:
            raise ValueError(f"alpha must be in (0,1), got {alpha}")
        side = side.lower().replace("-", "_")
        if side in ("two_sided", "two-sided"):
            side = "two-sided"
        if side not in ("two-sided", "greater", "less"):
            raise ValueError(f"side must be 'two-sided','greater','less', got {side!r}")
        self.alpha = float(alpha)
        self.side = side
        self.unit_c, self.unit_t = reduce_ratio(ratio)
        if lambdas is None:
            lambdas = _default_lambdas(side, n_lambda_mag)
        lambdas = [float(l) for l in lambdas if l != 0.0]
        if not lambdas:
            raise ValueError("lambda grid must contain at least one non-zero value")
        if any(not math.isfinite(l) or abs(l) > 1.0 + 1e-12 for l in lambdas):
            raise ValueError("lambda multipliers must be finite and within [-1, 1]")
        self.lambdas = lambdas
        n = len(lambdas)
        # Equal mixture weights on the fixed grid.
        self.log_weights = [-math.log(n)] * n
        self.log_m = [0.0] * n
        self.log_peak_e = 0.0
        self.crossed_block: Optional[int] = None
        self.crossed_log_e: Optional[float] = None
        self.n_blocks = 0
        self.n_control = 0
        self.x_control = 0
        self.n_treatment = 0
        self.x_treatment = 0
        # Pending outcome queues used to carve ratio-unit blocks from a stream.
        self._pend_c: deque[int] = deque()
        self._pend_t: deque[int] = deque()

    # ------------------------------------------------------------------ update
    def _apply_block(self, d: float) -> float:
        """Update all mixture wealths with one block contrast; return log E."""
        self.n_blocks += 1
        for j, lam in enumerate(self.lambdas):
            arg = lam * d
            if arg <= -1.0:
                add = -math.inf
            else:
                add = math.log1p(arg)
            if self.log_m[j] == -math.inf or add == -math.inf:
                self.log_m[j] = -math.inf
            else:
                self.log_m[j] += add
        log_e = _logsumexp_scalar(self.log_m, self.log_weights)
        if log_e > self.log_peak_e:
            self.log_peak_e = log_e
            if (self.crossed_block is None
                    and self.log_peak_e >= math.log(1.0 / self.alpha)):
                self.crossed_block = self.n_blocks
                self.crossed_log_e = self.log_peak_e
        return log_e

    def add_block_diff(self, d: float) -> SequentialVerdict:
        """Score one contrast block with rate difference ``d`` in ``[-1,1]``.

        ``d = treatment_rate_in_block - control_rate_in_block``.  The block
        must contain disjoint users not used by earlier blocks.
        """
        if not math.isfinite(d) or d < -1.0 - 1e-12 or d > 1.0 + 1e-12:
            raise ValueError(f"block difference d must be in [-1,1], got {d}")
        d = clamp01(d)
        self._apply_block(d)
        return self.verdict()

    def add_counts(self, x_t: int, n_t: int, x_c: int, n_c: int) -> SequentialVerdict:
        """Add one block given its arm counts; computes ``d`` and updates."""
        if n_t <= 0 or n_c <= 0:
            raise ValueError("each block needs at least one user per arm")
        if not (0 <= x_t <= n_t and 0 <= x_c <= n_c):
            raise ValueError("block counts must satisfy 0 <= x <= n")
        d = x_t / n_t - x_c / n_c
        self.n_treatment += n_t
        self.x_treatment += x_t
        self.n_control += n_c
        self.x_control += x_c
        return self.add_block_diff(d)

    def _ingest(self, arm: Any, converted: bool | int) -> bool:
        """Add one user; carve and score any completed ratio-unit blocks.

        Returns ``True`` if at least one block was closed.
        """
        idx = _arm_index(arm)
        y = 1 if converted else 0
        if idx == 0:
            self.n_control += 1
            self.x_control += y
            self._pend_c.append(y)
        else:
            self.n_treatment += 1
            self.x_treatment += y
            self._pend_t.append(y)
        closed = False
        while len(self._pend_c) >= self.unit_c and len(self._pend_t) >= self.unit_t:
            block_c = [self._pend_c.popleft() for _ in range(self.unit_c)]
            block_t = [self._pend_t.popleft() for _ in range(self.unit_t)]
            x_c = sum(block_c)
            x_t = sum(block_t)
            # Cumulative counters already include these users; the martingale
            # update only needs the block contrast.
            d = x_t / self.unit_t - x_c / self.unit_c
            self._apply_block(clamp01(d))
            closed = True
        return closed

    def observe(self, arm: Any, converted: bool | int) -> Optional[SequentialVerdict]:
        """Feed a single user record; returns the verdict if a block closed."""
        if self._ingest(arm, converted):
            return self.verdict()
        return None

    def feed_records(self, records: Iterable[Any]) -> SequentialVerdict:
        """Consume an iterable of ``(arm, converted)`` pairs or dicts."""
        for rec in records:
            arm, converted = _unpack_record(rec)
            self._ingest(arm, converted)
        return self.verdict()

    # ------------------------------------------------------------------ query
    def verdict(self) -> SequentialVerdict:
        log_thr = math.log(1.0 / self.alpha)
        reject = self.log_peak_e >= log_thr
        peak_e = math.exp(min(self.log_peak_e, 709.0)) if self.log_peak_e > -700 else 0.0
        e_now = math.exp(min(_logsumexp_scalar(self.log_m, self.log_weights), 709.0))
        anytime_p = math.exp(-self.log_peak_e) if self.log_peak_e > 0 else 1.0
        anytime_p = min(1.0, max(0.0, anytime_p))

        if self.n_control > 0 and self.n_treatment > 0:
            p_c = self.x_control / self.n_control
            p_t = self.x_treatment / self.n_treatment
            diff = p_t - p_c
            direction = "treatment_higher" if diff > 0 else (
                "treatment_lower" if diff < 0 else "no_difference")
        else:
            p_c = p_t = diff = None
            direction = "insufficient_data"

        if reject:
            if self.side == "greater":
                msg = (f"anytime-valid test crossed E>=1/alpha={1/self.alpha:.1f} "
                       f"at block {self.crossed_block}: treatment rate is higher "
                       f"(overall FPR bound <= alpha={self.alpha:g} for any peeking schedule)")
            elif self.side == "less":
                msg = (f"anytime-valid test crossed E>=1/alpha={1/self.alpha:.1f} "
                       f"at block {self.crossed_block}: treatment rate is lower "
                       f"(overall FPR bound <= alpha={self.alpha:g})")
            else:
                msg = (f"anytime-valid two-sided test crossed E>=1/alpha={1/self.alpha:.1f} "
                       f"at block {self.crossed_block} ({direction}); "
                       f"overall FPR bound <= alpha={self.alpha:g} for arbitrary repeated looks")
        else:
            msg = (f"no crossing after {self.n_blocks} blocks; peak E={peak_e:.3g} "
                   f"< {1/self.alpha:.1f}; anytime p={anytime_p:.4g}")
        return SequentialVerdict(
            alpha=self.alpha, side=self.side, engine=self.ENGINE,
            e_value=e_now, peak_e=peak_e, anytime_p=anytime_p,
            threshold=1.0 / self.alpha, reject=reject,
            crossed_block=self.crossed_block, n_blocks=self.n_blocks,
            n_control=self.n_control, x_control=self.x_control,
            n_treatment=self.n_treatment, x_treatment=self.x_treatment,
            control_rate=p_c, treatment_rate=p_t, cumulative_diff=diff,
            direction=direction, message=msg,
        )

    # ------------------------------------------------------------- serialization
    def to_dict(self) -> dict:
        return {
            "engine": self.ENGINE,
            "format_version": 1,
            "alpha": self.alpha,
            "side": self.side,
            "unit_ratio": [self.unit_c, self.unit_t],
            "lambdas": list(self.lambdas),
            "log_weights": list(self.log_weights),
            "log_m": [None if (m == -math.inf or not math.isfinite(m)) else m
                      for m in self.log_m],
            "log_peak_e": self.log_peak_e,
            "crossed_block": self.crossed_block,
            "crossed_log_e": self.crossed_log_e,
            "n_blocks": self.n_blocks,
            "counts": {"control": [self.n_control, self.x_control],
                       "treatment": [self.n_treatment, self.x_treatment]},
            "pending": {"control": list(self._pend_c),
                        "treatment": list(self._pend_t)},
        }

    def to_json(self, indent: Optional[int] = 2) -> str:
        return json.dumps(self.to_dict(), ensure_ascii=False, indent=indent)

    @classmethod
    def from_dict(cls, data: dict) -> "AlwaysValidSequential":
        if data.get("engine") != cls.ENGINE:
            raise ValueError("not an AlwaysValidSequential state document")
        seq = cls(alpha=data["alpha"], side=data["side"],
                  ratio=tuple(data.get("unit_ratio", [1, 1])),
                  lambdas=data["lambdas"])
        seq.log_weights = list(data["log_weights"])
        seq.log_m = [-math.inf if m is None else float(m) for m in data["log_m"]]
        seq.log_peak_e = float(data["log_peak_e"])
        seq.crossed_block = data.get("crossed_block")
        seq.crossed_log_e = data.get("crossed_log_e")
        seq.n_blocks = int(data["n_blocks"])
        c = data.get("counts", {})
        seq.n_control, seq.x_control = c.get("control", [0, 0])
        seq.n_treatment, seq.x_treatment = c.get("treatment", [0, 0])
        seq._pend_c = deque(data.get("pending", {}).get("control", []))
        seq._pend_t = deque(data.get("pending", {}).get("treatment", []))
        return seq

    @classmethod
    def from_json(cls, text: str) -> "AlwaysValidSequential":
        return cls.from_dict(json.loads(text))


def clamp01(d: float) -> float:
    return max(-1.0, min(1.0, d))


def _logsumexp_scalar(log_values: Sequence[float], log_weights: Sequence[float]) -> float:
    """log sum_j exp(log_m_j + log_w_j), treating -inf entries as zero."""
    vals = [m + w for m, w in zip(log_values, log_weights)
            if m != -math.inf and math.isfinite(m)]
    if not vals:
        return -math.inf
    top = max(vals)
    total = 0.0
    for v in vals:
        total += math.exp(v - top)
    return top + math.log(total)


def _unpack_record(rec: Any) -> tuple[Any, int]:
    if isinstance(rec, dict):
        arm = rec.get("arm", rec.get("group", rec.get("variant")))
        conv = rec.get("converted", rec.get("conversion", rec.get("y", rec.get("event"))))
        if arm is None or conv is None:
            raise ValueError(f"record dict must have arm and converted keys: {rec!r}")
        return arm, int(bool(conv))
    try:
        arm, conv = rec
    except (TypeError, ValueError) as exc:
        raise ValueError(f"record must be (arm, converted) or dict, got {rec!r}") from exc
    return arm, int(bool(conv))


def run_always_valid(records: Iterable[Any], alpha: float = 0.05,
                     side: str = "two-sided",
                     ratio: Sequence[float] | Sequence[int] = (1, 1)
                     ) -> SequentialVerdict:
    """Convenience: feed all records and return the final verdict."""
    seq = AlwaysValidSequential(alpha=alpha, side=side, ratio=ratio)
    return seq.feed_records(records)


# ---------------------------------------------------------------------------
# Group sequential with Lan-DeMets alpha spending + Gaussian recursion
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class LookResult:
    index: int
    n_control: int
    x_control: int
    n_treatment: int
    x_treatment: int
    info_fraction: float
    z: float
    boundary_z: float
    crossed: bool
    nominal_p: float
    alpha_spent: float
    alpha_target: float
    note: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


def _spend(kind: str, t: float, alpha: float, tails: int) -> float:
    """Cumulative type-I spending at information fraction ``t`` in [0,1]."""
    t = min(1.0, max(0.0, t))
    if kind == "obf":
        # O'Brien-Fleming-style spending; at t=1 it equals alpha.
        if tails == 2:
            z_crit = norm_ppf(1.0 - alpha / 2.0)
            q = norm_sf(z_crit / math.sqrt(max(t, 1e-300)))
            return min(alpha, 2.0 * q)
        z_crit = norm_ppf(1.0 - alpha)
        q = norm_sf(z_crit / math.sqrt(max(t, 1e-300)))
        return min(alpha, q)
    if kind == "pocock":
        return alpha * math.log1p((math.e - 1.0) * t)
    if kind in ("linear", "uniform"):
        return alpha * t
    raise ValueError(f"unknown spending kind {kind!r}; use obf/pocock/linear")


class _BrownianGrid:
    """Grid recursion for Brownian boundary crossing probabilities."""

    def __init__(self, half_width: float = 8.0, step: float = 0.02):
        self.step = step
        self.h = step
        self.L = half_width
        self.xs = [round(-half_width + i * step, 12)
                   for i in range(int(2 * half_width / step) + 1)]
        self.weights = [step] * len(self.xs)
        self.weights[0] = 0.5 * step
        self.weights[-1] = 0.5 * step

    def mass(self, density: list[float]) -> float:
        """Total probability mass represented by a sub-density (trapezoid)."""
        return min(1.0, max(0.0, sum(v * w for v, w in zip(density, self.weights))))

    def propagate(self, density: list[float], dt: float) -> list[float]:
        """Convolve sub-density with N(0, dt) transition via trapezoid sum."""
        if dt <= 0:
            return list(density)
        var = dt
        inv2v = 1.0 / (2.0 * var)
        scale = 1.0 / math.sqrt(2.0 * math.pi * var)
        h = self.h
        xs = self.xs
        w = self.weights
        out = [0.0] * len(xs)
        for i, y in enumerate(xs):
            acc = 0.0
            for k, x in enumerate(xs):
                fk = density[k]
                if fk == 0.0:
                    continue
                d = y - x
                acc += fk * w[k] * scale * math.exp(-d * d * inv2v)
            out[i] = acc
        return out

    def tail_mass(self, density: list[float], b: float, two_sided: bool) -> float:
        """Mass of ``density`` beyond boundary ``b`` (on Brownian scale)."""
        total = 0.0
        h = self.h
        for i, x in enumerate(self.xs):
            if two_sided:
                ok = x >= b or x <= -b
            else:
                ok = x >= b
            if ok:
                total += density[i] * self.weights[i]
        return min(1.0, max(0.0, total))

    def solve_boundary(self, density: list[float], target_tail: float,
                       two_sided: bool) -> float:
        """Find b>=0 with tail mass == target_tail via bisection."""
        if target_tail <= 0.0:
            return math.inf
        if target_tail >= self.tail_mass(density, 0.0, two_sided):
            return 0.0
        lo, hi = 0.0, self.L
        for _ in range(60):
            mid = 0.5 * (lo + hi)
            if self.tail_mass(density, mid, two_sided) > target_tail:
                lo = mid  # need larger b to reduce tail
            else:
                hi = mid
        return 0.5 * (lo + hi)

    def truncate(self, density: list[float], b: float) -> list[float]:
        return [v if (x < b and x > -b) else 0.0 for v, x in zip(density, self.xs)]


class GroupSequentialTest:
    """Planned-look group sequential test with alpha-spending boundaries.

    Parameters
    ----------
    alpha:
        Overall two-sided (or one-sided per ``side``) family-wise level.
    spending:
        ``'obf'`` (O'Brien-Fleming-like, conservative early), ``'pocock'``
        (constant-ish critical values) or ``'linear'`` (uniform spending).
    side:
        ``'two-sided'`` (default) or ``'greater'``/``'less'``.
    max_total_n:
        Planned maximum total sample size; used to convert cumulative counts
        to information fractions ``t = N_cum / N_max`` when ``info_fraction``
        is not supplied per look.
    grid_step:
        Numerical recursion grid spacing (smaller = more accurate but slower).
    """

    ENGINE = "group_sequential_alpha_spending_v1"

    def __init__(self, alpha: float = 0.05, spending: str = "obf",
                 side: str = "two-sided", max_total_n: Optional[int] = None,
                 k_looks: Optional[int] = None, grid_step: float = 0.02):
        if not 0 < alpha < 1:
            raise ValueError("alpha must be in (0,1)")
        spending = spending.lower()
        if spending not in ("obf", "pocock", "linear", "uniform"):
            raise ValueError(f"unknown spending {spending!r}")
        side = side.lower()
        if side not in ("two-sided", "greater", "less"):
            raise ValueError("side must be two-sided/greater/less")
        self.alpha = alpha
        self.spending = spending if spending != "uniform" else "linear"
        self.side = side
        self.tails = 2 if side == "two-sided" else 1
        self.max_total_n = max_total_n
        self.k_looks = k_looks
        self.grid = _BrownianGrid(step=grid_step)
        self.looks: list[LookResult] = []
        self._look_seq = 0
        self._t_prev = 0.0
        self._cum_crossed = 0.0  # actual grid-computed cumulative crossing mass
        self._density: Optional[list[float]] = None  # alive-path density at last look
        self._b_prev: Optional[float] = None
        self.reject = False
        self.final: Optional[LookResult] = None

    def _information_fraction(self, n_c: int, n_t: int,
                              info_fraction: Optional[float]) -> float:
        if info_fraction is not None:
            t = float(info_fraction)
        elif self.max_total_n:
            t = (n_c + n_t) / float(self.max_total_n)
        elif self.k_looks:
            # _look_seq was already incremented for this look.
            t = self._look_seq / float(self.k_looks)
        else:
            raise ValueError(
                "provide max_total_n, k_looks or per-look info_fraction so the "
                "alpha-spending boundaries know the information time")
        if t <= 0 or t > 1.0 + 1e-9:
            raise ValueError(f"information fraction must be in (0,1], got {t}")
        return min(1.0, t)

    def add_look(self, n_control: int, x_control: int, n_treatment: int,
                 x_treatment: int, info_fraction: Optional[float] = None,
                 record: bool = True) -> LookResult:
        """Register one cumulative snapshot and evaluate the boundary."""
        if n_control <= 0 or n_treatment <= 0:
            raise ValueError("both arms need observations at a look")
        self._look_seq += 1
        t = self._information_fraction(n_control, n_treatment, info_fraction)
        if t < self._t_prev - 1e-12:
            raise ValueError(
                f"information fraction must be non-decreasing: {t} < {self._t_prev}")
        alpha_target = _spend(self.spending, t, self.alpha, self.tails)
        # Mass that must be killed at THIS look so that cumulative crossing
        # probability reaches the spending target.  Using the grid's actual
        # surviving mass makes the recursion self-correcting.
        target_tail = max(0.0, alpha_target - self._cum_crossed)

        # Observed pooled score z (same statistic as the fixed test).
        from .fixed import two_proportion_z_test
        z, p_nom = two_proportion_z_test(x_control, n_control, x_treatment,
                                         n_treatment,
                                         "two-sided" if self.tails == 2 else
                                         ("greater" if self.side == "greater" else "less"))
        z_signed = z if self.side != "less" else -z
        z_abs = abs(z)

        if self._density is None:
            # First look: Brownian B(t) ~ N(0, t); boundary on B scale is
            # b = z_b * sqrt(t), solved directly from the spending target.
            if self.tails == 2:
                z_b = norm_ppf(1.0 - alpha_target / 2.0) if alpha_target < 1 else 0.0
                b = z_b * math.sqrt(t)
            else:
                # Tail-aware inverse for very small early spending.
                z_b = _tail_ppf(alpha_target)
                b = z_b * math.sqrt(t)
            # Alive density at the first look: Gaussian density of B(t)
            # evaluated on the grid, truncated at the boundary.
            g = [math.exp(-0.5 * x * x / t) / math.sqrt(2 * math.pi * t)
                 for x in self.grid.xs]
            self._density = self.grid.truncate(g, b)
        else:
            dt = max(1e-12, t - self._t_prev)
            f_raw = self.grid.propagate(self._density, dt)
            two_sided = self.tails == 2
            b = self.grid.solve_boundary(f_raw, target_tail, two_sided)
            z_b = b / math.sqrt(t) if math.isfinite(b) else math.inf
            self._density = self.grid.truncate(f_raw, b)

        crossed = z_abs >= z_b if self.tails == 2 else z_signed >= z_b
        note = ""
        if not math.isfinite(z_b):
            note = "boundary unreachable on grid; look cannot cross"
        result = LookResult(
            index=self._look_seq,
            n_control=n_control, x_control=x_control,
            n_treatment=n_treatment, x_treatment=x_treatment,
            info_fraction=t, z=z_signed if self.tails == 1 else z,
            boundary_z=z_b, crossed=bool(crossed), nominal_p=p_nom,
            alpha_spent=alpha_target, alpha_target=alpha_target, note=note,
        )
        # Advance recursion state for the next look.
        alive_mass = self.grid.mass(self._density)
        self._cum_crossed = min(1.0, max(0.0, 1.0 - alive_mass))
        self._b_prev = b
        self._t_prev = t
        if record:
            self.looks.append(result)
            self.final = result
            if crossed:
                self.reject = True
        return result

    def result(self) -> dict:
        return {
            "engine": self.ENGINE,
            "alpha": self.alpha,
            "spending": self.spending,
            "side": self.side,
            "reject": self.reject,
            "n_looks": len(self.looks),
            "looks": [lr.to_dict() for lr in self.looks],
        }

    def to_dict(self) -> dict:
        return {
            "engine": self.ENGINE,
            "format_version": 1,
            "alpha": self.alpha,
            "spending": self.spending,
            "side": self.side,
            "max_total_n": self.max_total_n,
            "k_looks": self.k_looks,
            "grid_step": self.grid.step,
            "looks": [lr.to_dict() for lr in self.looks],
            "reject": self.reject,
        }

    def to_json(self, indent: Optional[int] = 2) -> str:
        return json.dumps(self.to_dict(), ensure_ascii=False, indent=indent)

    @classmethod
    def from_dict(cls, data: dict) -> "GroupSequentialTest":
        gs = cls(alpha=data["alpha"], spending=data["spending"], side=data["side"],
                 max_total_n=data.get("max_total_n"), k_looks=data.get("k_looks"),
                 grid_step=data.get("grid_step", 0.02))
        for lr in data["looks"]:
            gs.add_look(lr["n_control"], lr["x_control"],
                        lr["n_treatment"], lr["x_treatment"],
                        info_fraction=lr["info_fraction"], record=False)
        gs.looks = [LookResult(**lr) for lr in data["looks"]]
        gs.reject = bool(data.get("reject", any(l.crossed for l in gs.looks)))
        gs.final = gs.looks[-1] if gs.looks else None
        return gs


def _tail_ppf(q: float) -> float:
    """Inverse normal upper-tail: z with norm_sf(z) == q (robust for tiny q)."""
    if q <= 0:
        return math.inf
    if q >= 1:
        return -math.inf
    lo, hi = 0.0, 40.0
    for _ in range(80):
        mid = 0.5 * (lo + hi)
        if norm_sf(mid) > q:
            lo = mid  # tail too large -> increase z
        else:
            hi = mid
    return 0.5 * (lo + hi)


def group_sequential(look_snapshots: Sequence[tuple[int, int, int, int]],
                     alpha: float = 0.05, spending: str = "obf",
                     side: str = "two-sided",
                     info_fractions: Optional[Sequence[float]] = None,
                     max_total_n: Optional[int] = None) -> dict:
    """Run a group-sequential design over cumulative snapshots.

    Each snapshot is ``(n_control, x_control, n_treatment, x_treatment)``.
    If neither ``info_fractions`` nor ``max_total_n`` is given, looks are
    assumed equally spaced in information time.
    """
    k = len(look_snapshots)
    gs = GroupSequentialTest(alpha=alpha, spending=spending, side=side,
                             max_total_n=max_total_n,
                             k_looks=k if info_fractions is None and max_total_n is None else None)
    for i, snap in enumerate(look_snapshots):
        t = info_fractions[i] if info_fractions is not None else None
        gs.add_look(*snap, info_fraction=t)
    return gs.result()
