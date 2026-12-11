"""scalefast — Python-callable C++ engine for multi-span steepest increment
detection on multiplexed, calibration-segmented scale readings.

Public API:
    analyze_batch(raw, valid, segments, spans, ...) -> BatchReport
    analyze_segment(raw, valid, calibration, spans, ...) -> SegmentReport
    analyze_position_sharded(...) / analyze_segment_sharded(...)
    reference_batch_scalar(...) / reference_batch_numpy(...)

The native shared library is built automatically on first use if
``scalefast/native/libscalefast.dylib`` (or ``.so``) is missing; an explicit
build is available via ``python3 tools/build_native.py``.
"""
from ._native import ScaleFastError, engine, NativeEngine
from .api import analyze_batch, analyze_segment, prepare_inputs
from .model import (
    BatchReport,
    Calibration,
    Segment,
    SegmentReport,
    SpanResult,
    Tie,
)
from .reference import reference_batch_numpy, reference_batch_scalar
from .shard import (
    analyze_position_sharded,
    analyze_segment_sharded,
    merge_position_partials,
)
from .synth import DEFAULT_SPANS, Workload, generate_workload

__version__ = "1.0.0"

__all__ = [
    "__version__",
    "ScaleFastError",
    "NativeEngine",
    "engine",
    "analyze_batch",
    "analyze_segment",
    "analyze_position_sharded",
    "analyze_segment_sharded",
    "merge_position_partials",
    "prepare_inputs",
    "BatchReport",
    "Calibration",
    "Segment",
    "SegmentReport",
    "SpanResult",
    "Tie",
    "reference_batch_scalar",
    "reference_batch_numpy",
    "DEFAULT_SPANS",
    "Workload",
    "generate_workload",
]
