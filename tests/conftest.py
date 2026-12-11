"""Shared fixtures and input builders for the test suite."""

from __future__ import annotations

import os
import subprocess
import sys
from typing import Any, Optional

from inspection_review.demo import demo_batches, demo_payload, demo_payload_in_unit
from inspection_review.engine import ReviewBuilder
from inspection_review.schema import parse_dataset

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PYTHON = sys.executable


def review(
    payload: Any,
    confidence: float = 0.95,
    reference: Optional[float] = None,
    reference_unit: Optional[str] = None,
    tolerance: Optional[float] = None,
    tolerance_unit: Optional[str] = None,
    display_unit: Optional[str] = None,
):
    """Parse, load and review a JSON payload end to end."""
    ds = parse_dataset(payload)
    builder = ReviewBuilder(
        confidence=confidence,
        reference=reference if reference is not None else ds.reference,
        reference_unit=reference_unit or ds.reference_unit,
        tolerance=tolerance if tolerance is not None else ds.tolerance,
        tolerance_unit=tolerance_unit or ds.tolerance_unit,
        display_unit=display_unit,
    )
    builder.load_dataset(ds)
    return builder.finalize()


def run_cli(*args, stdin: Optional[str] = None, timeout: int = 120):
    env = dict(os.environ)
    env["PYTHONPATH"] = REPO_ROOT + os.pathsep + env.get("PYTHONPATH", "")
    return subprocess.run(
        [PYTHON, "-m", "inspection_review", *args],
        input=stdin,
        capture_output=True,
        text=True,
        cwd=REPO_ROOT,
        env=env,
        timeout=timeout,
    )


__all__ = [
    "demo_batches", "demo_payload", "demo_payload_in_unit",
    "review", "run_cli", "REPO_ROOT",
]
