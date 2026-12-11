"""复核防振包装跌落试验：把重复试验按箱合并，并按生产批做推断。"""

from .estimator import ContrastResult, estimate_all, estimate_endpoint
from .records import (
    AggregationStats,
    BatchTable,
    RawRecord,
    RecordError,
    SqliteAggregator,
    aggregate,
    aggregate_paths,
    read_csv_records,
)
from .report import build_report, dumps, render_summary
from .simulation import DEFAULT_SCENARIOS, Scenario, run_simulation, simulate_dataset

__all__ = [
    "AggregationStats",
    "BatchTable",
    "ContrastResult",
    "DEFAULT_SCENARIOS",
    "RawRecord",
    "RecordError",
    "Scenario",
    "SqliteAggregator",
    "aggregate",
    "aggregate_paths",
    "build_report",
    "dumps",
    "estimate_all",
    "estimate_endpoint",
    "read_csv_records",
    "render_summary",
    "run_simulation",
    "simulate_dataset",
]

__version__ = "1.0.0"
