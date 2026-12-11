"""Streaming ingestion of drop-test records into per-batch sufficient statistics.

A *record* is one drop test: one box, one face, one trial on that face, and
whether that trial triggered a reinspection.  A *box* is the analysis unit: all
records of the same box are folded together, and repeated trials on the same
face collapse to a single face outcome (any positive trial marks the face).
This is the correction for the original error, where several trials of the
same box on its two faces were treated as independent good units.

Records are streamed into a temporary SQLite database keyed by
``(batch, box, face)``.  Face outcomes combine with ``MAX`` (logical OR) and
record counts with addition, so ingestion is independent of record order,
box/batch naming, and how the input was split into files.  Peak memory is
bounded by the SQLite cache plus the per-batch accumulators, not by the number
of records.
"""

from __future__ import annotations

import csv
import os
import sqlite3
import tempfile
from dataclasses import dataclass, field
from fractions import Fraction
from pathlib import Path
from typing import Iterable, Iterator, Mapping

TRUTHY = {"1", "true", "t", "yes", "y", "是", "返检", "damaged", "bad", "fail"}
FALSY = {"0", "false", "f", "no", "n", "否", "ok", "good", "pass", ""}

ARM_ALIASES = {
    "A": "A",
    "ARM A": "A",
    "ARM_A": "A",
    "PACKAGE A": "A",
    "PACKAGE_A": "A",
    "PACK A": "A",
    "PACK_A": "A",
    "包装A": "A",
    "包装 A": "A",
    "包装甲": "A",
    "B": "B",
    "ARM B": "B",
    "ARM_B": "B",
    "PACKAGE B": "B",
    "PACKAGE_B": "B",
    "PACK B": "B",
    "PACK_B": "B",
    "包装B": "B",
    "包装 B": "B",
    "包装乙": "B",
}

ENDPOINTS = ("severity", "any")


class RecordError(ValueError):
    """Malformed or inconsistent input record."""


def parse_flag(value: object) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, int) and value in (0, 1):
        return bool(value)
    text = str(value).strip().lower()
    if text in TRUTHY:
        return True
    if text in FALSY:
        return False
    raise RecordError(f"无法解析是否返检字段: {value!r}")


def normalize_arm(value: object, aliases: Mapping[str, str] | None = None) -> str:
    text = str(value).strip()
    table = ARM_ALIASES if aliases is None else aliases
    for key in (text, text.upper()):
        if key in table:
            return table[key]
    raise RecordError(
        f"未知包装标签 {value!r}; 可用 A/B (或用 --arm-alias '标签=A' 扩展)"
    )


@dataclass(slots=True)
class ArmStats:
    """Exact sufficient statistics for one packaging within one batch."""

    boxes: int = 0
    severity_sum: Fraction = Fraction(0)
    severity_sq: Fraction = Fraction(0)
    any_boxes: int = 0
    damaged_faces: int = 0
    tested_faces: int = 0
    records: int = 0

    def add(self, damaged_faces: int, tested_faces: int, records: int) -> None:
        if tested_faces <= 0:
            return
        value = Fraction(damaged_faces, tested_faces)
        self.boxes += 1
        self.severity_sum += value
        self.severity_sq += value * value
        if damaged_faces > 0:
            self.any_boxes += 1
        self.damaged_faces += damaged_faces
        self.tested_faces += tested_faces
        self.records += records

    def mean(self, endpoint: str) -> Fraction:
        if endpoint == "severity":
            return self.severity_sum / self.boxes
        if endpoint == "any":
            return Fraction(self.any_boxes, self.boxes)
        raise ValueError(f"未知终点 {endpoint!r}")

    def variance(self, endpoint: str) -> Fraction:
        """Unbiased sample variance of box outcomes; 0 when boxes < 2."""
        if self.boxes < 2:
            return Fraction(0)
        if endpoint == "severity":
            mean = self.severity_sum / self.boxes
            return (self.severity_sq - self.severity_sum * mean) / (self.boxes - 1)
        if endpoint == "any":
            p = Fraction(self.any_boxes, self.boxes)
            return p * (1 - p) * self.boxes / (self.boxes - 1)
        raise ValueError(f"未知终点 {endpoint!r}")


@dataclass(slots=True)
class BatchStats:
    arms: dict[str, ArmStats] = field(default_factory=dict)

    def arm(self, name: str) -> ArmStats:
        return self.arms.setdefault(name, ArmStats())


class BatchTable:
    """Per-batch statistics.  Memory is O(number of batches)."""

    def __init__(self, arms: tuple[str, str] = ("A", "B")) -> None:
        self.arms = arms
        self.batches: dict[str, BatchStats] = {}

    def batch(self, name: str) -> BatchStats:
        return self.batches.setdefault(name, BatchStats())

    def add_box(
        self, batch: str, packaging: str, damaged_faces: int, tested_faces: int, records: int
    ) -> None:
        self.batch(batch).arm(packaging).add(damaged_faces, tested_faces, records)


@dataclass(frozen=True)
class RawRecord:
    batch: str
    box: str
    face: str
    packaging: str
    reinspected: bool


DEFAULT_COLUMNS = {
    "batch": "batch",
    "box": "box",
    "face": "face",
    "packaging": "packaging",
    "reinspected": "reinspected",
}

_SCHEMA = """
CREATE TABLE IF NOT EXISTS faces (
    batch     TEXT NOT NULL,
    box       TEXT NOT NULL,
    face      TEXT NOT NULL,
    packaging TEXT,            -- NULL means conflicting labels for one box
    damaged   INTEGER NOT NULL DEFAULT 0,
    records   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (batch, box, face)
) WITHOUT ROWID;
"""

_UPSERT = """
INSERT INTO faces (batch, box, face, packaging, damaged, records)
VALUES (?, ?, ?, ?, ?, 1)
ON CONFLICT (batch, box, face) DO UPDATE SET
    damaged   = MAX(damaged, excluded.damaged),
    records   = records + excluded.records,
    packaging = CASE
                    WHEN packaging = excluded.packaging THEN packaging
                    ELSE NULL
                END
"""


class SqliteAggregator:
    """External, order-independent grouping of records into boxes."""

    def __init__(
        self,
        table: BatchTable,
        workdir: str | os.PathLike[str] | None = None,
        insert_chunk: int = 20_000,
        cache_kib: int = 8_000,
    ) -> None:
        self.table = table
        self._workdir_obj: tempfile.TemporaryDirectory | None = None
        if workdir is None:
            self._workdir_obj = tempfile.TemporaryDirectory(prefix="rdreview-")
            workdir = self._workdir_obj.name
        self.workdir = Path(workdir)
        self.workdir.mkdir(parents=True, exist_ok=True)
        self.db_path = self.workdir / "records.sqlite"
        self._conn = sqlite3.connect(str(self.db_path))
        self._conn.execute("PRAGMA journal_mode=OFF")
        self._conn.execute("PRAGMA synchronous=OFF")
        self._conn.execute("PRAGMA temp_store=FILE")
        self._conn.execute(f"PRAGMA cache_size=-{int(cache_kib)}")
        self._conn.executescript(_SCHEMA)
        self._chunk = insert_chunk
        self._buffer: list[tuple[str, str, str, str, int]] = []
        self._records = 0

    def add_record(self, record: RawRecord) -> None:
        self._buffer.append(
            (record.batch, record.box, record.face, record.packaging, int(record.reinspected))
        )
        self._records += 1
        if len(self._buffer) >= self._chunk:
            self._flush()

    def _flush(self) -> None:
        if not self._buffer:
            return
        self._conn.executemany(_UPSERT, self._buffer)
        self._buffer.clear()

    def finish(self) -> "AggregationStats":
        self._flush()
        self._conn.commit()
        conflicts = self._conn.execute(
            "SELECT COUNT(*) FROM faces WHERE packaging IS NULL"
        ).fetchone()[0]
        if not conflicts:
            conflicts = self._conn.execute(
                """
                SELECT COUNT(*) FROM (
                    SELECT batch, box
                    FROM faces
                    GROUP BY batch, box
                    HAVING COUNT(DISTINCT packaging) <> 1
                )
                """
            ).fetchone()[0]
        if conflicts:
            sample = self._conn.execute(
                """
                SELECT batch, box FROM faces GROUP BY batch, box
                HAVING COUNT(DISTINCT packaging) <> 1
                LIMIT 5
                """
            ).fetchall()
            raise RecordError(
                "同一箱号被标成了两种包装，无法判定归属: "
                + ", ".join(f"{batch}/{box}" for batch, box in sample)
            )
        cursor = self._conn.execute(
            """
            SELECT batch, box, packaging, COUNT(*), SUM(damaged), SUM(records)
            FROM faces
            GROUP BY batch, box
            ORDER BY batch, box
            """
        )
        boxes = 0
        for batch, _box, packaging, faces, damaged, records in cursor:
            self.table.add_box(batch, packaging, int(damaged), int(faces), int(records))
            boxes += 1
        self._conn.close()
        if self._workdir_obj is not None:
            self._workdir_obj.cleanup()
            self._workdir_obj = None
        else:
            try:
                os.unlink(self.db_path)
            except FileNotFoundError:
                pass
        return AggregationStats(
            records=self._records,
            boxes=boxes,
            batches=len(self.table.batches),
            duplicate_box_arm_conflicts=0,
        )

    def close(self) -> None:
        try:
            self._conn.close()
        finally:
            if self._workdir_obj is not None:
                self._workdir_obj.cleanup()
                self._workdir_obj = None


@dataclass(frozen=True)
class AggregationStats:
    records: int
    boxes: int
    batches: int
    duplicate_box_arm_conflicts: int


def read_csv_records(
    path: str | os.PathLike[str],
    columns: Mapping[str, str] | None = None,
    arm_aliases: Mapping[str, str] | None = None,
) -> Iterator[RawRecord]:
    cols = dict(DEFAULT_COLUMNS if columns is None else columns)
    with open(path, "r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        if reader.fieldnames is None:
            raise RecordError(f"{path}: 缺少表头")
        missing = [name for name in cols.values() if name not in reader.fieldnames]
        if missing:
            raise RecordError(f"{path}: 缺少列 {missing}; 实际列 {reader.fieldnames}")
        for line, row in enumerate(reader, start=2):
            try:
                batch = str(row[cols["batch"]]).strip()
                box = str(row[cols["box"]]).strip()
                face = str(row[cols["face"]]).strip()
                packaging = normalize_arm(row[cols["packaging"]], arm_aliases)
                flag = parse_flag(row[cols["reinspected"]])
            except RecordError as exc:
                raise RecordError(f"{path}:{line}: {exc}") from None
            if not batch or not box or not face:
                raise RecordError(f"{path}:{line}: batch/box/face 不能为空")
            yield RawRecord(batch, box, face, packaging, flag)


def aggregate(
    records: Iterable[RawRecord],
    arms: tuple[str, str] = ("A", "B"),
    workdir: str | os.PathLike[str] | None = None,
) -> tuple[BatchTable, AggregationStats]:
    table = BatchTable(arms=arms)
    aggregator = SqliteAggregator(table, workdir=workdir)
    try:
        for record in records:
            aggregator.add_record(record)
        stats = aggregator.finish()
    except BaseException:
        aggregator.close()
        raise
    return table, stats


def aggregate_paths(
    paths: Iterable[str | os.PathLike[str]],
    columns: Mapping[str, str] | None = None,
    arm_aliases: Mapping[str, str] | None = None,
    arms: tuple[str, str] = ("A", "B"),
    workdir: str | os.PathLike[str] | None = None,
) -> tuple[BatchTable, AggregationStats]:
    def generator() -> Iterator[RawRecord]:
        for path in paths:
            yield from read_csv_records(path, columns=columns, arm_aliases=arm_aliases)

    return aggregate(generator(), arms=arms, workdir=workdir)
