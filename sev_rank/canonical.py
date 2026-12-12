"""数据加载、规范表示与内容哈希。

磁盘上的推荐布局（``--data`` 指向该目录）::

    data_dir/
      features.npz          # 键: photo_id(字符串数组), X(float64 [N, d])
      groups.jsonl          # 每行 {"group_id": "g1", "weight": 1.0}（可缺省=1）
      rounds/
        00_r0.jsonl         # 每轮一个文件；空文件表示“本轮没有任何有效比较”
        01_r1.jsonl
        ...

每个比较行的规范字段::

    {"cmp_id": "c-0001", "group_id": "g1",
     "higher": "photo_007",   # 更严重的照片（期望得分更高）
     "lower":  "photo_012"}   # 较轻的对照/照片

也接受 ``rounds.jsonl``（每行带 ``round_id``）或单个 ``comparisons.jsonl``。
所有顺序（文件行序、组块顺序）在载入后都按稳定 ID 重排，因此重放时
组内行序改变不会改变样本对应与计算结果。
"""

from __future__ import annotations

import csv
import hashlib
import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable

import numpy as np

from .errors import DataError

# ---------------------------------------------------------------------------
# 规范 JSON / 哈希
# ---------------------------------------------------------------------------


def canonical_json(obj: Any) -> str:
    """确定性 JSON 序列化：键排序、无多余空白、禁止 NaN。"""
    return json.dumps(
        obj,
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
        allow_nan=False,
    )


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def hash_float_array(arr: np.ndarray) -> str:
    """对 float64 数组的原始字节求哈希（形状/ dtype 也纳入）。"""
    a = np.ascontiguousarray(arr, dtype=np.float64)
    h = hashlib.sha256()
    h.update(repr(a.shape).encode("ascii"))
    h.update(b"\0")
    h.update(a.tobytes())
    return h.hexdigest()


# ---------------------------------------------------------------------------
# 规范数据结构
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Comparison:
    cmp_id: str
    group_id: str
    higher: str  # 更严重（排序目标中应得更高分）
    lower: str


@dataclass
class GroupData:
    group_id: str
    weight: float
    comparisons: list[Comparison] = field(default_factory=list)  # 按 cmp_id 排序


@dataclass
class RoundData:
    round_id: str
    index: int  # 业务轮次的时间顺序（来自文件名 / round_id 首次出现顺序）
    groups: list[GroupData]  # 按 group_id 规范排序


@dataclass
class PhotoTable:
    ids: list[str]                 # 规范顺序：字典序
    X: np.ndarray                  # float64 [N, d]，与 ids 行对齐
    row_of: dict[str, int]

    def __len__(self) -> int:
        return len(self.ids)

    @property
    def dim(self) -> int:
        return int(self.X.shape[1])


@dataclass
class Dataset:
    data_dir: Path
    photos: PhotoTable
    group_weights: dict[str, float]
    rounds: list[RoundData]
    features_hash: str
    annotations_hash: str
    dataset_hash: str

    def round_hash(self, round_data: RoundData) -> str:
        return round_canonical_hash(round_data)


def round_canonical_hash(rd: RoundData) -> str:
    """一轮业务样本的规范哈希：与比较行/组块的原始排列顺序无关。"""
    payload = {
        "round_id": rd.round_id,
        "groups": [
            {
                "group_id": g.group_id,
                "weight": float(g.weight),
                "comparisons": [
                    [c.cmp_id, c.higher, c.lower] for c in g.comparisons
                ],
            }
            for g in rd.groups
        ],
    }
    return sha256_text(canonical_json(payload))


def dataset_canonical_hash(photos: PhotoTable, rounds: list[RoundData]) -> tuple[str, str, str]:
    features_payload = {
        "photo_ids": list(photos.ids),
        "X_sha256": hash_float_array(photos.X),
    }
    features_hash = sha256_text(canonical_json(features_payload))

    ann_payload = [
        {
            "round_id": rd.round_id,
            "groups": [
                {
                    "group_id": g.group_id,
                    "weight": float(g.weight),
                    "comparisons": [[c.cmp_id, c.higher, c.lower] for c in g.comparisons],
                }
                for g in rd.groups
            ],
        }
        for rd in rounds
    ]
    annotations_hash = sha256_text(canonical_json(ann_payload))
    dataset_hash = sha256_text(features_hash + "|" + annotations_hash)
    return features_hash, annotations_hash, dataset_hash


# ---------------------------------------------------------------------------
# 小工具
# ---------------------------------------------------------------------------


def _read_jsonl(path: Path) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise DataError(f"无法读取 {path}: {exc}") from exc
    for lineno, line in enumerate(text.splitlines(), start=1):
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError as exc:
            raise DataError(f"{path}:{lineno} 不是合法 JSON: {exc}") from exc
        if not isinstance(obj, dict):
            raise DataError(f"{path}:{lineno} 每行必须是 JSON 对象")
        rows.append(obj)
    return rows


def _first_key(row: dict[str, Any], keys: Iterable[str]) -> Any:
    for key in keys:
        if key in row and row[key] is not None:
            return row[key]
    return None


def _as_str(value: Any, what: str, path: Path | None = None) -> str:
    if isinstance(value, (bytes, bytearray)):
        value = bytes(value).decode("utf-8")
    text = str(value).strip()
    if not text:
        where = f"（{path}）" if path is not None else ""
        raise DataError(f"{what} 为空{where}")
    return text


# ---------------------------------------------------------------------------
# 特征表加载
# ---------------------------------------------------------------------------

_ID_KEYS = ("photo_id", "photo_ids", "image_id", "img_id", "id", "photo", "filename", "file")
_X_KEYS = ("X", "x", "features", "feature", "vectors", "embeddings")


def _load_features_npz(path: Path) -> PhotoTable:
    try:
        with np.load(path, allow_pickle=False) as z:
            keys = set(z.files)
            id_key = next((k for k in _ID_KEYS if k in keys), None)
            x_key = next((k for k in _X_KEYS if k in keys), None)
            if id_key is None or x_key is None:
                raise DataError(
                    f"{path} 缺少特征数组：需要一个 ID 数组（如 photo_id）和一个特征矩阵（如 X），"
                    f"实际键为 {sorted(keys)}"
                )
            raw_ids = z[id_key]
            X = np.asarray(z[x_key], dtype=np.float64)
            ids = [_as_str(v, f"特征 ID（{id_key}）", path) for v in raw_ids.tolist()]
    except DataError:
        raise
    except (OSError, ValueError) as exc:
        raise DataError(f"读取特征文件 {path} 失败: {exc}") from exc
    return _build_photo_table(ids, X, path)


def _load_features_csv(path: Path) -> PhotoTable:
    try:
        with path.open("r", encoding="utf-8-sig", newline="") as f:
            reader = csv.reader(f)
            rows = list(reader)
    except OSError as exc:
        raise DataError(f"无法读取 {path}: {exc}") from exc
    if len(rows) < 2:
        raise DataError(f"{path} 至少需要表头和一行特征")
    header = [h.strip() for h in rows[0]]
    id_col = next((i for i, h in enumerate(header) if h.lower() in _ID_KEYS), 0)
    feat_cols = [i for i in range(len(header)) if i != id_col]
    if not feat_cols:
        raise DataError(f"{path} 没有特征列（除 ID 列 {header[id_col]!r} 外）")
    ids: list[str] = []
    values: list[list[float]] = []
    for lineno, row in enumerate(rows[1:], start=2):
        if not any(cell.strip() for cell in row):
            continue
        if id_col >= len(row):
            raise DataError(f"{path}:{lineno} 缺少 ID 列")
        ids.append(row[id_col].strip())
        try:
            values.append([float(row[i]) for i in feat_cols if i < len(row)])
        except ValueError as exc:
            raise DataError(f"{path}:{lineno} 特征列存在非数值: {exc}") from exc
    if not ids:
        raise DataError(f"{path} 没有数据行")
    width = len(values[0])
    if any(len(v) != width for v in values):
        raise DataError(f"{path} 各行列数不一致")
    X = np.asarray(values, dtype=np.float64)
    return _build_photo_table(ids, X, path)


def _load_features_npy_ids(path: Path) -> PhotoTable:
    npy_path = path.with_suffix(".npy") if path.suffix == ".txt" else path
    ids_path = path.with_suffix(".txt") if path.suffix == ".npy" else path
    try:
        X = np.load(npy_path, allow_pickle=False)
        ids = [
            line.strip()
            for line in ids_path.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
    except OSError as exc:
        raise DataError(f"读取特征 {path} 失败: {exc}") from exc
    return _build_photo_table(ids, np.asarray(X, dtype=np.float64), path)


def _build_photo_table(ids: list[str], X: np.ndarray, source: Path) -> PhotoTable:
    if X.ndim != 2:
        raise DataError(f"{source} 特征矩阵必须是二维 [N, d]，实际 shape={X.shape}")
    if len(ids) != X.shape[0]:
        raise DataError(f"{source} ID 数量 {len(ids)} 与特征行数 {X.shape[0]} 不一致")
    if len(set(ids)) != len(ids):
        dupes = sorted({i for i in ids if ids.count(i) > 1})[:5]
        raise DataError(f"{source} 存在重复照片 ID，例如 {dupes}")
    if not np.all(np.isfinite(X)):
        raise DataError(f"{source} 特征中包含 NaN/Inf，请先清洗")
    order = np.argsort(np.asarray(ids), kind="stable")
    canon_ids = [ids[i] for i in order]
    canon_X = np.ascontiguousarray(X[order], dtype=np.float64)
    row_of = {pid: i for i, pid in enumerate(canon_ids)}
    return PhotoTable(ids=canon_ids, X=canon_X, row_of=row_of)


def load_photos(data_dir: Path) -> PhotoTable:
    npz = data_dir / "features.npz"
    if npz.is_file():
        return _load_features_npz(npz)
    csv_path = data_dir / "features.csv"
    if csv_path.is_file():
        return _load_features_csv(csv_path)
    npy = data_dir / "features.npy"
    if npy.is_file() and (data_dir / "photo_ids.txt").is_file():
        return _load_features_npy_ids(npy)
    raise DataError(
        f"在 {data_dir} 下找不到 features.npz / features.csv / features.npy+photo_ids.txt"
    )


# ---------------------------------------------------------------------------
# 组权重
# ---------------------------------------------------------------------------


def load_group_weights(data_dir: Path) -> dict[str, float]:
    path = data_dir / "groups.jsonl"
    if path.is_file():
        rows = _read_jsonl(path)
    else:
        csv_path = data_dir / "groups.csv"
        if csv_path.is_file():
            with csv_path.open("r", encoding="utf-8-sig", newline="") as f:
                rows = list(csv.DictReader(f))
        else:
            return {}
    weights: dict[str, float] = {}
    for lineno, row in enumerate(rows, start=1):
        gid = _as_str(_first_key(row, ("group_id", "group", "id")), "group_id", path)
        if gid in weights:
            raise DataError(f"{path} 中组 {gid!r} 的权重重复定义")
        raw_w = _first_key(row, ("weight", "group_weight", "w"))
        w = 1.0 if raw_w is None else float(raw_w)
        if not np.isfinite(w) or w < 0:
            raise DataError(f"{path}:{lineno} 组 {gid!r} 权重必须是 >=0 的有限数，得到 {raw_w!r}")
        weights[gid] = w
    return weights


# ---------------------------------------------------------------------------
# 比较行规范化
# ---------------------------------------------------------------------------

_WINNER_A = {
    "a", "photo_a", "image_a", "img_a", "left", "x", "1", "a>b", "a>b ",
    "higher", "severer", "more_severe", "severe_a", "true", "yes",
}
_WINNER_B = {
    "b", "photo_b", "image_b", "img_b", "right", "y", "0", "b>a",
    "lower", "milder", "less_severe", "severe_b", "false", "no",
}


def normalize_comparison_row(row: dict[str, Any], source: Path, lineno: int) -> Comparison:
    """把多种常见标注写法归一为 (cmp_id, group_id, higher, lower)。"""
    cmp_id = _first_key(row, ("cmp_id", "comparison_id", "pair_id", "id", "cid"))
    group_id = _first_key(row, ("group_id", "group", "group_name", "batch_id"))
    if cmp_id is None:
        raise DataError(f"{source}:{lineno} 缺少比较 ID（cmp_id/pair_id），稳定 ID 是恢复与核对的基础")
    if group_id is None:
        raise DataError(f"{source}:{lineno} 比较 {cmp_id!r} 缺少 group_id")
    cmp_id = _as_str(cmp_id, "cmp_id", source)
    group_id = _as_str(group_id, "group_id", source)

    higher = _first_key(row, ("higher", "higher_id", "severer", "severer_id", "more_severe", "severe"))
    lower = _first_key(row, ("lower", "lower_id", "milder", "milder_id", "less_severe", "mild"))

    if higher is None or lower is None:
        a = _first_key(row, ("a", "photo_a", "image_a", "img_a", "photo_id_a", "left_id", "left", "x_id"))
        b = _first_key(row, ("b", "photo_b", "image_b", "img_b", "photo_id_b", "right_id", "right", "y_id"))
        if a is None or b is None:
            raise DataError(
                f"{source}:{lineno} 比较 {cmp_id!r} 需要 higher/lower 字段，"
                "或 a/b 端点加 winner/label 方向"
            )
        a_s, b_s = _as_str(a, "端点 a", source), _as_str(b, "端点 b", source)
        winner = _first_key(row, ("winner", "label", "preferred", "choice", "result", "verdict", "y"))
        if winner is None:
            raise DataError(f"{source}:{lineno} 比较 {cmp_id!r} 只有 a/b 但缺少 winner/label 方向")
        w = _as_str(winner, "winner", source).strip().lower()
        if w in _WINNER_A or w == a_s:
            higher, lower = a_s, b_s
        elif w in _WINNER_B or w == b_s:
            higher, lower = b_s, a_s
        else:
            raise DataError(
                f"{source}:{lineno} 比较 {cmp_id!r} 的 winner={winner!r} 无法对应到端点 {a_s!r}/{b_s!r}"
            )
    else:
        higher = _as_str(higher, "higher", source)
        lower = _as_str(lower, "lower", source)

    if higher == lower:
        raise DataError(f"{source}:{lineno} 比较 {cmp_id!r} 的两个端点相同: {higher!r}")
    return Comparison(cmp_id=cmp_id, group_id=group_id, higher=higher, lower=lower)


# ---------------------------------------------------------------------------
# 轮次加载
# ---------------------------------------------------------------------------


def _build_rounds_from_rows(
    raw_rounds: list[tuple[str, list[dict[str, Any]], Path]],
    group_weights: dict[str, float],
    photo_ids: set[str],
    allow_unknown_group: bool,
) -> list[RoundData]:
    """raw_rounds: [(round_id, rows, source_path), ...]，顺序即业务顺序。"""
    rounds: list[RoundData] = []
    seen_cmp: dict[str, str] = {}
    for index, (round_id, rows, source) in enumerate(raw_rounds):
        groups: dict[str, list[Comparison]] = {}
        for lineno, row in enumerate(rows, start=1):
            cmp = normalize_comparison_row(row, source, lineno)
            if cmp.cmp_id in seen_cmp:
                raise DataError(
                    f"cmp_id {cmp.cmp_id!r} 重复：首次出现在 {seen_cmp[cmp.cmp_id]}，"
                    f"又出现在 {source}:{lineno}"
                )
            seen_cmp[cmp.cmp_id] = f"{source}:{lineno}"
            for endpoint in (cmp.higher, cmp.lower):
                if endpoint not in photo_ids:
                    raise DataError(
                        f"{source}:{lineno} 比较 {cmp.cmp_id!r} 引用了特征表中不存在的照片 "
                        f"{endpoint!r}"
                    )
            if cmp.group_id not in group_weights:
                if allow_unknown_group:
                    group_weights[cmp.group_id] = 1.0
                else:
                    raise DataError(
                        f"{source}:{lineno} 比较 {cmp.cmp_id!r} 的组 {cmp.group_id!r} 未在 "
                        "groups.jsonl 中定义（如确需自动注册，可加 --auto-register-groups）"
                    )
            groups.setdefault(cmp.group_id, []).append(cmp)

        group_data = [
            GroupData(
                group_id=gid,
                weight=float(group_weights[gid]),
                comparisons=sorted(comps, key=lambda c: (c.cmp_id, c.higher, c.lower)),
            )
            for gid, comps in sorted(groups.items(), key=lambda kv: kv[0])
        ]
        rounds.append(RoundData(round_id=round_id, index=index, groups=group_data))
    return rounds


def load_rounds(data_dir: Path, group_weights: dict[str, float], photos: PhotoTable,
                allow_unknown_group: bool = False) -> list[RoundData]:
    rounds_dir = data_dir / "rounds"
    raw_rounds: list[tuple[str, list[dict[str, Any]], Path]] = []

    if rounds_dir.is_dir():
        files = sorted(
            p for p in rounds_dir.iterdir()
            if p.is_file() and p.suffix in (".jsonl", ".json") and not p.name.startswith(".")
        )
        if not files:
            raise DataError(f"{rounds_dir} 存在但没有 .jsonl/.json 轮次文件")
        for path in files:
            rows = _read_jsonl(path) if path.suffix == ".jsonl" else json.loads(
                path.read_text(encoding="utf-8")
            )
            if isinstance(rows, dict):  # 单个 {"comparisons": [...]} 也行
                rows = rows.get("comparisons", [])
            if not isinstance(rows, list):
                raise DataError(f"{path} 必须是比较行数组 / JSONL")
            raw_rounds.append((path.stem, rows, path))
        return _build_rounds_from_rows(raw_rounds, group_weights, set(photos.ids),
                                       allow_unknown_group)

    rounds_jsonl = data_dir / "rounds.jsonl"
    if rounds_jsonl.is_file():
        rows = _read_jsonl(rounds_jsonl)
        buckets: dict[str, list[dict[str, Any]]] = {}
        order: list[str] = []
        for row in rows:
            rid = _as_str(
                _first_key(row, ("round_id", "round", "batch_id", "batch")),
                "round_id", rounds_jsonl,
            ) if _first_key(row, ("round_id", "round", "batch_id", "batch")) is not None else "round-0"
            if rid not in buckets:
                buckets[rid] = []
                order.append(rid)
            buckets[rid].append(row)
        # 可选清单：显式声明空轮次 / 轮次顺序
        manifest = data_dir / "rounds_manifest.json"
        if manifest.is_file():
            obj = json.loads(manifest.read_text(encoding="utf-8"))
            declared = obj.get("round_ids", obj.get("rounds", []))
            if not isinstance(declared, list):
                raise DataError(f"{manifest} 的 round_ids 必须是数组")
            new_order: list[str] = []
            for rid in declared:
                rid = str(rid)
                if rid not in new_order:
                    new_order.append(rid)
            for rid in order:
                if rid not in new_order:
                    new_order.append(rid)
            order = new_order
        raw_rounds = [(rid, buckets.get(rid, []), rounds_jsonl) for rid in order]
        return _build_rounds_from_rows(raw_rounds, group_weights, set(photos.ids),
                                       allow_unknown_group)

    comparisons = data_dir / "comparisons.jsonl"
    if comparisons.is_file():
        rows = _read_jsonl(comparisons)
        return _build_rounds_from_rows([("round-0", rows, comparisons)], group_weights,
                                      set(photos.ids), allow_unknown_group)

    raise DataError(
        f"在 {data_dir} 下找不到 rounds/ 目录、rounds.jsonl 或 comparisons.jsonl"
    )


def load_dataset(data_dir: str | Path, allow_unknown_group: bool = False) -> Dataset:
    data_dir = Path(data_dir).resolve()
    if not data_dir.is_dir():
        raise DataError(f"数据目录不存在: {data_dir}")
    photos = load_photos(data_dir)
    group_weights = load_group_weights(data_dir)
    rounds = load_rounds(data_dir, group_weights, photos, allow_unknown_group)
    features_hash, annotations_hash, dataset_hash = dataset_canonical_hash(photos, rounds)
    return Dataset(
        data_dir=data_dir,
        photos=photos,
        group_weights=group_weights,
        rounds=rounds,
        features_hash=features_hash,
        annotations_hash=annotations_hash,
        dataset_hash=dataset_hash,
    )


# ---------------------------------------------------------------------------
# 训练用的整数索引计划（避免每轮反复做 ID -> 行号映射）
# ---------------------------------------------------------------------------


@dataclass
class PreparedGroup:
    group_id: str
    weight: float
    hi: np.ndarray  # int64 [m]，更严重照片的规范行号
    lo: np.ndarray  # int64 [m]，较轻照片的规范行号

    @property
    def n_pairs(self) -> int:
        return int(self.hi.shape[0])


@dataclass
class PreparedRound:
    round_id: str
    index: int
    groups: list[PreparedGroup]  # 规范组序


def prepare_round(rd: RoundData, photos: PhotoTable) -> PreparedRound:
    groups: list[PreparedGroup] = []
    for g in rd.groups:
        hi = np.asarray([photos.row_of[c.higher] for c in g.comparisons], dtype=np.int64)
        lo = np.asarray([photos.row_of[c.lower] for c in g.comparisons], dtype=np.int64)
        groups.append(PreparedGroup(group_id=g.group_id, weight=g.weight, hi=hi, lo=lo))
    return PreparedRound(round_id=rd.round_id, index=rd.index, groups=groups)


def prepare_all(ds: Dataset) -> list[PreparedRound]:
    return [prepare_round(r, ds.photos) for r in ds.rounds]


# ---------------------------------------------------------------------------
# 分段打包表示（热路径）：把一轮所有组的配对拼成连续段
# ---------------------------------------------------------------------------


@dataclass
class PackedRound:
    """一轮的紧凑数值表示。

    第 g 个组的配对位于 ``hi[offsets[g]:offsets[g+1]]`` /
    ``lo[offsets[g]:offsets[g+1]]``；段内顺序就是按 cmp_id 规范排序后的
    比较顺序。组本身按 group_id 规范排列。
    """

    round_id: str
    index: int
    group_ids: list[str]
    weights: np.ndarray   # float64 [G]
    counts: np.ndarray     # int64   [G]，每组配对数（本轮均 >0）
    offsets: np.ndarray   # int64   [G+1]
    hi: np.ndarray        # int64   [M]，更严重照片的规范行号
    lo: np.ndarray        # int64   [M]，较轻照片的规范行号

    @property
    def n_groups(self) -> int:
        return len(self.group_ids)

    @property
    def n_pairs(self) -> int:
        return int(self.counts.sum()) if len(self.counts) else 0


def pack_round(rd: RoundData, photos: PhotoTable) -> PackedRound:
    gids: list[str] = []
    weights: list[float] = []
    counts: list[int] = []
    hi_parts: list[np.ndarray] = []
    lo_parts: list[np.ndarray] = []
    for g in rd.groups:  # rd.groups 已按 group_id 规范排序
        hi_parts.append(np.asarray([photos.row_of[c.higher] for c in g.comparisons],
                                    dtype=np.int64))
        lo_parts.append(np.asarray([photos.row_of[c.lower] for c in g.comparisons],
                                   dtype=np.int64))
        gids.append(g.group_id)
        weights.append(float(g.weight))
        counts.append(len(g.comparisons))
    if hi_parts:
        hi = np.concatenate(hi_parts)
        lo = np.concatenate(lo_parts)
        counts_arr = np.asarray(counts, dtype=np.int64)
        offsets = np.zeros(len(counts_arr) + 1, dtype=np.int64)
        np.cumsum(counts_arr, out=offsets[1:])
    else:
        hi = np.zeros(0, dtype=np.int64)
        lo = np.zeros(0, dtype=np.int64)
        counts_arr = np.zeros(0, dtype=np.int64)
        offsets = np.zeros(1, dtype=np.int64)
    return PackedRound(
        round_id=rd.round_id, index=rd.index, group_ids=gids,
        weights=np.asarray(weights, dtype=np.float64),
        counts=counts_arr, offsets=offsets, hi=hi, lo=lo,
    )


def pack_all(ds: Dataset) -> list[PackedRound]:
    return [pack_round(r, ds.photos) for r in ds.rounds]


def select_packed_groups(pack: PackedRound, positions: list[int]) -> PackedRound:
    """从规范打包轮中选出若干组（位置），重新打包成一个分片。

    每个被选组的段内容与顺序保持不变，因此同一组在任意分片里算出的
    逐组贡献与整轮计算时逐位相同。
    """
    if not positions:
        return PackedRound(
            round_id=pack.round_id, index=pack.index, group_ids=[],
            weights=np.zeros(0, dtype=np.float64),
            counts=np.zeros(0, dtype=np.int64),
            offsets=np.zeros(1, dtype=np.int64),
            hi=np.zeros(0, dtype=np.int64), lo=np.zeros(0, dtype=np.int64),
        )
    gids: list[str] = []
    weights: list[float] = []
    counts: list[int] = []
    hi_parts: list[np.ndarray] = []
    lo_parts: list[np.ndarray] = []
    for p in positions:
        start, end = int(pack.offsets[p]), int(pack.offsets[p + 1])
        gids.append(pack.group_ids[p])
        weights.append(float(pack.weights[p]))
        counts.append(int(pack.counts[p]))
        hi_parts.append(pack.hi[start:end])
        lo_parts.append(pack.lo[start:end])
    hi = np.concatenate(hi_parts)
    lo = np.concatenate(lo_parts)
    counts_arr = np.asarray(counts, dtype=np.int64)
    offsets = np.zeros(len(counts_arr) + 1, dtype=np.int64)
    np.cumsum(counts_arr, out=offsets[1:])
    return PackedRound(
        round_id=pack.round_id, index=pack.index, group_ids=gids,
        weights=np.asarray(weights, dtype=np.float64),
        counts=counts_arr, offsets=offsets, hi=hi, lo=lo,
    )


def count_valid_comparisons(rd: RoundData) -> int:
    return sum(len(g.comparisons) for g in rd.groups)
