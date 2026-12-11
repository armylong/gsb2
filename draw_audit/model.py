"""领域模型、输入格式加载与约束校验。

输入文件是“考官列”形态的表格记录（与旧报告的列排列一致），最小示例::

    {
      "schema": "draw-audit/case-v1",
      "case_id": "demo",
      "subjects": [{"name": "语文", "attendance": 5},
                   {"name": "数学", "attendance": 4}],
      "examinees": [{"id": "P01", "subject": "语文"}],   // 可选；缺省按人数生成可区分 ID
      "examiners": [
        {"name": "考官甲", "capacity": 4,
         "allowed_subjects": ["语文", "数学"],
         "observed": {"语文": 3, "数学": 1}}
      ],
      "query": {"examiner": "考官甲", "subject": "语文", "observed_count": 3}
    }

也兼容旧报告式的 ``columns`` / ``examiner`` / ``counts`` 列名，以及
``subjects: ["语文", ...]`` + ``attendance: [5, ...]`` 的平行数组写法。

注意本工具采用的概率模型（与任务要求一致）：满足全部硬约束的**具体人员分配**
（每名考生是可区分的个体）等概率。考官容量是“恰好接收人数”的配额，因此
``sum(各科到场数) == sum(各考官容量)`` 是完整分配的前提。
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


SCHEMA = "draw-audit/case-v1"


class CaseFormatError(ValueError):
    """输入文件结构或字段不合法（区别于“记录在约束下排不出来”）。"""


@dataclass(frozen=True)
class Person:
    """一名可区分的考生。"""

    pid: str
    subject: int  # 科目在 Case.subject_names 中的下标


@dataclass
class Feasibility:
    """约束本身是否存在至少一种合法分配（二分图 b-匹配 / 最大流）。"""

    balanced: bool
    total_people: int
    total_capacity: int
    max_flow: int
    feasible: bool
    reason: str


@dataclass
class Case:
    case_id: str
    title: str
    subject_names: tuple[str, ...]
    subject_counts: tuple[int, ...]
    examiner_names: tuple[str, ...]
    capacities: tuple[int, ...]
    #: 每位考官允许的科目下标集合
    allowed: tuple[frozenset[int], ...]
    #: 实测抽签结果矩阵 observed[i][j]，考官×科目；记录不完整时为 None
    observed: tuple[tuple[int, ...], ...] | None
    #: 全部可区分考生（顺序即枚举时的人员池顺序）
    persons: tuple[Person, ...]
    #: 文件中给出的默认核查目标
    query: dict[str, Any] | None
    source_path: str | None = None
    raw: dict[str, Any] = field(default_factory=dict, repr=False)

    @property
    def n_subjects(self) -> int:
        return len(self.subject_names)

    @property
    def n_examiners(self) -> int:
        return len(self.examiner_names)

    @property
    def total_people(self) -> int:
        return sum(self.subject_counts)

    @property
    def total_capacity(self) -> int:
        return sum(self.capacities)

    def subject_index(self, name: str) -> int:
        try:
            return self.subject_names.index(name)
        except ValueError as exc:
            raise CaseFormatError(
                f"未知科目 {name!r}；可用科目：{list(self.subject_names)}"
            ) from exc

    def examiner_index(self, name: str) -> int:
        try:
            return self.examiner_names.index(name)
        except ValueError as exc:
            raise CaseFormatError(
                f"未知考官 {name!r}；可用考官：{list(self.examiner_names)}"
            ) from exc

    def persons_of_subject(self, j: int) -> tuple[Person, ...]:
        return tuple(p for p in self.persons if p.subject == j)


# --------------------------------------------------------------------------- #
# 加载
# --------------------------------------------------------------------------- #

def load_case(path: str | Path) -> Case:
    p = Path(path)
    try:
        text = p.read_text(encoding="utf-8")
    except OSError as exc:
        raise CaseFormatError(f"无法读取输入文件 {p}：{exc}") from exc
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise CaseFormatError(f"{p} 不是合法 JSON：{exc}") from exc
    case = case_from_dict(data)
    object.__setattr__(case, "source_path", str(p.resolve()))
    return case


def _as_int(value: Any, what: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise CaseFormatError(f"{what} 必须是整数，实际为 {value!r}")
    return value


def _parse_subjects(data: dict[str, Any]) -> tuple[list[str], list[int]]:
    raw = data.get("subjects")
    if raw is None:
        raise CaseFormatError("缺少 subjects（科目列表）")
    names: list[str] = []
    counts: list[int] = []

    if raw and all(isinstance(s, str) for s in raw):
        names = [str(s) for s in raw]
        counts_raw = data.get("attendance", data.get("subject_counts"))
        if counts_raw is None:
            raise CaseFormatError("subjects 为名称列表时还需提供 attendance 人数列表")
        if len(counts_raw) != len(names):
            raise CaseFormatError("attendance 长度与 subjects 不一致")
        counts = [_as_int(v, f"科目 {n} 的到场数") for n, v in zip(names, counts_raw)]
    else:
        for idx, item in enumerate(raw):
            if not isinstance(item, dict):
                raise CaseFormatError(f"subjects[{idx}] 必须是字符串或对象")
            name = str(item.get("name") or item.get("subject") or "")
            if not name:
                raise CaseFormatError(f"subjects[{idx}] 缺少 name")
            count = _as_int(
                item.get("attendance", item.get("count", item.get("n"))),
                f"科目 {name} 的到场数",
            )
            names.append(name)
            counts.append(count)

    if len(set(names)) != len(names):
        raise CaseFormatError(f"科目名称重复：{names}")
    if any(c < 0 for c in counts):
        raise CaseFormatError(f"科目到场数不能为负：{counts}")
    return names, counts


def _parse_observed_row(entry: dict[str, Any], names: list[str]) -> list[int] | None:
    if "observed" not in entry or entry["observed"] is None:
        return None
    obs = entry["observed"]
    if isinstance(obs, dict):
        return [_as_int(obs.get(n, 0), f"实测计数 {entry.get('name')} / {n}") for n in names]
    if isinstance(obs, (list, tuple)):
        if len(obs) != len(names):
            raise CaseFormatError(
                f"考官 {entry.get('name')} 的 observed 向量长度与科目数不一致"
            )
        return [_as_int(v, "observed 计数") for v in obs]
    raise CaseFormatError(f"考官 {entry.get('name')} 的 observed 格式无法识别")


def case_from_dict(data: dict[str, Any]) -> Case:
    if not isinstance(data, dict):
        raise CaseFormatError("输入根节点必须是 JSON 对象")

    # 兼容旧报告的 columns 列形态。
    if "examiners" not in data and "columns" in data:
        data = {**data, "examiners": data["columns"]}

    names, counts = _parse_subjects(data)
    j_index = {n: j for j, n in enumerate(names)}

    raw_examiners = data.get("examiners")
    if not isinstance(raw_examiners, list) or not raw_examiners:
        raise CaseFormatError("缺少 examiners（考官列列表）")

    e_names: list[str] = []
    capacities: list[int] = []
    allowed: list[frozenset[int]] = []
    obs_rows: list[list[int] | None] = []

    for i, entry in enumerate(raw_examiners):
        if not isinstance(entry, dict):
            raise CaseFormatError(f"examiners[{i}] 必须是对象")
        ename = str(
            entry.get("name")
            or entry.get("examiner")
            or entry.get("examiner_name")
            or ""
        )
        if not ename:
            raise CaseFormatError(f"examiners[{i}] 缺少 name/examiner")
        if ename in e_names:
            raise CaseFormatError(f"考官名称重复：{ename}")
        cap = _as_int(entry.get("capacity", entry.get("cap")), f"考官 {ename} 的容量")
        if cap < 0:
            raise CaseFormatError(f"考官 {ename} 的容量不能为负")

        allowed_raw = entry.get("allowed_subjects", entry.get("allowed", []))
        if isinstance(allowed_raw, str):
            allowed_raw = [allowed_raw]
        aidx: set[int] = set()
        for an in allowed_raw:
            an = str(an)
            if an not in j_index:
                raise CaseFormatError(
                    f"考官 {ename} 允许了未知科目 {an!r}；科目表：{names}"
                )
            aidx.add(j_index[an])
        if not aidx:
            raise CaseFormatError(f"考官 {ename} 没有声明任何允许科目")

        row = _parse_observed_row(entry, names)
        # 兼容 counts / observed_counts 平行向量列名。
        if row is None:
            for key in ("observed_counts", "counts", "observed_row"):
                if key in entry and entry[key] is not None:
                    vec = entry[key]
                    if isinstance(vec, dict):
                        row = [_as_int(vec.get(n, 0), f"实测计数 {ename}/{n}") for n in names]
                    else:
                        if len(vec) != len(names):
                            raise CaseFormatError(f"考官 {ename} 的 {key} 长度不一致")
                        row = [_as_int(v, f"实测计数 {ename}") for v in vec]
                    break

        e_names.append(ename)
        capacities.append(cap)
        allowed.append(frozenset(aidx))
        obs_rows.append(row)

    if all(r is not None for r in obs_rows):
        observed: tuple[tuple[int, ...], ...] | None = tuple(
            tuple(r) for r in obs_rows  # type: ignore[arg-type]
        )
    else:
        observed = None

    # 可区分考生名单（可选）；缺省时按各科人数生成稳定 ID。
    persons: list[Person] = []
    raw_persons = data.get("examinees", [])
    if raw_persons:
        seen_pids: set[str] = set()
        for k, p in enumerate(raw_persons):
            if not isinstance(p, dict):
                raise CaseFormatError(f"examinees[{k}] 必须是对象")
            pid = str(p.get("id") or p.get("pid") or f"P{k + 1:03d}")
            if pid in seen_pids:
                raise CaseFormatError(f"考生 ID 重复：{pid}")
            seen_pids.add(pid)
            subj = str(p.get("subject") or p.get("subject_name") or "")
            if subj not in j_index:
                raise CaseFormatError(f"考生 {pid} 的科目 {subj!r} 不在科目表中")
            persons.append(Person(pid, j_index[subj]))
        tally = [0] * len(names)
        for p in persons:
            tally[p.subject] += 1
        if tuple(tally) != tuple(counts):
            raise CaseFormatError(
                f"examinees 名单的各科人数 {tally} 与 attendance {counts} 不一致"
            )
    else:
        for j, (name, cnt) in enumerate(zip(names, counts)):
            for k in range(1, cnt + 1):
                persons.append(Person(f"{name}#{k:02d}", j))

    query = data.get("query")
    if query is not None and not isinstance(query, dict):
        raise CaseFormatError("query 必须是对象")

    return Case(
        case_id=str(data.get("case_id") or data.get("id") or "unnamed"),
        title=str(data.get("title") or data.get("description") or ""),
        subject_names=tuple(names),
        subject_counts=tuple(counts),
        examiner_names=tuple(e_names),
        capacities=tuple(capacities),
        allowed=tuple(allowed),
        observed=observed,
        persons=tuple(persons),
        query=query,
        raw=data,
    )


# --------------------------------------------------------------------------- #
# 记录与约束校验
# --------------------------------------------------------------------------- #

def validate_observed(case: Case) -> list[dict[str, Any]]:
    """核对实测抽签矩阵是否满足全部事先约束。

    返回问题列表；空列表表示记录在结构与约束层面完全合法（即“排得出来”）。
    这里只做硬约束核对；某读数是否落在精确分布支撑上由引擎判定。
    """
    issues: list[dict[str, Any]] = []
    if case.observed is None:
        return issues

    e, j = case.n_examiners, case.n_subjects
    obs = case.observed

    for i in range(e):
        ename = case.examiner_names[i]
        row = obs[i]
        if len(row) != j:
            issues.append(
                {
                    "code": "bad_dimension",
                    "examiner": ename,
                    "message": f"实测行长度 {len(row)} != 科目数 {j}",
                }
            )
            continue
        for k, v in enumerate(row):
            if isinstance(v, bool) or not isinstance(v, int) or v < 0:
                issues.append(
                    {
                        "code": "bad_count",
                        "examiner": ename,
                        "subject": case.subject_names[k],
                        "message": f"计数必须是非负整数，实际 {v!r}",
                    }
                )
                continue
            if v > 0 and k not in case.allowed[i]:
                issues.append(
                    {
                        "code": "subject_not_allowed",
                        "examiner": ename,
                        "subject": case.subject_names[k],
                        "value": v,
                        "message": (
                            f"考官 {ename} 按事先安排不能接科目 "
                            f"{case.subject_names[k]}，实测却有 {v} 人"
                        ),
                    }
                )
        row_sum = sum(row)
        if row_sum != case.capacities[i]:
            issues.append(
                {
                    "code": "row_sum_mismatch",
                    "examiner": ename,
                    "expected": case.capacities[i],
                    "actual": row_sum,
                    "message": (
                        f"考官 {ename} 实测人数合计 {row_sum} "
                        f"与其固定容量 {case.capacities[i]} 不一致"
                    ),
                }
            )

    for k in range(j):
        col_sum = sum(obs[i][k] for i in range(e))
        if col_sum != case.subject_counts[k]:
            issues.append(
                {
                    "code": "col_sum_mismatch",
                    "subject": case.subject_names[k],
                    "expected": case.subject_counts[k],
                    "actual": col_sum,
                    "message": (
                        f"科目 {case.subject_names[k]} 实测分配合计 {col_sum} "
                        f"与到场人数 {case.subject_counts[k]} 不一致"
                    ),
                }
            )

    return issues


# --------------------------------------------------------------------------- #
# 全局可行性：网络流（source -> 科目 -> 考官 -> sink）
# --------------------------------------------------------------------------- #

class _Dinic:
    """极简 Dinic 最大流（标准库实现，规模：节点 <= 科目+考官+2）。"""

    def __init__(self, n: int):
        self.n = n
        self.graph: list[list[list[int]]] = [[] for _ in range(n)]

    def add_edge(self, u: int, v: int, cap: int) -> None:
        # 边表示为 [to, rev, cap]
        self.graph[u].append([v, len(self.graph[v]), cap])
        self.graph[v].append([u, len(self.graph[u]) - 1, 0])

    def max_flow(self, s: int, t: int) -> int:
        flow = 0
        INF = 10**30
        while True:
            level = [-1] * self.n
            level[s] = 0
            queue = [s]
            for u in queue:
                for v, rev, cap in self.graph[u]:
                    if cap > 0 and level[v] < 0:
                        level[v] = level[u] + 1
                        queue.append(v)
            if level[t] < 0:
                return flow
            it = [0] * self.n

            def dfs(u: int, pushed: int) -> int:
                if u == t:
                    return pushed
                while it[u] < len(self.graph[u]):
                    edge = self.graph[u][it[u]]
                    v, rev, cap = edge
                    if cap > 0 and level[v] == level[u] + 1:
                        sent = dfs(v, min(pushed, cap))
                        if sent:
                            edge[2] -= sent
                            self.graph[v][rev][2] += sent
                            return sent
                    it[u] += 1
                return 0

            while True:
                pushed = dfs(s, INF)
                if not pushed:
                    break
                flow += pushed


def instance_feasibility(case: Case) -> Feasibility:
    """判断这批约束下是否存在任何合法完整分配。"""
    n_people = case.total_people
    n_cap = case.total_capacity
    if n_people != n_cap:
        return Feasibility(
            balanced=False,
            total_people=n_people,
            total_capacity=n_cap,
            max_flow=0,
            feasible=False,
            reason=(
                f"各科到场总人数 {n_people} 与考官总容量 {n_cap} 不相等；"
                "在“容量即恰好配额”的模型下无法完成全部分配"
            ),
        )

    j, e = case.n_subjects, case.n_examiners
    s = 0
    subj_base = 1
    exam_base = 1 + j
    sink = 1 + j + e
    dinic = _Dinic(sink + 1)

    for k, cnt in enumerate(case.subject_counts):
        dinic.add_edge(s, subj_base + k, cnt)
    for i in range(e):
        enode = exam_base + i
        dinic.add_edge(enode, sink, case.capacities[i])
        for k in case.allowed[i]:
            # 单科不会超过该科总人数，用 n_people 作为上界即可。
            dinic.add_edge(subj_base + k, enode, n_people)

    flow = dinic.max_flow(s, sink)
    feasible = flow == n_people
    reason = "存在满足全部容量与科目约束的分配" if feasible else (
        f"最大流仅 {flow}/{n_people}：资格/容量约束互相冲突，"
        "这批约束下排不出任何完整分配"
    )
    return Feasibility(
        balanced=True,
        total_people=n_people,
        total_capacity=n_cap,
        max_flow=flow,
        feasible=feasible,
        reason=reason,
    )
