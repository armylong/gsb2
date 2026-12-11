"""colorbatch —— 工厂印色检测的离线批处理与数值对齐工具包。

公开 API 一览：

* 数值内核：:class:`Calibration`、:class:`Segment`、
  :class:`SampleResult`、:func:`evaluate_segment`、:class:`Reduction`。
* 批处理：:func:`run_pipeline`、:func:`run_segments`、
  :func:`deduplicate_receipts`、:class:`BatchOutcome`。
* 独立参考：:func:`reference_batch`。
* 数据与 IO：:func:`make_shift`、:func:`read_jsonl`、:func:`write_jsonl`。
* 持久化班次：:class:`ShiftStore`。

仅依赖 Python 3.12 标准库。
"""

from .core import (
    ACCEPT_TOL,
    INTERNAL_TOL,
    Calibration,
    CompensatedSum,
    ErrorMetrics,
    FitInfo,
    Moments,
    RecordError,
    Reduction,
    SampleResult,
    Segment,
    content_fingerprint,
    evaluate_segment,
    segment_from_record,
)
from .engine import (
    BatchOutcome,
    ChunkExecutor,
    ChunkOutput,
    DedupReport,
    execute_chunk,
    merge_outcomes,
    run_pipeline,
    run_segments,
    deduplicate_receipts,
    chunk_segments,
)
from .reference import ReferenceResult, reference_batch
from .store import ShiftStore, read_status
from .synthetic import (
    DEFAULT_INITIAL,
    ShiftData,
    make_shift,
    write_shift_file,
    write_stream_jsonl,
)
from .io import read_jsonl, read_records, write_jsonl, write_json_atomic

__version__ = "1.0.0"

__all__ = [
    "ACCEPT_TOL",
    "INTERNAL_TOL",
    "Calibration",
    "CompensatedSum",
    "ErrorMetrics",
    "FitInfo",
    "Moments",
    "RecordError",
    "Reduction",
    "SampleResult",
    "Segment",
    "content_fingerprint",
    "evaluate_segment",
    "segment_from_record",
    "BatchOutcome",
    "ChunkExecutor",
    "ChunkOutput",
    "DedupReport",
    "execute_chunk",
    "merge_outcomes",
    "run_pipeline",
    "run_segments",
    "deduplicate_receipts",
    "chunk_segments",
    "ReferenceResult",
    "reference_batch",
    "ShiftStore",
    "read_status",
    "DEFAULT_INITIAL",
    "ShiftData",
    "make_shift",
    "write_shift_file",
    "write_stream_jsonl",
    "read_jsonl",
    "read_records",
    "write_jsonl",
    "write_json_atomic",
    "__version__",
]
