"""流式输入读取：CSV / JSONL，宽表（一片一行、一台一列）与长表（一片一台一行）。

内存原则：逐行读取、逐片交出，绝不在读取阶段保存全量判片。百万片 × 二十台
的宽表走 ``iter_wide_pieces``；长表由 :class:`ceramic_review.accum.Accumulator`
按片分组后同样流式消化。

支持的列名（去空格/下划线、忽略大小写后匹配，也接受中文）：

* 片号：``piece_id / pid / id / 片号 / 样片编号``
* 颜色：``color / colour / 颜色 / 色号 / 釉色``
* 批次：``batch / batch_id / 批次 / 批号``
* 长表检台列：``station / station_id / 检台 / 验片台 / 台号``
* 长表判断列：``decision / judgment / result / label / 判定 / 结论 / 判断``
* 人工真值：``truth / manual / 人工确认 / 真值 / 确认结果``
* 抽查类别：``review_class / class / 复核类别 / 抽样类别``
"""

from __future__ import annotations

import csv
import gzip
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterator, Iterable

from .labels import LabelVocab

META_ID = {"piece_id", "pieceid", "pid", "id", "sample_id", "sampleid", "sample_no", "sampleno", "piece_no", "pieceno", "样片id", "样片编号", "片号", "编号", "样品号", "样片号"}
META_COLOR = {"color", "colour", "color_name", "colorname", "颜色", "色号", "颜色类别", "釉色", "花色"}
META_BATCH = {"batch", "batch_id", "batchid", "lot", "lot_id", "lotid", "batch_no", "batchno", "批次", "批号", "批次号", "录入批次"}
STATION_KEYS = {"station", "station_id", "stationid", "station_name", "stationname", "machine", "台", "检台", "验片台", "检台编号", "台号", "工位", "设备", "验片台编号"}
DECISION_KEYS = {"decision", "judgment", "judgement", "verdict", "result", "label", "value", "pred", "prediction", "判断", "判定", "结论", "检台判断", "结果", "输出", "判片"}
TRUTH_KEYS = {"truth", "ground_truth", "groundtruth", "gt", "manual", "manual_result", "manualresult", "manual_truth", "manualtruth", "confirmed", "confirm", "human", "label", "真值", "人工确认", "人工结果", "确认结果", "真实结果", "人工判定", "人工真值"}
CLASS_KEYS = {"review_class", "class", "stratum_class", "stratumclass", "audit_class", "auditclass", "抽样类别", "复核类别", "类别", "类型", "分层类别"}
STRATUM_KEYS = {"stratum", "stratum_id", "stratumid", "layer", "stratum_name", "层", "抽样层", "分层", "分层id"}
REVIEWER_KEYS = {"reviewer", "operator", "inspector", "复核人", "确认人", "人工复核人"}
COUNT_KEYS = {"count", "n", "num", "number", "total", "quantity", "cnt", "数量", "件数", "片数", "总数"}
PLAN_POP_KEYS = {"population_n", "population", "pop_n", "popn", "n_pop", "npop", "total_n", "totaln", "population_count", "populationcount", "总体数", "总体片数", "层总体", "总体数量", "批次数量"}
PLAN_SAMP_KEYS = {"sampled_n", "sampled", "sample_n", "samplen", "n_sample", "nsample", "audited_n", "auditedn", "reviewed_n", "reviewedn", "抽样数", "抽取数", "复核数", "样本数", "已抽数", "实际抽取"}
PLAN_PI_KEYS = {"inclusion_prob", "inclusionprob", "inclusion", "sampling_fraction", "samplingfraction", "fraction", "pi", "prob", "抽样比例", "抽取比例", "比例", "抽样率", "抽取率"}

TABLE_SUFFIXES = {".csv", ".tsv", ".jsonl", ".ndjson", ".json", ".gz"}


def norm_key(key: Any) -> str:
    if key is None:
        return ""
    s = str(key).strip().lower()
    for ch in ("_", " ", "-", "　"):
        s = s.replace(ch, "")
    return s


# 列名集合统一归一化（norm_key 幂等），之后可直接与归一化表头做成员判断
META_ID = {norm_key(k) for k in META_ID}
META_COLOR = {norm_key(k) for k in META_COLOR}
META_BATCH = {norm_key(k) for k in META_BATCH}
STATION_KEYS = {norm_key(k) for k in STATION_KEYS}
DECISION_KEYS = {norm_key(k) for k in DECISION_KEYS}
TRUTH_KEYS = {norm_key(k) for k in TRUTH_KEYS}
CLASS_KEYS = {norm_key(k) for k in CLASS_KEYS}
STRATUM_KEYS = {norm_key(k) for k in STRATUM_KEYS}
REVIEWER_KEYS = {norm_key(k) for k in REVIEWER_KEYS}
COUNT_KEYS = {norm_key(k) for k in COUNT_KEYS}
PLAN_POP_KEYS = {norm_key(k) for k in PLAN_POP_KEYS}
PLAN_SAMP_KEYS = {norm_key(k) for k in PLAN_SAMP_KEYS}
PLAN_PI_KEYS = {norm_key(k) for k in PLAN_PI_KEYS}


def pick(row: MappingLike, keys: set[str]) -> Any:
    """按归一化列名取值；找不到返回 None。"""
    if not isinstance(row, dict):
        return None
    for k, v in row.items():
        if norm_key(k) in keys:
            return v
    return None


# 类型别名（避免在运行时引入 typing.Mapping 细节）
MappingLike = dict


@dataclass(frozen=True)
class CompositionRow:
    color: str
    count: int
    batch: str | None = None


@dataclass(frozen=True)
class ManualRecord:
    truth: int
    stratum: str | None = None
    review_class: str | None = None
    reviewer: str | None = None


@dataclass(frozen=True)
class WidePiece:
    pid: str
    color: str
    batch: str | None
    codes: tuple[int | None, ...]  # 与 station_index 对齐；None 表示该台缺测


@dataclass(frozen=True)
class LongRow:
    pid: str
    color: str
    batch: str | None
    station: str
    code: int


def expand_paths(paths: Iterable[str | Path]) -> list[Path]:
    """把文件 / 目录 / glob 展开成排序后的输入文件列表。"""
    result: list[Path] = []
    for raw in paths:
        p = Path(raw)
        if any(ch in str(raw) for ch in "*?["):
            result.extend(sorted(Path().glob(str(raw))))
        elif p.is_dir():
            files = [
                q for q in p.rglob("*")
                if q.is_file() and (q.suffix.lower() in TABLE_SUFFIXES or q.name.endswith(".csv.gz"))
                and not any(part.startswith(".") for part in q.relative_to(p).parts)
            ]
            result.extend(sorted(files))
        elif p.exists():
            result.append(p)
        else:
            raise FileNotFoundError(f"输入路径不存在: {raw}")
    # 去重保序
    seen: set[Path] = set()
    uniq: list[Path] = []
    for p in result:
        rp = p.resolve()
        if rp not in seen:
            seen.add(rp)
            uniq.append(p)
    return uniq


def _open_text(path: Path):
    if str(path).lower().endswith(".gz"):
        return gzip.open(path, "rt", encoding="utf-8-sig", newline="")
    return open(path, "r", encoding="utf-8-sig", newline="")


def _is_jsonl(path: Path) -> bool:
    suf = path.suffix.lower()
    if suf in (".jsonl", ".ndjson"):
        return True
    if suf == ".json":
        # 数组 JSON 不在流式支持范围内；按行尝试，首字符为 [ 时给出明确错误
        with _open_text(path) as f:
            head = f.read(1)
        if head == "[":
            raise ValueError(
                f"{path} 是单个 JSON 数组；请转成 JSONL（每行一个对象）或 CSV，"
                f"百万片场景不要用一次性数组文件"
            )
    return False


def iter_table_rows(path: str | Path) -> Iterator[dict]:
    """流式产出 CSV/TSV 或 JSONL 的 dict 行。"""
    path = Path(path)
    if _is_jsonl(path):
        with _open_text(path) as f:
            for lineno, line in enumerate(f, 1):
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError as exc:
                    raise ValueError(f"{path}:{lineno} 不是合法 JSON: {exc}") from exc
                if not isinstance(obj, dict):
                    raise ValueError(f"{path}:{lineno} JSONL 每行必须是对象")
                yield obj
        return

    delimiter = "\t" if path.suffix.lower() == ".tsv" else ","
    with _open_text(path) as f:
        reader = csv.reader(f, delimiter=delimiter)
        try:
            header = next(reader)
        except StopIteration:
            return
        norm_header = [norm_key(h) for h in header]
        for lineno, row in enumerate(reader, start=2):
            if not row or all(not str(c).strip() for c in row):
                continue
            if len(row) < len(header):
                row = row + [""] * (len(header) - len(row))
            yield {header[i]: row[i] for i in range(len(header))}


def _find_column(header_norm: list[str], keys: set[str]) -> int | None:
    for i, h in enumerate(header_norm):
        if h in keys:
            return i
    return None


def _row_get(row: dict, keys: set[str]) -> str | None:
    v = pick(row, keys)
    if v is None:
        return None
    s = str(v).strip()
    return s or None


def read_composition(path: str | Path) -> list[CompositionRow]:
    """读取原始批次构成：颜色 + 数量（可选批次列）。"""
    rows: list[CompositionRow] = []
    for row in iter_table_rows(path):
        color = _row_get(row, META_COLOR)
        count_raw = pick(row, COUNT_KEYS | PLAN_POP_KEYS)
        if color is None:
            raise ValueError(f"{path} 批次构成缺少颜色列（color/颜色）: {row}")
        if count_raw is None or str(count_raw).strip() == "":
            raise ValueError(f"{path} 颜色 {color} 缺少数量列（count/数量）")
        try:
            count = int(float(str(count_raw).replace(",", "").strip()))
        except ValueError as exc:
            raise ValueError(f"{path} 颜色 {color} 数量不是整数: {count_raw!r}") from exc
        if count < 0:
            raise ValueError(f"{path} 颜色 {color} 数量为负: {count}")
        batch = _row_get(row, META_BATCH)
        rows.append(CompositionRow(color=color, count=count, batch=batch))
    if not rows:
        raise ValueError(f"{path} 批次构成为空")
    return rows


def read_manual(path: str | Path, vocab: LabelVocab | None = None) -> dict[str, ManualRecord]:
    """读取人工确认结果，返回 ``片号 -> ManualRecord``。"""
    vocab = vocab or LabelVocab.default()
    out: dict[str, ManualRecord] = {}
    for row in iter_table_rows(path):
        pid = _row_get(row, META_ID)
        if pid is None:
            raise ValueError(f"{path} 人工复核行缺少片号列: {row}")
        truth_raw = pick(row, TRUTH_KEYS)
        if truth_raw is None or str(truth_raw).strip() == "":
            raise ValueError(f"{path} 片 {pid} 缺少人工真值列（truth/人工确认）")
        truth = vocab.truth_code(truth_raw)
        stratum = _row_get(row, STRATUM_KEYS)
        class_raw = pick(row, CLASS_KEYS)
        review_class = vocab.class_code(class_raw) if class_raw is not None and str(class_raw).strip() else None
        reviewer = _row_get(row, REVIEWER_KEYS)
        if pid in out:
            # 同片重复录入：以最后一次为准，但保留冲突可见性由调用方统计
            pass
        out[pid] = ManualRecord(truth=truth, stratum=stratum, review_class=review_class, reviewer=reviewer)
    if not out:
        raise ValueError(f"{path} 人工确认结果为空")
    return out


def read_plan_rows(path: str | Path) -> list[dict[str, str]]:
    """读取抽查方案原始行（列名宽松），交给 sampling 层构造。"""
    return [dict(row) for row in iter_table_rows(path)]


def _is_long_row(row: dict) -> bool:
    return pick(row, STATION_KEYS) is not None and pick(row, DECISION_KEYS) is not None


def discover_stations(paths: Iterable[str | Path]) -> list[str]:
    """发现全部检台名，保持首次出现顺序。

    宽表：读每个文件表头，扣除元数据列后其余列即检台；
    长表：流式扫描检台列（长表通常较小或按片分组）。
    """
    stations: list[str] = []
    seen: set[str] = set()

    def add(name: str) -> None:
        if name and name not in seen:
            seen.add(name)
            stations.append(name)

    for path in expand_paths(paths):
        try:
            if _is_jsonl(path):
                for row in iter_table_rows(path):
                    if _is_long_row(row):
                        add(str(pick(row, STATION_KEYS)).strip())
                    else:
                        _add_wide_station_keys(row, add, header_only=False)
            else:
                with _open_text(path) as f:
                    reader = csv.reader(f, delimiter="\t" if path.suffix.lower() == ".tsv" else ",")
                    try:
                        header = next(reader)
                    except StopIteration:
                        continue
                    norm = [norm_key(h) for h in header]
                    if _find_column(norm, STATION_KEYS) is not None and _find_column(norm, DECISION_KEYS) is not None:
                        # 长表：扫描整列
                        si = _find_column(norm, STATION_KEYS)
                        for row in reader:
                            if si < len(row) and row[si].strip():
                                add(row[si].strip())
                    else:
                        for h, hn in zip(header, norm):
                            if hn in META_ID or hn in META_COLOR or hn in META_BATCH:
                                continue
                            if hn in TRUTH_KEYS or hn in CLASS_KEYS or hn in STRATUM_KEYS or hn in REVIEWER_KEYS:
                                continue
                            add(str(h).strip())
        except (OSError, UnicodeDecodeError) as exc:
            raise ValueError(f"读取检台列表失败 {path}: {exc}") from exc
    return stations


def _add_wide_station_keys(row: dict, add, header_only: bool) -> None:
    nested = pick(row, {"decisions", "judgments", "stations", "results", "labels"})
    if isinstance(nested, dict):
        for k in nested:
            add(str(k).strip())
        return
    for k in row:
        nk = norm_key(k)
        if nk in META_ID or nk in META_COLOR or nk in META_BATCH:
            continue
        if nk in STATION_KEYS or nk in DECISION_KEYS or nk in TRUTH_KEYS:
            continue
        add(str(k).strip())


def iter_wide_pieces(
    path: str | Path,
    vocab: LabelVocab,
    station_index: dict[str, int],
) -> Iterator[WidePiece]:
    """流式产出宽表片记录；codes 按全局 ``station_index`` 对齐。"""
    path = Path(path)
    s_count = len(station_index)
    if _is_jsonl(path):
        for row in iter_table_rows(path):
            yield _wide_from_json_row(row, vocab, station_index, s_count)
        return

    with _open_text(path) as f:
        delimiter = "\t" if path.suffix.lower() == ".tsv" else ","
        reader = csv.reader(f, delimiter=delimiter)
        try:
            header = next(reader)
        except StopIteration:
            return
        norm = [norm_key(h) for h in header]
        id_i = _find_column(norm, META_ID)
        color_i = _find_column(norm, META_COLOR)
        batch_i = _find_column(norm, META_BATCH)
        if id_i is None:
            raise ValueError(f"{path} 宽表缺少片号列（piece_id/片号），表头: {header}")
        if color_i is None:
            raise ValueError(f"{path} 宽表缺少颜色列（color/颜色），表头: {header}")
        station_cols: list[tuple[int, str]] = []
        for i, (h, hn) in enumerate(zip(header, norm)):
            if i in (id_i, color_i, batch_i):
                continue
            if hn in TRUTH_KEYS or hn in CLASS_KEYS or hn in STRATUM_KEYS or hn in REVIEWER_KEYS:
                continue
            name = str(h).strip()
            if name:
                station_cols.append((i, name))
        for lineno, row in enumerate(reader, start=2):
            if not row or all(not str(c).strip() for c in row):
                continue
            if len(row) <= max(id_i, color_i):
                raise ValueError(f"{path}:{lineno} 列数不足")
            pid = row[id_i].strip()
            color = row[color_i].strip()
            batch = row[batch_i].strip() if batch_i is not None and batch_i < len(row) else None
            if not pid or not color:
                raise ValueError(f"{path}:{lineno} 片号或颜色为空")
            codes: list[int | None] = [None] * s_count
            for ci, name in station_cols:
                if name not in station_index:
                    # 发现阶段应已覆盖；兜底注册由 Accumulator 不支持，这里直接报错更清晰
                    raise ValueError(f"{path}:{lineno} 检台 {name!r} 不在检台列表中")
                if ci >= len(row):
                    continue
                token = row[ci].strip()
                if token == "":
                    continue  # 缺测
                codes[station_index[name]] = vocab.decision_code(token)
            yield WidePiece(pid=pid, color=color, batch=batch or None, codes=tuple(codes))


def _wide_from_json_row(row: dict, vocab: LabelVocab, station_index: dict[str, int], s_count: int) -> WidePiece:
    pid = _row_get(row, META_ID)
    color = _row_get(row, META_COLOR)
    if pid is None or color is None:
        raise ValueError(f"JSONL 宽表记录缺少片号/颜色: {row}")
    batch = _row_get(row, META_BATCH)
    codes: list[int | None] = [None] * s_count
    nested = pick(row, {"decisions", "judgments", "stations", "results", "labels"})
    if isinstance(nested, dict):
        items = nested.items()
    else:
        items = ((k, v) for k, v in row.items()
                 if norm_key(k) not in META_ID | META_COLOR | META_BATCH
                 and norm_key(k) not in TRUTH_KEYS | CLASS_KEYS | STRATUM_KEYS | REVIEWER_KEYS
                 and norm_key(k) not in STATION_KEYS | DECISION_KEYS)
    for name, token in items:
        name = str(name).strip()
        if name not in station_index:
            raise ValueError(f"JSONL 检台 {name!r} 不在检台列表中")
        if token is None or (isinstance(token, str) and not token.strip()):
            continue
        codes[station_index[name]] = vocab.decision_code(token)
    return WidePiece(pid=pid, color=color, batch=batch, codes=tuple(codes))


def iter_long_rows(path: str | Path, vocab: LabelVocab) -> Iterator[LongRow]:
    """流式产出长表行（每行一个片-台判断）。"""
    path = Path(path)
    for row in iter_table_rows(path):
        pid = _row_get(row, META_ID)
        color = _row_get(row, META_COLOR)
        station = _row_get(row, STATION_KEYS)
        decision_raw = pick(row, DECISION_KEYS)
        if pid is None or color is None or station is None or decision_raw is None:
            raise ValueError(
                f"{path} 长表行必须含 片号/颜色/检台/判断 四列，实际: {row}"
            )
        yield LongRow(
            pid=pid,
            color=color,
            batch=_row_get(row, META_BATCH),
            station=station,
            code=vocab.decision_code(decision_raw),
        )


def file_is_long(path: str | Path) -> bool:
    """快速判断文件是长表还是宽表（读表头/首行）。"""
    path = Path(path)
    if _is_jsonl(path):
        with _open_text(path) as f:
            for line in f:
                line = line.strip()
                if line:
                    return _is_long_row(json.loads(line))
        return False
    with _open_text(path) as f:
        reader = csv.reader(f, delimiter="\t" if path.suffix.lower() == ".tsv" else ",")
        try:
            header = next(reader)
        except StopIteration:
            return False
        norm = [norm_key(h) for h in header]
        return _find_column(norm, STATION_KEYS) is not None and _find_column(norm, DECISION_KEYS) is not None
