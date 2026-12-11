"""分块数据契约与流式读写。

一份分块（chunk）描述若干张工单，每张工单包含：
- ticket_id: 工单唯一标识（UTF-8 字符串）
- features:  定长 float32 特征向量
- label:     复测步骤标签；-1 / None 表示本批尚未给出有效标签

支持两种容器：
1. 二进制 ``.rtfl``（默认）：记录定长、顺序解析，整文件不入内存，
   适合百万级工单的本机回放。
2. ``.jsonl``：一行一条 JSON，便于人工造数与临时标签文件。

二进制布局（小端）::

    magic   = b'RTFL'
    version = u16
    hlen    = u32, 其后 hlen 字节为 UTF-8 JSON 头
    头字段: {"schema_version": int, "n_features": int, "n_classes": int, "name": str}
    记录重复:
        u32 id_len | id 字节 | f32 * n_features | i32 label   # label=-1 表示缺标签
"""

from __future__ import annotations

import hashlib
import json
import struct
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator, Optional

MAGIC = b"RTFL"
FORMAT_VERSION = 1
NO_LABEL = -1


class ChunkError(ValueError):
    """分块内容不符合契约（schema 不一致、特征长度错误、标签越界等）。"""


@dataclass(frozen=True)
class ChunkHeader:
    schema_version: int
    n_features: int
    n_classes: int
    name: str = ""

    def to_json(self) -> bytes:
        return json.dumps(
            {
                "schema_version": self.schema_version,
                "n_features": self.n_features,
                "n_classes": self.n_classes,
                "name": self.name,
            },
            ensure_ascii=False,
            sort_keys=True,
        ).encode("utf-8")

    @classmethod
    def from_json(cls, raw: bytes) -> "ChunkHeader":
        obj = json.loads(raw.decode("utf-8"))
        return cls(
            schema_version=int(obj["schema_version"]),
            n_features=int(obj["n_features"]),
            n_classes=int(obj["n_classes"]),
            name=str(obj.get("name", "")),
        )


@dataclass(frozen=True)
class TicketRecord:
    ticket_id: str
    features: "object"  # np.ndarray float32
    label: Optional[int]  # None 表示无有效标签


class BinaryChunkWriter:
    """流式写 ``.rtfl`` 分块，不缓存历史记录。"""

    def __init__(self, path: str | Path, header: ChunkHeader):
        self.path = Path(path)
        self.header = header
        self._fh = None
        self.n_written = 0

    def __enter__(self) -> "BinaryChunkWriter":
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._fh = open(self.path, "wb")
        head = self.header.to_json()
        self._fh.write(MAGIC)
        self._fh.write(struct.pack("<H", FORMAT_VERSION))
        self._fh.write(struct.pack("<I", len(head)))
        self._fh.write(head)
        return self

    def write(self, ticket_id: str, features, label: Optional[int]) -> None:
        import numpy as np

        arr = np.ascontiguousarray(features, dtype="<f4")
        if arr.shape != (self.header.n_features,):
            raise ChunkError(
                f"{ticket_id}: 特征长度 {arr.shape[0]} != 契约 {self.header.n_features}"
            )
        if not np.isfinite(arr).all():
            raise ChunkError(f"{ticket_id}: 特征含 NaN/Inf")
        lab = NO_LABEL if label is None else int(label)
        if lab != NO_LABEL and not (0 <= lab < self.header.n_classes):
            raise ChunkError(f"{ticket_id}: 标签 {lab} 越界 [0,{self.header.n_classes})")
        tid = ticket_id.encode("utf-8")
        self._fh.write(struct.pack("<I", len(tid)))
        self._fh.write(tid)
        self._fh.write(arr.tobytes())
        self._fh.write(struct.pack("<i", lab))
        self.n_written += 1

    def __exit__(self, *exc) -> None:
        if self._fh is not None:
            self._fh.flush()
            self._fh.close()
            self._fh = None


class BinaryChunkReader:
    """逐条读 ``.rtfl``，返回 :class:`TicketRecord`，内存占用恒定。"""

    def __init__(self, path: str | Path):
        self.path = Path(path)
        self._fh = None
        self.header: Optional[ChunkHeader] = None

    def __enter__(self) -> "BinaryChunkReader":
        self._fh = open(self.path, "rb")
        magic = self._fh.read(4)
        if magic != MAGIC:
            raise ChunkError(f"{self.path}: 非法 magic {magic!r}")
        (ver,) = struct.unpack("<H", self._fh.read(2))
        if ver != FORMAT_VERSION:
            raise ChunkError(f"{self.path}: 不支持的格式版本 {ver}")
        (hlen,) = struct.unpack("<I", self._fh.read(4))
        self.header = ChunkHeader.from_json(self._fh.read(hlen))
        return self

    def __iter__(self) -> Iterator[TicketRecord]:
        import numpy as np

        k = self.header.n_features
        rec_tail = 4 * k + 4  # 特征 + 标签
        fh = self._fh
        while True:
            head = fh.read(4)
            if not head:
                return
            (id_len,) = struct.unpack("<I", head)
            tid = fh.read(id_len).decode("utf-8")
            payload = fh.read(rec_tail)
            if len(payload) != rec_tail:
                raise ChunkError(f"{self.path}: 工单 {tid} 记录截断")
            feats = np.frombuffer(payload[: 4 * k], dtype="<f4").copy()
            (lab,) = struct.unpack("<i", payload[4 * k :])
            yield TicketRecord(ticket_id=tid, features=feats,
                               label=None if lab == NO_LABEL else lab)

    def __exit__(self, *exc) -> None:
        if self._fh is not None:
            self._fh.close()
            self._fh = None


class JsonlChunkReader:
    """JSONL 分块读取，每行 ``{"ticket_id", "features", "label"?}``。"""

    def __init__(self, path: str | Path, expected_header: Optional[ChunkHeader] = None):
        self.path = Path(path)
        self.header = expected_header
        self._declared = None

    def __enter__(self) -> "JsonlChunkReader":
        import numpy as np

        # 只读首行推断契约，随后以生成式流式读取，不缓存全量。
        with open(self.path, "r", encoding="utf-8") as fh:
            first = fh.readline()
        if not first.strip():
            raise ChunkError(f"{self.path}: 空 JSONL 分块")
        obj = json.loads(first)
        self._declared = ChunkHeader(
            schema_version=int(obj.get("schema_version", 1)),
            n_features=len(obj["features"]),
            n_classes=int(obj["n_classes"]) if "n_classes" in obj else 0,
            name=obj.get("name", ""),
        )
        if self.header is None:
            self.header = self._declared
        return self

    def __iter__(self) -> Iterator[TicketRecord]:
        import numpy as np

        with open(self.path, "r", encoding="utf-8") as fh:
            for lineno, line in enumerate(fh, start=1):
                if not line.strip():
                    continue
                obj = json.loads(line)
                feats = np.ascontiguousarray(obj["features"], dtype="<f4")
                if feats.shape != (self.header.n_features,):
                    raise ChunkError(
                        f"{self.path}:{lineno} 特征长度 {feats.shape[0]} "
                        f"!= 契约 {self.header.n_features}"
                    )
                lab = obj.get("label", None)
                if lab is not None and lab < 0:
                    lab = None
                yield TicketRecord(ticket_id=str(obj["ticket_id"]), features=feats, label=lab)

    def __exit__(self, *exc) -> None:
        return None


def open_chunk(path: str | Path, expected_header: Optional[ChunkHeader] = None):
    """按后缀自动选择读取器。"""
    p = Path(path)
    if p.suffix == ".jsonl":
        return JsonlChunkReader(p, expected_header)
    if p.suffix == ".rtfl":
        return BinaryChunkReader(p)
    raise ChunkError(f"{p}: 未知分块后缀（支持 .rtfl / .jsonl）")


def file_sha256(path: str | Path) -> str:
    """分块文件内容指纹，审计记录用，流式 1MB 分块计算。"""
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def read_label_file(path: str | Path) -> dict[str, int]:
    """读取迟到标签 JSONL：每行 ``{"ticket_id", "label"}``。"""
    out: dict[str, int] = {}
    with open(path, "r", encoding="utf-8") as fh:
        for lineno, line in enumerate(fh, start=1):
            if not line.strip():
                continue
            obj = json.loads(line)
            tid = str(obj["ticket_id"])
            lab = int(obj["label"])
            if lab < 0:
                raise ChunkError(f"{path}:{lineno} 非法标签 {lab}")
            if tid in out and out[tid] != lab:
                raise ChunkError(f"{path}: 工单 {tid} 标签冲突")
            out[tid] = lab
    return out
