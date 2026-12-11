"""Reproducible simulation used to explain whether an interval can be trusted.

The simulation mimics the data-generating process the estimator is meant for:

* a shared per-batch level (common batch variation);
* a per-box damage propensity;
* two faces per box with repeats; repeats on a face can only reveal damage,
  not create an independent unit;
* occasional concentration of damage on one face (the case where repeating a
  box must not be allowed to average the damage away).

Under the null (both packagings identical) the nominal interval is evaluated by
its empirical coverage.  A scenario whose coverage sits in the acceptance band
is evidence that the interval is calibrated for that shape of data.

Everything is seeded and prints the seed; the same invocation reproduces the
same numbers exactly.
"""

from __future__ import annotations

import math
import random
from dataclasses import dataclass

from .estimator import estimate_endpoint
from .records import BatchTable

DEFAULT_BAND = (0.92, 0.98)


@dataclass(frozen=True)
class Scenario:
    name: str
    batches: int
    boxes_per_batch: tuple[int, int]
    faces: int
    base_rate: float
    batch_sd: float
    box_sd: float
    repeat_prob: float
    early_stop_prob: float
    concentrated_prob: float
    concentration_boost: float
    single_arm_prob: float = 0.0
    pair_effect: float = 0.0

    def as_dict(self) -> dict:
        return {
            "name": self.name,
            "batches": self.batches,
            "boxes_per_batch": list(self.boxes_per_batch),
            "faces": self.faces,
            "base_rate": self.base_rate,
            "batch_sd": self.batch_sd,
            "box_sd": self.box_sd,
            "repeat_prob": self.repeat_prob,
            "early_stop_prob": self.early_stop_prob,
            "concentrated_prob": self.concentrated_prob,
            "concentration_boost": self.concentration_boost,
            "single_arm_prob": self.single_arm_prob,
            "pair_effect": self.pair_effect,
        }


DEFAULT_SCENARIOS = (
    Scenario(
        name="baseline-null",
        batches=20,
        boxes_per_batch=(2, 6),
        faces=4,
        base_rate=0.20,
        batch_sd=0.6,
        box_sd=0.5,
        repeat_prob=0.3,
        early_stop_prob=0.3,
        concentrated_prob=0.0,
        concentration_boost=0.0,
    ),
    Scenario(
        name="batch-common-variation-null",
        batches=14,
        boxes_per_batch=(2, 5),
        faces=4,
        base_rate=0.20,
        batch_sd=1.0,
        box_sd=0.5,
        repeat_prob=0.3,
        early_stop_prob=0.3,
        concentrated_prob=0.0,
        concentration_boost=0.0,
    ),
    Scenario(
        name="one-face-concentration-null",
        batches=20,
        boxes_per_batch=(2, 6),
        faces=4,
        base_rate=0.20,
        batch_sd=0.6,
        box_sd=0.4,
        repeat_prob=0.6,
        early_stop_prob=0.2,
        concentrated_prob=0.25,
        concentration_boost=2.0,
    ),
    Scenario(
        name="small-k-null",
        batches=6,
        boxes_per_batch=(1, 4),
        faces=2,
        base_rate=0.15,
        batch_sd=0.5,
        box_sd=0.5,
        repeat_prob=0.3,
        early_stop_prob=0.3,
        concentrated_prob=0.1,
        concentration_boost=2.0,
    ),
    Scenario(
        name="single-arm-batches-null",
        batches=18,
        boxes_per_batch=(2, 6),
        faces=4,
        base_rate=0.20,
        batch_sd=0.6,
        box_sd=0.5,
        repeat_prob=0.3,
        early_stop_prob=0.3,
        concentrated_prob=0.1,
        concentration_boost=2.0,
        single_arm_prob=0.3,
    ),
    Scenario(
        name="known-effect-power",
        batches=20,
        boxes_per_batch=(2, 6),
        faces=4,
        base_rate=0.20,
        batch_sd=0.6,
        box_sd=0.5,
        repeat_prob=0.3,
        early_stop_prob=0.3,
        concentrated_prob=0.0,
        concentration_boost=0.0,
        pair_effect=0.35,
    ),
)


def _logit(p: float) -> float:
    p = min(max(p, 1e-6), 1 - 1e-6)
    return math.log(p / (1 - p))


def simulate_dataset(scenario: Scenario, rng: random.Random) -> BatchTable:
    table = BatchTable()
    base = _logit(scenario.base_rate)
    for batch_index in range(scenario.batches):
        batch = f"B{batch_index + 1:03d}"
        batch_effect = rng.gauss(0.0, scenario.batch_sd)
        skip_arm = None
        if scenario.single_arm_prob and rng.random() < scenario.single_arm_prob:
            skip_arm = "A" if rng.random() < 0.5 else "B"
        for arm in ("A", "B"):
            if arm == skip_arm:
                continue
            n_boxes = rng.randint(*scenario.boxes_per_batch)
            for box_index in range(n_boxes):
                box = f"X{box_index + 1:04d}"
                box_effect = rng.gauss(0.0, scenario.box_sd)
                effective = base + batch_effect + box_effect
                if arm == "A":
                    effective += scenario.pair_effect
                concentrated_face = None
                if scenario.concentrated_prob and rng.random() < scenario.concentrated_prob:
                    concentrated_face = rng.randrange(scenario.faces)
                damaged = 0
                tested = 0
                stopped = False
                for face in range(scenario.faces):
                    if stopped:
                        break
                    face_effect = (
                        scenario.concentration_boost
                        if face == concentrated_face
                        else 0.0
                    )
                    p = 1.0 / (1.0 + math.exp(-(effective + face_effect)))
                    face_damaged = False
                    trials = 1
                    while rng.random() < scenario.repeat_prob and trials < 8:
                        trials += 1
                    for _ in range(trials):
                        if rng.random() < p:
                            face_damaged = True
                            break
                    tested += 1
                    if face_damaged:
                        damaged += 1
                        if rng.random() < scenario.early_stop_prob:
                            stopped = True
                table.add_box(batch, arm, damaged, tested, 1)
    return table


def _coverage_for(
    scenario: Scenario,
    replicates: int,
    seed: int,
    alpha: float,
    band: tuple[float, float],
) -> dict:
    rng = random.Random(seed)
    covered = 0
    widths: list[float] = []
    valid = 0
    estimates: list[float] = []
    significant = 0
    for _ in range(replicates):
        table = simulate_dataset(scenario, rng)
        result = estimate_endpoint(table, "severity", alpha=alpha)
        if result.estimate is None or result.ci_low is None or result.ci_high is None:
            continue
        valid += 1
        covered += int(result.ci_low <= 0.0 <= result.ci_high)
        widths.append(result.ci_high - result.ci_low)
        estimates.append(result.estimate)
        if result.ci_low > 0.0 or result.ci_high < 0.0:
            significant += 1
    if valid == 0:
        raise RuntimeError(f"scenario {scenario.name} produced no valid replicate")
    coverage = covered / valid
    return {
        "name": scenario.name,
        "role": "power" if scenario.pair_effect else "null",
        "config": scenario.as_dict(),
        "replicates": valid,
        "coverage": coverage,
        "coverage_low": band[0],
        "coverage_high": band[1],
        "within_band": band[0] <= coverage <= band[1],
        "mean_width": sum(widths) / len(widths),
        "mean_estimate": sum(estimates) / len(estimates),
        "power_reject_zero": significant / valid,
    }


def run_simulation(
    scenarios: tuple[Scenario, ...] = DEFAULT_SCENARIOS,
    replicates: int = 400,
    seed: int = 20261212,
    alpha: float = 0.05,
    band: tuple[float, float] = DEFAULT_BAND,
) -> dict:
    """Run every scenario and return a self-describing, reproducible digest."""
    if replicates < 1:
        raise ValueError("replicates must be >= 1")
    results = []
    # derive per-scenario seeds deterministically from the master seed
    for index, scenario in enumerate(scenarios):
        scenario_seed = (seed * 1_000_003 + index * 97_409) % (2**31 - 1)
        summary = _coverage_for(scenario, replicates, scenario_seed, alpha, band)
        summary["seed"] = scenario_seed
        results.append(summary)

    null_rows = [r for r in results if r["role"] == "null"]
    in_band = [r for r in null_rows if r["within_band"]]
    if len(in_band) == len(null_rows):
        conclusion = (
            "全部同真值场景的标称 95% 区间覆盖率都落在 "
            f"{band[0]:.0%}–{band[1]:.0%} 的验收带内，本次区间可信。"
        )
    else:
        outside = "、".join(r["name"] for r in null_rows if not r["within_band"])
        conclusion = (
            f"以下同真值场景的覆盖率超出 {band[0]:.0%}–{band[1]:.0%} 验收带："
            f"{outside}；对这些数据形状，本次区间需谨慎解读。"
        )
    return {
        "seed": seed,
        "replicates_per_scenario": replicates,
        "alpha": alpha,
        "acceptance_band": list(band),
        "estimand": "severity (damaged faces / tested faces) per box",
        "scenarios": results,
        "conclusion": conclusion,
        "reproduce": (
            f"python -m rdreview simulate --replicates {replicates} --seed {seed}"
        ),
    }
