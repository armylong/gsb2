"""运行产物：追加式哈希链记录、原子 checkpoint、分数输出与核对。

``<run_dir>/`` 布局::

    config.json           本次运行的全部配置与数据规范哈希（恢复时校验）
    run.json              运行状态 running/completed/interrupted（原子写）
    updates.jsonl         每轮一条记录（含空轮），每条带前一条哈希与自身哈希
    checkpoint/model.npz  最近一次已提交轮次后的模型参数
    checkpoint/checkpoint.json  游标 / 最后记录哈希 / 参数哈希
    scores.npy            最终每张照片的分数（行序 = photo_ids.json）
    photo_ids.json        与 scores.npy 对齐的规范照片 ID
    scores.jsonl          便于肉眼核对的 photo_id -> score

提交协议（崩溃安全）：先 append + flush + fsync 记录，再原子替换 checkpoint。
恢复时以 updates.jsonl 的连续轮次记录数为游标；checkpoint 仅作加速与交叉
校验，二者不一致时以记录链为准并重写 checkpoint。
"""

from __future__ import annotations

import json
import os
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np

from . import RECORD_VERSION
from .canonical import canonical_json, sha256_text
from .errors import RunStateError
from .model import LinearRankModel

GENESIS_HASH = "0" * 64


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def atomic_write_json(path: Path, obj: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(json.dumps(obj, ensure_ascii=False, indent=2, sort_keys=True))
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_name, path)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


class RunStore:
    def __init__(self, run_dir: str | Path):
        self.dir = Path(run_dir)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.checkpoint_dir = self.dir / "checkpoint"
        self.checkpoint_dir.mkdir(parents=True, exist_ok=True)
        self.records_path = self.dir / "updates.jsonl"
        self.config_path = self.dir / "config.json"
        self.status_path = self.dir / "run.json"
        self.model_path = self.checkpoint_dir / "model.npz"
        self.checkpoint_meta_path = self.checkpoint_dir / "checkpoint.json"
        self.scores_path = self.dir / "scores.npy"
        self.photo_ids_path = self.dir / "photo_ids.json"
        self.scores_jsonl_path = self.dir / "scores.jsonl"
        self.run_id = f"run-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}-{uuid.uuid4().hex[:8]}"

    # ---------------- config / status ----------------

    def write_config(self, config: dict[str, Any]) -> dict[str, Any]:
        config = dict(config)
        config.setdefault("run_id", self.run_id)
        config["config_hash"] = sha256_text(
            canonical_json({k: v for k, v in config.items() if k != "config_hash"})
        )
        atomic_write_json(self.config_path, config)
        self.run_id = config["run_id"]
        return config

    def read_config(self) -> dict[str, Any]:
        if not self.config_path.is_file():
            raise RunStateError(f"缺少配置文件 {self.config_path}，无法恢复")
        return json.loads(self.config_path.read_text(encoding="utf-8"))

    def write_status(self, state: str, **extra: Any) -> None:
        payload = {"state": state, "updated_at": utc_now_iso(), "run_id": self.run_id}
        payload.update(extra)
        atomic_write_json(self.status_path, payload)

    def read_status(self) -> dict[str, Any]:
        if self.status_path.is_file():
            return json.loads(self.status_path.read_text(encoding="utf-8"))
        return {"state": "unknown"}

    # ---------------- records hash chain ----------------

    def read_records(self) -> list[dict[str, Any]]:
        if not self.records_path.is_file():
            return []
        records: list[dict[str, Any]] = []
        for lineno, line in enumerate(self.records_path.read_text(encoding="utf-8").splitlines(), 1):
            line = line.strip()
            if line:
                records.append(json.loads(line))
        return records

    def _record_body_hash(self, record: dict[str, Any]) -> str:
        body = {k: v for k, v in record.items() if k != "record_hash"}
        return sha256_text(canonical_json(body))

    def append_record(self, record: dict[str, Any]) -> dict[str, Any]:
        record = dict(record)
        record.setdefault("record_version", RECORD_VERSION)
        records = self.read_records()
        record["seq"] = len(records)
        record["prev_record_sha256"] = records[-1]["record_hash"] if records else GENESIS_HASH
        record["record_hash"] = self._record_body_hash(record)
        with self.records_path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")
            f.flush()
            os.fsync(f.fileno())
        return record

    def verify_chain(self) -> list[str]:
        """返回问题列表；空列表表示哈希链与序号完整。"""
        problems: list[str] = []
        records = self.read_records()
        prev = GENESIS_HASH
        for i, rec in enumerate(records):
            if rec.get("seq") != i:
                problems.append(f"第 {i} 条记录 seq={rec.get('seq')} 不连续")
            if rec.get("prev_record_sha256") != prev:
                problems.append(f"第 {i} 条记录 {rec.get('round_id')} 的前向哈希断链")
            expected = self._record_body_hash(rec)
            if rec.get("record_hash") != expected:
                problems.append(f"第 {i} 条记录 {rec.get('round_id')} 的自身哈希不匹配（记录被改动？）")
            prev = rec.get("record_hash", "")
        return problems

    # ---------------- checkpoint ----------------

    def save_checkpoint(self, model: LinearRankModel, cursor: int, last_record: dict[str, Any],
                        config_hash: str) -> None:
        model.save(self.model_path)
        meta = {
            "cursor": int(cursor),
            "last_round_index": int(last_record["round_index"]),
            "last_round_id": last_record["round_id"],
            "last_record_hash": last_record["record_hash"],
            "params_sha256": model.params_hash(),
            "config_hash": config_hash,
            "saved_at": utc_now_iso(),
        }
        atomic_write_json(self.checkpoint_meta_path, meta)

    def load_checkpoint_meta(self) -> dict[str, Any] | None:
        if self.checkpoint_meta_path.is_file():
            return json.loads(self.checkpoint_meta_path.read_text(encoding="utf-8"))
        return None

    def load_model(self) -> LinearRankModel | None:
        if self.model_path.is_file():
            return LinearRankModel.load(self.model_path)
        return None

    def resume_cursor_and_model(self) -> tuple[int, LinearRankModel | None, list[str]]:
        """以记录链为准恢复游标；交叉校验 checkpoint。

        返回 (cursor, model_or_None, warnings)。
        """
        records = self.read_records()
        problems = self.verify_chain()
        if problems:
            raise RunStateError("更新记录链校验失败，拒绝恢复:\n  - " + "\n  - ".join(problems))
        cursor = len(records)
        warnings: list[str] = []
        meta = self.load_checkpoint_meta()
        model = self.load_model()
        if meta is not None:
            if int(meta.get("cursor", -1)) != cursor:
                warnings.append(
                    f"checkpoint.cursor={meta.get('cursor')} 与记录数 {cursor} 不一致，"
                    "以 updates.jsonl 为准（可能崩溃在记录提交与 checkpoint 替换之间）"
                )
            if cursor > 0:
                last = records[-1]
                if meta.get("last_record_hash") != last.get("record_hash"):
                    warnings.append("checkpoint 最后记录哈希与日志末条不一致，以日志为准")
                if model is not None and meta.get("params_sha256") != model.params_hash():
                    raise RunStateError("checkpoint 模型参数哈希与 checkpoint.json 记录不一致")
                if model is not None and last.get("params_after_sha256") != model.params_hash():
                    warnings.append(
                        "checkpoint 模型参数与末条记录的 params_after 不一致；"
                        "将按记录重放校验（建议运行 reconcile --recompute）"
                    )
        if cursor > 0 and model is None:
            raise RunStateError(f"已有 {cursor} 条提交记录但缺少 checkpoint/model.npz")
        return cursor, model, warnings

    # ---------------- scores ----------------

    def write_scores(self, photo_ids: list[str], scores: np.ndarray) -> None:
        scores = np.asarray(scores, dtype=np.float64)
        if scores.shape != (len(photo_ids),):
            raise RunStateError("分数数量与照片 ID 数量不一致")
        tmp = self.scores_path.with_name("scores.npy.tmp")
        with open(tmp, "wb") as f:
            np.save(f, scores)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.scores_path)
        atomic_write_json(self.photo_ids_path, {"photo_ids": list(photo_ids)})
        with self.scores_jsonl_path.open("w", encoding="utf-8") as f:
            for pid, score in zip(photo_ids, scores):
                f.write(json.dumps({"photo_id": pid, "score": float(score)}, ensure_ascii=False) + "\n")


def load_scores(run_dir: str | Path) -> tuple[list[str], np.ndarray]:
    store = RunStore(run_dir)
    ids_obj = json.loads(store.photo_ids_path.read_text(encoding="utf-8"))
    ids = list(ids_obj["photo_ids"])
    with open(store.scores_path, "rb") as f:
        scores = np.load(f, allow_pickle=False)
    return ids, np.asarray(scores, dtype=np.float64)


# ---------------------------------------------------------------------------
# 核对 / 重放
# ---------------------------------------------------------------------------


def reconcile_run(run_dir: str | Path, recompute: bool = False,
                  tol: float = 1e-9) -> dict[str, Any]:
    """核对一个运行目录。

    基础检查：记录链、seq/round 连续性、参数哈希链、checkpoint 一致性、
    分数文件与最终参数一致性。``recompute=True`` 时用 config 重放全部轮次，
    逐条比对损失 / 梯度范数 / 更新范数 / 参数哈希（这是恢复点可从输出记录
    核对的最强证据）。
    """
    from .canonical import load_dataset, pack_all
    from .engine import build_model_from_config, run_round_once

    store = RunStore(run_dir)
    report: dict[str, Any] = {"run_dir": str(store.dir), "ok": True, "checks": [],
                              "max_abs_diffs": {}}

    def check(name: str, ok: bool, detail: str = "") -> None:
        report["checks"].append({"name": name, "ok": bool(ok), "detail": detail})
        if not ok:
            report["ok"] = False

    if not store.config_path.is_file():
        check("config_exists", False, "缺少 config.json")
        return report
    config = store.read_config()
    records = store.read_records()
    check("records_present", len(records) > 0, f"{len(records)} 条轮次记录")

    chain_problems = store.verify_chain()
    check("hash_chain", not chain_problems, "; ".join(chain_problems) or "哈希链完整")

    # round_index 连续且与 seq 一致
    idx_ok = all(r.get("round_index") == i and r.get("seq") == i for i, r in enumerate(records))
    check("round_index_contiguous", idx_ok, "每条记录 seq/round_index 从 0 连续")

    # 参数哈希链
    param_chain_ok = True
    detail = []
    for i, rec in enumerate(records):
        if i > 0:
            if rec.get("params_before_sha256") != records[i - 1].get("params_after_sha256"):
                param_chain_ok = False
                detail.append(f"round {rec.get('round_id')} 参数链断裂")
        if rec.get("status") == "empty":
            if rec.get("params_before_sha256") != rec.get("params_after_sha256"):
                param_chain_ok = False
                detail.append(f"空轮 {rec.get('round_id')} 不应改变参数")
            if rec.get("update_norm") not in (0, 0.0, None):
                param_chain_ok = False
                detail.append(f"空轮 {rec.get('round_id')} update_norm 非 0")
    check("params_hash_chain", param_chain_ok, "; ".join(detail) or "参数哈希逐轮衔接，空轮不变参")

    meta = store.load_checkpoint_meta()
    if meta is not None and records:
        last = records[-1]
        ck_ok = (
            int(meta.get("cursor", -1)) == len(records)
            and meta.get("last_record_hash") == last.get("record_hash")
            and meta.get("params_sha256") == last.get("params_after_sha256")
        )
        check("checkpoint_matches_log", ck_ok,
              f"cursor={meta.get('cursor')} last_round={meta.get('last_round_id')}")
        model = store.load_model()
        check("checkpoint_params_hash", model is not None
              and model.params_hash() == meta.get("params_sha256"),
              "model.npz 哈希与 checkpoint.json 一致")

    # 分数文件核对
    if store.scores_path.is_file() and store.photo_ids_path.is_file():
        try:
            ids, scores = load_scores(store.dir)
            check("scores_shape", len(ids) == len(scores), f"{len(ids)} 张照片分数")
            if meta is not None and store.model_path.is_file():
                model = store.load_model()
                ds = load_dataset(config["data_dir"])
                expected = model.scores(ds.photos.X)
                max_diff = float(np.max(np.abs(expected - scores))) if len(expected) else 0.0
                report["max_abs_diffs"]["scores_vs_checkpoint_model"] = max_diff
                check("scores_match_checkpoint", max_diff <= tol,
                      f"分数与 checkpoint 模型推断最大绝对差 {max_diff:.3e}（容差 {tol:g}）")
        except (OSError, KeyError, ValueError) as exc:
            check("scores_readable", False, repr(exc))

    if recompute:
        try:
            ds = load_dataset(config["data_dir"], allow_unknown_group=bool(config.get("auto_register_groups", False)))
            packed = pack_all(ds)
            model = build_model_from_config(ds, config)
            max_loss = max_upd = max_grad = 0.0
            hash_mismatch: list[str] = []
            for i, (pack, rec) in enumerate(zip(packed, records)):
                outcome = run_round_once(pack, model, ds.photos.X, workers=1, pool=None,
                                         round_index=i, fault=None,
                                         lr=float(config["lr"]), l2=float(config.get("l2", 0.0)))
                if rec.get("status") == "empty":
                    if outcome.empty:
                        continue
                    hash_mismatch.append(f"round {i}: 记录为空轮但重放有有效比较")
                    continue
                max_loss = max(max_loss, abs(outcome.loss - float(rec["loss"])))
                max_grad = max(max_grad, abs(outcome.grad_norm - float(rec["grad_norm"])))
                max_upd = max(max_upd, abs(outcome.update_norm - float(rec["update_norm"])))
                if model.params_hash() != rec.get("params_after_sha256"):
                    hash_mismatch.append(f"round {i} ({rec.get('round_id')}) 参数哈希不一致")
            report["max_abs_diffs"]["recompute_loss"] = max_loss
            report["max_abs_diffs"]["recompute_grad_norm"] = max_grad
            report["max_abs_diffs"]["recompute_update_norm"] = max_upd
            numeric_ok = max_loss <= tol and max_grad <= tol and max_upd <= tol
            check("recompute_numeric", numeric_ok,
                  f"重放最大差 loss={max_loss:.3e} grad_norm={max_grad:.3e} "
                  f"update_norm={max_upd:.3e}（容差 {tol:g}）")
            check("recompute_params_hash", not hash_mismatch,
                  "; ".join(hash_mismatch[:5]) or "逐轮重放参数哈希与记录完全一致")
        except Exception as exc:  # 重放本身失败也要在报告里体现
            check("recompute", False, f"重放失败: {type(exc).__name__}: {exc}")

    return report
