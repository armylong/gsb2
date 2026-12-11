"""输入/输出：JSONL 流式读写、JSON 文档、原子落盘与结果序列化。

JSONL 是本项目的主数据契约（一行一条回执），可以逐行流式处理，
避免把整班数据读进内存；``.json`` 文档（数组或 {"records": [...]}）
也支持，但会整体解析。
"""

from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path
from typing import Any, Iterable, Iterator

from .core import SampleResult


def iter_jsonl(path: str | os.PathLike[str]) -> Iterator[tuple[int, dict[str, Any]]]:
    """逐行产出 ``(行号(从1开始), 记录dict)``；空行跳过。"""
    p = Path(path)
    with p.open("r", encoding="utf-8") as fh:
        for lineno, line in enumerate(fh, start=1):
            stripped = line.strip()
            if not stripped:
                continue
            try:
                obj = json.loads(stripped)
            except json.JSONDecodeError as exc:
                raise ValueError(f"{p}:{lineno} 不是合法 JSON: {exc}") from exc
            if not isinstance(obj, dict):
                raise ValueError(f"{p}:{lineno} 记录必须是 JSON 对象")
            yield lineno, obj


def read_jsonl(path: str | os.PathLike[str]) -> list[dict[str, Any]]:
    return [obj for _, obj in iter_jsonl(path)]


def read_records(path: str | os.PathLike[str]) -> list[dict[str, Any]]:
    """读取 .jsonl/.ndjson 或 .json（数组或包络对象）。"""
    p = Path(path)
    suffix = p.suffix.lower()
    if suffix in (".jsonl", ".ndjson"):
        return read_jsonl(p)
    with p.open("r", encoding="utf-8") as fh:
        data = json.load(fh)
    if isinstance(data, list):
        return [r for r in data if isinstance(r, dict)]
    if isinstance(data, dict):
        for key in ("records", "samples", "receipts", "data"):
            if isinstance(data.get(key), list):
                return [r for r in data[key] if isinstance(r, dict)]
    raise ValueError(f"无法从 {p} 识别记录数组（需要 JSON 数组或 records/samples 字段）")


def write_jsonl(path: str | os.PathLike[str], records: Iterable[dict[str, Any]]) -> int:
    """把记录逐行写成 JSONL，返回写入条数。"""
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    n = 0
    with p.open("w", encoding="utf-8") as fh:
        for rec in records:
            fh.write(json.dumps(rec, ensure_ascii=False, separators=(",", ":")))
            fh.write("\n")
            n += 1
    return n


def write_results_jsonl(path: str | os.PathLike[str],
                        results: Iterable[SampleResult]) -> int:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    n = 0
    with p.open("w", encoding="utf-8") as fh:
        for res in results:
            fh.write(json.dumps(res.to_dict(), ensure_ascii=False))
            fh.write("\n")
            n += 1
    return n


def atomic_write_text(path: str | os.PathLike[str], text: str) -> None:
    """同目录临时文件 + os.replace 原子替换，避免半写文件被重开读到。"""
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{p.name}.", suffix=".tmp", dir=str(p.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            # mkstemp 默认 0600；产物按常规可读权限落盘（受 umask 约束前
            # 显式给到 0644，便于质检/同机其他进程核对）。
            os.fchmod(fh.fileno(), 0o644)
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, p)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def dump_json(obj: Any, *, indent: int | None = 2, sort_keys: bool = False) -> str:
    return json.dumps(obj, ensure_ascii=False, indent=indent, sort_keys=sort_keys,
                      allow_nan=False)


def write_json_atomic(path: str | os.PathLike[str], obj: Any,
                      *, sort_keys: bool = False) -> None:
    atomic_write_text(path, dump_json(obj, sort_keys=sort_keys) + "\n")
