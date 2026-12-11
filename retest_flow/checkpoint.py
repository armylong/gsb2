"""检查点：原子写、自校验、携带崩溃接续所需的悬置更新。"""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
from pathlib import Path

import numpy as np

from .model import PARAM_GROUPS, ModelSpec

CKPT_SUFFIX = ".npz"
TMP_SUFFIX = ".tmp"


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def save_checkpoint(
    path: str | Path,
    *,
    params: dict[str, np.ndarray],
    model_spec: ModelSpec,
    stage_id: int,
    last_consumed_seq: int,
    next_update_seq: int,
    pending_updates: list[dict],
    extra: dict | None = None,
) -> None:
    """原子写检查点（同目录临时文件 + os.replace）。

    调用顺序约定：先写检查点、再提交台账。若进程在两者之间崩溃，
    pending_updates 里的更新行会在接续时由台账幂等补登。
    """
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    meta = {
        "model_spec": model_spec.as_dict(),
        "stage_id": int(stage_id),
        "last_consumed_seq": int(last_consumed_seq),
        "next_update_seq": int(next_update_seq),
        "pending_updates": pending_updates,
        "extra": extra or {},
    }
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, suffix=TMP_SUFFIX)
    os.close(fd)
    tmp = Path(tmp_name)
    sidecar = tmp.with_suffix(".sha256")
    try:
        with open(tmp, "wb") as fh:
            np.savez(
                fh,
                meta_json=json.dumps(meta, sort_keys=True, ensure_ascii=False),
                **{name: np.ascontiguousarray(params[name], dtype="<f8") for name in
                   ("W1", "b1", "W2", "b2")},
            )
        digest = _sha256_file(tmp)
        sidecar.write_text(digest + "  " + path.name + "\n", encoding="ascii")
        os.replace(tmp, path)
        os.replace(sidecar, path.with_suffix(".npz.sha256"))
    finally:
        if tmp.exists():
            tmp.unlink()
        if sidecar.exists():
            sidecar.unlink()


def load_checkpoint(path: str | Path) -> dict:
    """读取并校验检查点，返回 params 与接续元数据。"""
    path = Path(path)
    if not path.exists():
        raise FileNotFoundError(path)
    sidecar = path.with_suffix(".npz.sha256")
    if sidecar.exists():
        expected = sidecar.read_text(encoding="ascii").split()[0]
        actual = _sha256_file(path)
        if expected != actual:
            raise RuntimeError(f"检查点 {path} 校验和不匹配（写坏/截断）")
    with np.load(path) as z:
        meta = json.loads(str(z["meta_json"]))
        params = {name: np.array(z[name], dtype=np.float64) for name in
                  ("W1", "b1", "W2", "b2")}
    bad = [g for g in PARAM_GROUPS if g not in ("input", "hidden")]
    assert not bad
    return {"params": params, "meta": meta,
            "model_spec": ModelSpec.from_dict(meta["model_spec"])}
