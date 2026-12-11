"""Deterministic synthetic workloads for tests and benchmarks.

The full-scale workload mirrors the task statement: one 20,000,000-point
integer height map with irregular missing stations and long flat-top
sections, plus eight stepped tools whose widths are at most 129.  Everything is
generated in memory with a fixed seed so benchmark numbers are reproducible.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

N_FULL = 20_000_000
# Eight widths, the largest exactly 129 (and one width-1 tool as the
# degenerate single-offset case).
BENCH_WIDTHS: tuple[int, ...] = (1, 17, 33, 49, 65, 81, 97, 129)
WIDTH_SUM = sum(BENCH_WIDTHS)
WIDTH_MAX = max(BENCH_WIDTHS)

DEFAULT_SEED = 71126


@dataclass
class Workload:
    n: int
    seed: int
    heights: np.ndarray          # int32 [n]
    valid: np.ndarray            # uint8 [n], 1 = measured
    tools: list[np.ndarray]      # each int32 [W_t]
    widths: tuple[int, ...]
    moves: np.ndarray            # int64 shared gate move list [P]
    rounds: int

    @property
    def q(self) -> int:
        """Number of query rows in one tool-major mixed batch."""
        return self.moves.shape[0] * len(self.tools)

    @property
    def pair_evaluations_per_round(self) -> int:
        """Candidate (position, offset) pairs in one cartesian round."""
        return int(self.moves.shape[0]) * sum(int(t.shape[0]) for t in self.tools)

    def full_sweep_moves(self) -> np.ndarray:
        """Shared move range that gives every tool complete map coverage.

        For a tool of width W every valid pair (k, physical grid z in
        [0, N)) is reached by p = z - k, and k in [0, W); the union over
        W <= WIDTH_MAX is p in [-(WIDTH_MAX-1), N-1].
        """
        return np.arange(-(WIDTH_MAX - 1), self.n, dtype=np.int64)


def make_height_map(n: int = N_FULL, seed: int = DEFAULT_SEED,
                    missing_rate: float = 0.08,
                    plateau_count: int = 24) -> tuple[np.ndarray, np.ndarray]:
    """Build a quantized integer terrain with flat-top plateaus and holes."""
    rng = np.random.default_rng(seed)
    # Quantized noisy terrain: multiples of 11 produce many equal tiers.
    h = rng.integers(-3300, 3301, size=n, dtype=np.int32)
    h = (h // np.int32(11)) * np.int32(11)

    # Long flat-top sections (the "平顶" regression scenario).
    for j in range(plateau_count):
        length = int(rng.integers(20_000, 200_000)) if n >= 1_000_000 \
            else max(4, n // 40)
        start = int(rng.integers(0, max(1, n - length)))
        level = int(rng.integers(-200, 201)) * 11
        h[start:start + length] = np.int32(level)

    # Irregular missing measurements: random sparse holes plus clustered gaps.
    valid = (rng.random(n) >= missing_rate).astype(np.uint8)
    gap_count = 300 if n >= 1_000_000 else 12
    for _ in range(gap_count):
        length = int(rng.integers(3, 300)) if n >= 1_000_000 else \
            int(rng.integers(1, 8))
        start = int(rng.integers(0, max(1, n - length)))
        valid[start:start + length] = 0
    return np.ascontiguousarray(h), np.ascontiguousarray(valid)


def make_tools(widths: tuple[int, ...] = BENCH_WIDTHS,
               seed: int = DEFAULT_SEED) -> list[np.ndarray]:
    """Eight stepped cross-section profiles with repeated tiers."""
    rng = np.random.default_rng(seed + 101)
    tools: list[np.ndarray] = []
    for w in widths:
        if w == 1:
            tools.append(np.array([int(rng.integers(-4000, 4001))], dtype=np.int32))
            continue
        n_seg = max(2, min(w, w // 6 + 1))
        cut_choices = rng.choice(w - 1, size=min(n_seg - 1, w - 1), replace=False)
        cuts = np.sort(cut_choices.astype(np.int64)) + 1
        bounds = np.concatenate([[0], cuts, [w]])
        prof = np.empty(w, dtype=np.int32)
        levels = rng.integers(-4000, 4001, size=bounds.size - 1, dtype=np.int32)
        for a, b, lvl in zip(bounds[:-1], bounds[1:], levels):
            prof[int(a):int(b)] = lvl
        # Guarantee at least one repeated-tier run (a flat step inside the
        # contour) so tie paths are exercised by the scale data too.
        flat_len = max(2, w // 8)
        center = w // 2
        prof[center:center + flat_len] = np.int32(1234)
        tools.append(np.ascontiguousarray(prof))
    return tools


def make_gate_moves(p: int = 100_000, n: int = N_FULL,
                    edge: int = WIDTH_MAX - 1) -> np.ndarray:
    """Shared explicit move list with left/right out-of-edge coverage."""
    if p < 2 * edge + 2:
        raise ValueError(f"p must be >= {2 * edge + 2} for edge coverage")
    left = np.arange(-edge, 0, dtype=np.int64)
    right = np.arange(n - edge, n, dtype=np.int64)
    mid_n = p - left.size - right.size
    mid = np.linspace(0, n - 1, mid_n, dtype=np.int64).astype(np.int64)
    return np.ascontiguousarray(np.concatenate([left, mid, right]))


def make_workload(n: int = N_FULL, p: int = 100_000,
                  rounds: int = 10, seed: int = DEFAULT_SEED,
                  missing_rate: float = 0.08) -> Workload:
    h, valid = make_height_map(n=n, seed=seed, missing_rate=missing_rate)
    tools = make_tools(seed=seed)
    moves = make_gate_moves(p=p, n=n)
    return Workload(n=n, seed=seed, heights=h, valid=valid, tools=tools,
                    widths=BENCH_WIDTHS, moves=moves, rounds=rounds)
