"Life-table analysis for left-truncated, right-censored fan records."

from .core import (
    Analysis,
    BatchResult,
    CONVENTIONS,
    Record,
    analyze,
    canonical_outcome,
    to_ticks,
)

__all__ = [
    "Analysis",
    "BatchResult",
    "CONVENTIONS",
    "Record",
    "analyze",
    "canonical_outcome",
    "to_ticks",
]
