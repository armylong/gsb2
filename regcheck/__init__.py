"""regcheck —— 印刷线色标套准核对的 Python 入口（C++17 核心 + ctypes）。

典型用法::

    from regcheck import run_manifest, write_report_bundle

    reports, elapsed = run_manifest("data/scale/manifest.json")
    write_report_bundle(reports, "reports", name="scale")

也可以直接对单个色版调用::

    from regcheck import check_plate, Mark
    marks = [Mark(mark_id=1, x=100, y=20, radius=8, proof=proof_uint8)]
    reports = check_plate(image_uint8, invalid_uint8, threshold=128, marks=marks)

坐标、判定与报告口径见 cpp/regcheck.h 与 README.md。
"""
from .model import (
    STATUS_AMBIGUOUS,
    STATUS_NO_VALID,
    STATUS_UNIQUE,
    Candidate,
    Mark,
    MarkReport,
)
from .native import RegCheckError, library, load_library, set_threads, version
from .runner import (
    check_plate,
    run_job,
    run_manifest,
    summarize,
    write_candidates_csv,
    write_jsonl,
    write_mark_csv,
    write_report_bundle,
)

__all__ = [
    "Mark", "Candidate", "MarkReport",
    "STATUS_UNIQUE", "STATUS_AMBIGUOUS", "STATUS_NO_VALID",
    "check_plate", "run_job", "run_manifest", "summarize",
    "write_jsonl", "write_candidates_csv", "write_mark_csv",
    "write_report_bundle",
    "load_library", "library", "set_threads", "version", "RegCheckError",
]

__version__ = "1.0.0"
