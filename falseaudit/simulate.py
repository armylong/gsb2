"""合成抽查世界: 生成带已知真值的输入表。

两种用途:

* :func:`make_curated_tables` —— 手工设计的确定性小样, 概率/时长都取整,
  期望值可以纸笔核对 (重叠覆盖 q=0.75、双人分歧、未覆盖工况等);
* :func:`generate_world` —— 随机但结构真实的车间世界 (多班次/多工位/
  工况块/按相邻记录成串的段簇抽样/工位偏重抽查/跨轮重叠/双人复核分歧),
  供 ``python3 -m falseaudit.mc`` 做一千次覆盖率与偏差验证。

生成的表字典键与 CSV 文件名一致, 可直接喂给 :func:`falseaudit.engine.analyze_tables`。
"""

from __future__ import annotations

import math
import random
from typing import Any, Dict, List, Sequence

TABLE_NAMES = ("shifts", "running", "conditions", "alarms", "rounds",
               "segments", "reviews")

# 与原型验证一致的场景参数 (产品 MC 用同一设计, 口径必须对得上)
N_SHIFTS = 6
N_STATIONS = 4
SHIFT_SECONDS = 28800
CHUNK_MAIN = 6
CHUNK_REREVIEW = 8
PAD_SECONDS = 5
REVIEWER_POOL = ["RV1", "RV2", "RV3", "RV4", "RV5", "RV6"]
COND_SPECS = [
    # name, time weight, alarm rate / hour, latent false probability
    ("正常工况", 0.75, 10.0, 0.06),
    ("异响工况", 0.18, 40.0, 0.30),
    ("换型稀少", 0.07, 6.0, 0.12),
]


def _poisson(rng: random.Random, lam: float) -> int:
    if lam <= 0:
        return 0
    limit = math.exp(-lam)
    k = 0
    p = 1.0
    while p > limit:
        k += 1
        p *= rng.random()
    return k - 1


def _make_reviews(rng: random.Random, segment_id: str, chunk: Sequence[Dict[str, Any]],
                  reviews: List[Dict[str, Any]], double_p: float, flip: float) -> None:
    r1 = rng.choice(REVIEWER_POOL)
    reviewers = [r1]
    if rng.random() < double_p:
        reviewers.append(rng.choice([rv for rv in REVIEWER_POOL if rv != r1]))
    for a in chunk:
        for rv in reviewers:
            v = a["y"] if rng.random() >= flip else 1 - a["y"]
            reviews.append({"segment_id": segment_id, "alarm_id": a["alarm_id"],
                            "reviewer_id": rv, "verdict": int(v)})


def generate_world(seed: int = 71129, n_shifts: int = N_SHIFTS,
                   n_stations: int = N_STATIONS,
                   review_flip: float = 0.0) -> Dict[str, Any]:
    """生成一个完整模拟抽查世界及真值。

    返回 ``tables`` (七张表的行字典) 与 ``truth`` (真实误报时长/条数/比率)。

    ``review_flip`` 是复核判定相对潜伏真值的对称翻转概率; 千次验收默认 0
    (复核即真值, 专门检验抽样加权与区间覆盖率); 分歧/双复核的账目语义由
    手工精算小样与单元测试覆盖。
    """
    rng = random.Random(seed)
    shifts: List[Dict[str, Any]] = []
    running: List[Dict[str, Any]] = []
    conditions: List[Dict[str, Any]] = []
    alarms: List[Dict[str, Any]] = []
    rounds: List[Dict[str, Any]] = []
    segments: List[Dict[str, Any]] = []
    reviews: List[Dict[str, Any]] = []

    for k in range(n_shifts):
        ss, se = k * SHIFT_SECONDS, (k + 1) * SHIFT_SECONDS
        shifts.append({"shift_id": f"SH{k:02d}", "start": ss, "end": se})

    aid = 0
    sid = 0
    rid = 0
    total_prod = 0.0
    true_false_dur = 0.0
    true_false_count = 0
    total_alarm = 0

    for k in range(n_shifts):
        ss, se = k * SHIFT_SECONDS, (k + 1) * SHIFT_SECONDS
        shid = f"SH{k:02d}"
        for w in range(n_stations):
            st = f"S{w:02d}"
            # 运行时段: 少数工位-班次有一次停机缝
            if rng.random() < 0.15:
                g = ss + rng.randint(3000, 20000)
                gap = rng.randint(60, 600)
                run_segs = [(ss, g), (g + gap, se)]
            else:
                run_segs = [(ss, se)]
            for rs, re_ in run_segs:
                running.append({"station_id": st, "start": rs, "end": re_})
                total_prod += re_ - rs

            cell_alarms: List[Dict[str, Any]] = []
            # 工况块在每个运行段内切 (保证报警不会落在停机缝)
            for rs, re_ in run_segs:
                cuts = sorted(rng.random() * (re_ - rs) for _ in range(rng.randint(3, 6)))
                edges = [rs] + [rs + c for c in cuts] + [re_]
                names = [c[0] for c in COND_SPECS]
                weights = [c[1] for c in COND_SPECS]
                rates = {c[0]: c[2] for c in COND_SPECS}
                qfs = {c[0]: c[3] for c in COND_SPECS}
                for bi in range(len(edges) - 1):
                    bs, be = edges[bi], edges[bi + 1]
                    if be <= bs:
                        continue
                    cname = rng.choices(names, weights=weights, k=1)[0]
                    # S02 是「有异响」的工位: 报警更密、误报概率更高,
                    # 而它恰好在抽查设计里被偏重抽取 (p_main=0.35)。
                    noisy_station = (w == 2)
                    rate_mult = 1.6 if noisy_station else 1.0
                    qf = qfs[cname]
                    if noisy_station:
                        qf = min(0.9, qf * 2.0 + 0.06)
                    conditions.append({"station_id": st, "start": bs, "end": be,
                                       "condition": cname})
                    n = _poisson(rng, rates[cname] * rate_mult * (be - bs) / 3600.0)
                    for _ in range(n):
                        a_s = rng.uniform(bs, max(bs + 1e-9, be - 1))
                        d = rng.uniform(3, 45)
                        a_e = min(be, a_s + d)
                        if a_e <= a_s:
                            a_e = min(be, a_s + 1.0)
                            d = a_e - a_s
                        y = 1 if rng.random() < qf else 0
                        aid += 1
                        alarm_id = f"A{aid:07d}"
                        alarms.append({"alarm_id": alarm_id, "station_id": st,
                                       "start": a_s, "end": a_e, "condition": cname})
                        cell_alarms.append({"alarm_id": alarm_id, "s": a_s, "e": a_e,
                                           "d": a_e - a_s, "y": y})
                        total_alarm += 1
                        true_false_dur += y * (a_e - a_s)
                        true_false_count += y

            # 主抽查轮: 异响工位 (S02) 被偏重抽查
            p_main = 0.35 if w == 2 else 0.10
            rid += 1
            rmain = f"R{rid:05d}"
            rounds.append({"round_id": rmain, "shift_id": shid, "station_id": st,
                           "scope_start": ss, "scope_end": se, "probability": p_main})
            aa = sorted(cell_alarms, key=lambda a: a["s"])
            chunks = [aa[i:i + CHUNK_MAIN] for i in range(0, len(aa), CHUNK_MAIN)]
            for ch in chunks:
                if rng.random() < p_main:
                    sid += 1
                    sg = f"G{sid:06d}"
                    segments.append({"segment_id": sg, "round_id": rmain, "station_id": st,
                                     "start": max(ss, ch[0]["s"] - PAD_SECONDS),
                                     "end": min(se, ch[-1]["e"] + PAD_SECONDS)})
                    _make_reviews(rng, sg, ch, reviews, double_p=0.30, flip=review_flip)

            # 部分班次增加复检轮 -> 跨轮重叠覆盖
            if rng.random() < 0.4:
                p2 = 0.12
                rid += 1
                r2 = f"R{rid:05d}"
                rounds.append({"round_id": r2, "shift_id": shid, "station_id": st,
                               "scope_start": ss, "scope_end": se, "probability": p2})
                chunks2 = [aa[i:i + CHUNK_REREVIEW] for i in range(0, len(aa), CHUNK_REREVIEW)]
                for ch in chunks2:
                    if rng.random() < p2:
                        sid += 1
                        sg = f"G{sid:06d}"
                        segments.append({"segment_id": sg, "round_id": r2, "station_id": st,
                                         "start": max(ss, ch[0]["s"] - PAD_SECONDS),
                                         "end": min(se, ch[-1]["e"] + PAD_SECONDS)})
                        _make_reviews(rng, sg, ch, reviews, double_p=0.50,
                                      flip=review_flip)

    tables = {"shifts": shifts, "running": running, "conditions": conditions,
              "alarms": alarms, "rounds": rounds, "segments": segments,
              "reviews": reviews}
    truth = {
        "production_seconds": total_prod,
        "false_duration_seconds": true_false_dur,
        "false_count": true_false_count,
        "alarm_count": total_alarm,
        "R_time": true_false_dur / total_prod if total_prod else 0.0,
        "R_count": true_false_count / total_alarm if total_alarm else 0.0,
    }
    # 复核报告口径 (不做加权): 所有复核判定等权平均, 用来演示偏差
    naive = sum(int(r["verdict"]) for r in reviews) / len(reviews) if reviews else 0.0
    truth["naive_review_judgment_rate"] = naive
    return {"tables": tables, "truth": truth}


# ---------------------------------------------------------------------------
# 手工精算小样 (期望值见 tests/test_curated.py 与 README)
# ---------------------------------------------------------------------------

def make_curated_tables() -> Dict[str, List[Dict[str, Any]]]:
    """构造一个可纸笔核对的小样。

    时间均在 2026-01-01 (UTC): D1=08:00-16:00, N1=16:00-24:00。
    """
    shifts = [
        {"shift_id": "D1", "start": "2026-01-01T08:00:00+00:00",
         "end": "2026-01-01T16:00:00+00:00"},
        {"shift_id": "N1", "start": "2026-01-01T16:00:00+00:00",
         "end": "2026-01-02T00:00:00+00:00"},
    ]
    running = [
        {"station_id": "S1", "start": "2026-01-01T08:00:00+00:00",
         "end": "2026-01-01T16:00:00+00:00"},
        {"station_id": "S1", "start": "2026-01-01T16:00:00+00:00",
         "end": "2026-01-02T00:00:00+00:00"},
        {"station_id": "S2", "start": "2026-01-01T08:00:00+00:00",
         "end": "2026-01-01T16:00:00+00:00"},
        {"station_id": "S2", "start": "2026-01-01T16:00:00+00:00",
         "end": "2026-01-02T00:00:00+00:00"},
        {"station_id": "S3", "start": "2026-01-01T08:00:00+00:00",
         "end": "2026-01-01T16:00:00+00:00"},
        {"station_id": "S3", "start": "2026-01-01T16:00:00+00:00",
         "end": "2026-01-01T18:00:00+00:00"},
        {"station_id": "S3", "start": "2026-01-01T19:00:00+00:00",
         "end": "2026-01-02T00:00:00+00:00"},
    ]
    conditions = [
        {"station_id": "S1", "start": "2026-01-01T08:00:00+00:00",
         "end": "2026-01-02T00:00:00+00:00", "condition": "正常工况"},
        {"station_id": "S2", "start": "2026-01-01T08:00:00+00:00",
         "end": "2026-01-01T12:00:00+00:00", "condition": "正常工况"},
        {"station_id": "S2", "start": "2026-01-01T12:00:00+00:00",
         "end": "2026-01-01T16:00:00+00:00", "condition": "异响工况"},
        {"station_id": "S2", "start": "2026-01-01T16:00:00+00:00",
         "end": "2026-01-01T20:00:00+00:00", "condition": "异响工况"},
        {"station_id": "S2", "start": "2026-01-01T20:00:00+00:00",
         "end": "2026-01-02T00:00:00+00:00", "condition": "正常工况"},
        {"station_id": "S3", "start": "2026-01-01T08:00:00+00:00",
         "end": "2026-01-01T15:00:00+00:00", "condition": "正常工况"},
        {"station_id": "S3", "start": "2026-01-01T15:00:00+00:00",
         "end": "2026-01-01T16:00:00+00:00", "condition": "换型稀少"},
        {"station_id": "S3", "start": "2026-01-01T16:00:00+00:00",
         "end": "2026-01-01T18:00:00+00:00", "condition": "正常工况"},
        {"station_id": "S3", "start": "2026-01-01T19:00:00+00:00",
         "end": "2026-01-02T00:00:00+00:00", "condition": "正常工况"},
    ]

    def at(day: str, hm: str) -> str:
        # hm 形如 09:00:00
        return f"2026-01-{day}T{hm}+00:00"

    alarms = [
        {"alarm_id": "A001", "station_id": "S1", "start": at("01", "09:00:00"),
         "end": at("01", "09:01:00"), "condition": "正常工况"},
        {"alarm_id": "A002", "station_id": "S1", "start": at("01", "10:00:00"),
         "end": at("01", "10:00:30"), "condition": "正常工况"},
        {"alarm_id": "A003", "station_id": "S2", "start": at("01", "13:00:00"),
         "end": at("01", "13:02:00"), "condition": "异响工况"},
        {"alarm_id": "A004", "station_id": "S2", "start": at("01", "14:00:00"),
         "end": at("01", "14:01:00"), "condition": "异响工况"},
        {"alarm_id": "A005", "station_id": "S2", "start": at("01", "15:00:00"),
         "end": at("01", "15:00:30"), "condition": "异响工况"},
        {"alarm_id": "A006", "station_id": "S2", "start": at("01", "09:30:00"),
         "end": at("01", "09:31:00"), "condition": "正常工况"},
        {"alarm_id": "A007", "station_id": "S3", "start": at("01", "15:20:00"),
         "end": at("01", "15:20:40"), "condition": "换型稀少"},
        {"alarm_id": "A008", "station_id": "S3", "start": at("01", "10:00:00"),
         "end": at("01", "10:00:20"), "condition": "正常工况"},
        {"alarm_id": "A009", "station_id": "S1", "start": at("01", "20:00:00"),
         "end": at("01", "20:01:00"), "condition": "正常工况"},
        {"alarm_id": "A010", "station_id": "S2", "start": at("01", "17:00:00"),
         "end": at("01", "17:01:30"), "condition": "异响工况"},
        {"alarm_id": "A011", "station_id": "S3", "start": at("01", "20:00:00"),
         "end": at("01", "20:00:50"), "condition": "正常工况"},
    ]
    rounds = [
        {"round_id": "R1", "shift_id": "D1", "station_id": "S1",
         "scope_start": at("01", "08:00:00"), "scope_end": at("01", "16:00:00"),
         "probability": 0.5},
        {"round_id": "R4", "shift_id": "D1", "station_id": "S1",
         "scope_start": at("01", "08:00:00"), "scope_end": at("01", "16:00:00"),
         "probability": 0.5},
        {"round_id": "R2", "shift_id": "D1", "station_id": "S2",
         "scope_start": at("01", "08:00:00"), "scope_end": at("01", "16:00:00"),
         "probability": 1.0},
        {"round_id": "R3", "shift_id": "D1", "station_id": "S3",
         "scope_start": at("01", "08:00:00"), "scope_end": at("01", "16:00:00"),
         "probability": 0.2},
        {"round_id": "R5", "shift_id": "N1", "station_id": "S1",
         "scope_start": at("01", "16:00:00"), "scope_end": at("02", "00:00:00"),
         "probability": 0.5},
        {"round_id": "R6", "shift_id": "N1", "station_id": "S2",
         "scope_start": at("01", "16:00:00"), "scope_end": at("02", "00:00:00"),
         "probability": 1.0},
    ]
    segments = [
        {"segment_id": "G101", "round_id": "R1", "station_id": "S1",
         "start": at("01", "08:59:00"), "end": at("01", "10:01:00")},
        {"segment_id": "G402", "round_id": "R4", "station_id": "S1",
         "start": at("01", "08:59:30"), "end": at("01", "09:01:30")},
        {"segment_id": "G401", "round_id": "R4", "station_id": "S1",
         "start": at("01", "09:59:00"), "end": at("01", "10:01:00")},
        {"segment_id": "G201", "round_id": "R2", "station_id": "S2",
         "start": at("01", "12:59:00"), "end": at("01", "15:01:00")},
        {"segment_id": "G202", "round_id": "R2", "station_id": "S2",
         "start": at("01", "09:29:00"), "end": at("01", "09:32:00")},
        {"segment_id": "G301", "round_id": "R3", "station_id": "S3",
         "start": at("01", "09:59:00"), "end": at("01", "10:01:00")},
        {"segment_id": "G501", "round_id": "R5", "station_id": "S1",
         "start": at("01", "19:59:00"), "end": at("01", "20:02:00")},
        {"segment_id": "G601", "round_id": "R6", "station_id": "S2",
         "start": at("01", "16:59:00"), "end": at("01", "17:03:00")},
    ]
    reviews = [
        # A001: 两个轮次/两名复核员都判误报 (跨轮重叠, q=0.75, 只计一次)
        {"segment_id": "G101", "alarm_id": "A001", "reviewer_id": "RV1", "verdict": 1},
        {"segment_id": "G402", "alarm_id": "A001", "reviewer_id": "RV2", "verdict": 1},
        # A002: 跨轮两人分歧 -> 争议 30 秒, 软标签 0.5, q=0.75
        {"segment_id": "G101", "alarm_id": "A002", "reviewer_id": "RV1", "verdict": 0},
        {"segment_id": "G401", "alarm_id": "A002", "reviewer_id": "RV2", "verdict": 1},
        # A003: 同一段双人一致误报
        {"segment_id": "G201", "alarm_id": "A003", "reviewer_id": "RV3", "verdict": 1},
        {"segment_id": "G201", "alarm_id": "A003", "reviewer_id": "RV4", "verdict": 1},
        # A004: 同一段双人分歧 -> 争议 60 秒
        {"segment_id": "G201", "alarm_id": "A004", "reviewer_id": "RV3", "verdict": 1},
        {"segment_id": "G201", "alarm_id": "A004", "reviewer_id": "RV4", "verdict": 0},
        # A005: 双人一致真报
        {"segment_id": "G201", "alarm_id": "A005", "reviewer_id": "RV3", "verdict": 0},
        {"segment_id": "G201", "alarm_id": "A005", "reviewer_id": "RV4", "verdict": 0},
        # A006: 单人误报
        {"segment_id": "G202", "alarm_id": "A006", "reviewer_id": "RV3", "verdict": 1},
        # A008: 稀少工况之外的普通报警, 单人真报
        {"segment_id": "G301", "alarm_id": "A008", "reviewer_id": "RV5", "verdict": 0},
        # A009: 夜班 S1 误报, p=0.5
        {"segment_id": "G501", "alarm_id": "A009", "reviewer_id": "RV1", "verdict": 1},
        # A010: 夜班异响工位, 双人一致误报, p=1
        {"segment_id": "G601", "alarm_id": "A010", "reviewer_id": "RV3", "verdict": 1},
        {"segment_id": "G601", "alarm_id": "A010", "reviewer_id": "RV4", "verdict": 1},
    ]
    return {"shifts": shifts, "running": running, "conditions": conditions,
            "alarms": alarms, "rounds": rounds, "segments": segments,
            "reviews": reviews}
