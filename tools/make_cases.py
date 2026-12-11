#!/usr/bin/env python3
"""生成两套可复用复核数据 + 两个“排不出来”的边界夹具。

运行（仓库根目录）：
    python3 tools/make_cases.py

数据是确定性的：实测矩阵先按“想要讲述的冷门集中故事”手工构造并通过
边距/资格断言，再序列化为仓库内的 JSON；脚本同时是数据设计的文档。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

DATA = ROOT / "data"


def examinees_for(subject_names: list[str], counts: list[int]) -> list[dict[str, str]]:
    out = []
    for name, cnt in zip(subject_names, counts):
        for k in range(1, cnt + 1):
            out.append({"id": f"{name}{k:02d}", "subject": name})
    return out


def build_small() -> dict:
    subjects = ["语文", "数学", "英语"]
    counts = [6, 3, 3]  # 共 12 名考生，十来人规模，可全量枚举

    # 实测矩阵（行=考官，列=语文/数学/英语），行和=容量、列和=到场数。
    # 故事：英语全场仅 3 人；考官丁只能接数学/英语，实测其 3 个名额
    # 全部是英语（且把全场 3 名英语考生都集中到了丁）——极端冷门组合。
    observed = {
        "考官甲": {"语文": 3, "数学": 0, "英语": 0},          # cap3，仅语文（专职）
        "考官乙": {"语文": 3, "数学": 0, "英语": 0},          # cap3，三科皆可
        "考官丙": {"语文": 0, "数学": 3, "英语": 0},          # cap3，三科皆可
        "考官丁": {"语文": 0, "数学": 0, "英语": 3},          # cap3，数学/英语；英语全集中
    }
    examiners = [
        {"name": "考官甲", "capacity": 3, "allowed_subjects": ["语文"],
         "observed": observed["考官甲"]},
        {"name": "考官乙", "capacity": 3, "allowed_subjects": ["语文", "数学", "英语"],
         "observed": observed["考官乙"]},
        {"name": "考官丙", "capacity": 3, "allowed_subjects": ["语文", "数学", "英语"],
         "observed": observed["考官丙"]},
        {"name": "考官丁", "capacity": 3, "allowed_subjects": ["数学", "英语"],
         "observed": observed["考官丁"]},
    ]
    _assert_balance(subjects, counts, examiners)

    return {
        "schema": "draw-audit/case-v1",
        "case_id": "small-12",
        "title": "小规模全量核对案例：12 名考生 / 3 科 / 4 考官",
        "story": (
            "英语仅 3 人到场；考官丁只能接数学、英语，实测其 3 个名额全部为英语，"
            "即全场英语考生都集中到丁。本案例可逐考生枚举全部合法分配对照，"
            "并验证列顺序/类别名置换后结果完全一致。"
        ),
        "subjects": [{"name": n, "attendance": c} for n, c in zip(subjects, counts)],
        "examinees": examinees_for(subjects, counts),
        "examiners": examiners,
        "query": {"examiner": "考官丁", "subject": "英语", "observed_count": 3},
        "comparison_queries": [
            ["考官丁", "英语", 3],
            ["考官丁", "英语", 2],
            ["考官丁", "英语", 1],
            ["考官乙", "语文", 3],
        ],
    }


def build_large() -> dict:
    subjects = ["语文", "数学", "英语", "综合"]
    counts = [200, 140, 90, 50]  # 共 480 人，数百人规模

    # 每行: (考官, 容量, 允许科目, 实测 [语文,数学,英语,综合])
    rows = [
        ("周敏", 60, ["语文"],            [60, 0, 0, 0]),
        ("吴磊", 50, ["语文"],            [50, 0, 0, 0]),
        ("郑华", 40, ["数学"],            [0, 40, 0, 0]),
        ("王芳", 30, ["数学"],            [0, 30, 0, 0]),
        ("冯强", 25, ["英语"],            [0, 0, 25, 0]),
        ("陈静", 20, ["综合"],            [0, 0, 0, 20]),
        ("褚卫", 50, ["语文", "数学"],    [33, 17, 0, 0]),
        ("卫兰", 45, ["语文", "数学"],    [30, 15, 0, 0]),
        ("蒋涛", 40, ["英语", "综合"],    [0, 0, 34, 6]),
        ("沈雪", 35, ["英语", "综合"],    [0, 0, 13, 22]),  # 可疑：综合冷门高度集中
        ("韩梅", 45, ["语文", "英语"],    [27, 0, 18, 0]),
        ("杨光", 40, ["数学", "综合"],    [0, 38, 0, 2]),
    ]
    examiners = []
    for name, cap, allowed, vec in rows:
        examiners.append(
            {
                "name": name,
                "capacity": cap,
                "allowed_subjects": allowed,
                "observed": {s: v for s, v in zip(subjects, vec)},
            }
        )
    _assert_balance(subjects, counts, examiners)

    return {
        "schema": "draw-audit/case-v1",
        "case_id": "large-480",
        "title": "大规模复核案例：480 名考生 / 4 科 / 12 考官（含跨类容量限制）",
        "story": (
            "综合科仅 50 人，其中陈静作为综合专职考官固定接 20 人；"
            "剩余 30 个综合名额在蒋涛、沈雪（英语+综合跨类）与杨光（数学+综合）"
            "之间分配。实测沈雪的 35 个名额中拿到 22 名综合考生，"
            "冷门组合高度集中，需要精确尾概率（可能极小，禁止浮点报零）。"
        ),
        "subjects": [{"name": n, "attendance": c} for n, c in zip(subjects, counts)],
        "examiners": examiners,
        "query": {"examiner": "沈雪", "subject": "综合", "observed_count": 22},
        "comparison_queries": [
            ["沈雪", "综合", 22],
            ["沈雪", "综合", 20],
            ["沈雪", "综合", 18],
            ["沈雪", "综合", 15],
            ["蒋涛", "综合", 6],
            ["杨光", "综合", 2],
        ],
    }


def build_infeasible_record() -> dict:
    subjects = ["语文", "数学"]
    counts = [4, 3]
    examiners = [
        {"name": "考官甲", "capacity": 4, "allowed_subjects": ["语文"],
         "observed": {"语文": 4, "数学": 0}},
        # 记录声称只允许数学的考官乙接了 1 名语文考生 —— 硬约束冲突。
        {"name": "考官乙", "capacity": 3, "allowed_subjects": ["数学"],
         "observed": {"语文": 1, "数学": 2}},
    ]
    # 注意：本夹具故意不通过 _assert_balance（列和必然不平），只校验结构。
    return {
        "schema": "draw-audit/case-v1",
        "case_id": "infeasible-record",
        "title": "边界夹具：实测记录违反资格/边距约束（排不出来的记录）",
        "story": "考官乙按事先安排只能接数学，记录却有 1 名语文；且科目列和不平。",
        "subjects": [{"name": n, "attendance": c} for n, c in zip(subjects, counts)],
        "examinees": examinees_for(subjects, counts),
        "examiners": examiners,
        "query": {"examiner": "考官乙", "subject": "语文", "observed_count": 1},
    }


def build_infeasible_constraints() -> dict:
    subjects = ["语文", "数学"]
    counts = [4, 2]  # 数学 2 人，但没有任何考官允许数学
    examiners = [
        {"name": "考官甲", "capacity": 4, "allowed_subjects": ["语文"]},
        {"name": "考官乙", "capacity": 2, "allowed_subjects": ["语文"]},
    ]
    return {
        "schema": "draw-audit/case-v1",
        "case_id": "infeasible-constraints",
        "title": "边界夹具：约束本身无解（科目无人能接）",
        "story": "数学到场 2 人，但两位考官都只被允许接语文；最大流无法达到 6。",
        "subjects": [{"name": n, "attendance": c} for n, c in zip(subjects, counts)],
        "examinees": examinees_for(subjects, counts),
        "examiners": examiners,
        "query": {"examiner": "考官甲", "subject": "语文", "observed_count": 4},
    }


def _assert_balance(subjects: list[str], counts: list[int], examiners: list[dict]) -> None:
    """构造期断言：行和=容量、列和=到场数、正计数都在允许集合内。"""
    col = [0] * len(subjects)
    total_cap = 0
    for e in examiners:
        row = [e["observed"][s] for s in subjects]
        assert sum(row) == e["capacity"], (e["name"], sum(row), e["capacity"])
        total_cap += e["capacity"]
        allowed = set(e["allowed_subjects"])
        for s, v in zip(subjects, row):
            assert v >= 0
            if v > 0:
                assert s in allowed, (e["name"], s, v)
            col[subjects.index(s)] += v
    assert col == counts, (col, counts)
    assert total_cap == sum(counts), (total_cap, sum(counts))


def main() -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    fixtures = {
        "small_case.json": build_small(),
        "large_case.json": build_large(),
        "infeasible_record.json": build_infeasible_record(),
        "infeasible_constraints.json": build_infeasible_constraints(),
    }
    for filename, obj in fixtures.items():
        path = DATA / filename
        path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"wrote {path.relative_to(ROOT)}  case_id={obj['case_id']}")


if __name__ == "__main__":
    main()
