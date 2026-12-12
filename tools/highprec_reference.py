#!/usr/bin/env python3
"""独立高精度参考实现（与 powder_audit 包互不导入、各自读文件）。

用途: 对同一份本地班报记录，用独立编写的流式整数充分统计量 +
80 位 Decimal 推导，给出均值 / 波动 / 偏相关的“高精度真值”，
供 ``powder_audit.verify`` 与人工单独核对。

用法:
    python3 tools/highprec_reference.py data/scenarios/case_temp_most_independent \
        --out data/scenarios/case_temp_most_independent/truth/reference.json

只依赖标准库。
"""

from __future__ import annotations

import argparse
import csv
import gzip
import json
import re
import sys
import time
from decimal import Decimal, getcontext
from pathlib import Path

getcontext().prec = 80

CHANNELS = ("humidity", "temperature", "reading_a", "reading_b", "deviation")
RAW = ("humidity", "temperature", "reading_a", "reading_b")
HEADER_ALIASES = {
    "id": "record_id", "record_id": "record_id", "记录号": "record_id", "车号": "record_id",
    "recipe": "recipe_id", "recipe_id": "recipe_id", "配方": "recipe_id", "配方号": "recipe_id",
    "shift": "shift_id", "shift_id": "shift_id", "班次": "shift_id",
    "report": "report_id", "report_id": "report_id", "班报": "report_id",
    "ts": "timestamp", "timestamp": "timestamp", "时间": "timestamp",
    "h": "humidity", "humidity": "humidity", "湿度": "humidity",
    "temp": "temperature", "t": "temperature", "temperature": "temperature", "温度": "temperature",
    "a": "reading_a", "reading_a": "reading_a", "配料秤": "reading_a", "配料秤读数": "reading_a",
    "b": "reading_b", "reading_b": "reading_b", "落料秤": "reading_b", "落料秤读数": "reading_b",
}


def _norm_header(k: str) -> str:
    s = (k or "").strip().lower()
    s = re.sub(r"[（(\[【{<][^）)\]】}>]*[）)\]】}>]", "", s)
    s = re.sub(r"[\s_\-./:：,，。、°℃%＊*]+", "", s)
    return s


HEADER_LOOKUP = {_norm_header(k): v for k, v in HEADER_ALIASES.items()}


class RefMoments:
    """独立实现的整数矩累加器（结构刻意与包内实现分开书写）。"""

    def __init__(self) -> None:
        self.n = 0
        self.s1 = {c: 0 for c in CHANNELS}
        self.sq = {c: 0 for c in CHANNELS}
        self.cross = {(a, b): 0 for a in CHANNELS for b in CHANNELS}

    def add(self, vals: dict[str, int]) -> None:
        self.n += 1
        for c in CHANNELS:
            z = vals[c]
            self.s1[c] += z
            self.sq[c] += z * z
        for i, a in enumerate(CHANNELS):
            for b in CHANNELS[i:]:
                self.cross[(a, b)] += vals[a] * vals[b]
                if a != b:
                    self.cross[(b, a)] += vals[a] * vals[b]

    def c(self, a: str, b: str) -> int:
        return self.n * self.cross[(a, b)] - self.s1[a] * self.s1[b]


def _dec_frac(num: int, den: int) -> Decimal:
    return Decimal(num) / Decimal(den)


def _stats(m: RefMoments, scale: dict[str, dict]) -> dict:
    out = {}
    for ch in RAW:
        mean_t = _dec_frac(m.s1[ch], m.n)
        var_t = _dec_frac(m.c(ch, ch), m.n * m.n)
        std_t = var_t.sqrt()
        meta = scale.get(ch, {})
        tick = Decimal(str(meta.get("tick", "1")))
        origin = Decimal(str(meta.get("origin_ticks", 0)))
        out[ch] = {
            "mean_ticks_hp": format(mean_t, ".70g"),
            "std_ticks_hp": format(std_t, ".70g"),
            "mean_eng_hp": format((mean_t - origin) * tick, ".70g"),
            "std_eng_hp": format(std_t * tick, ".70g"),
        }
    return out


def _pearson_hp(m: RefMoments, x: str, y: str) -> str | None:
    cuv, cuu, cvv = m.c(x, y), m.c(x, x), m.c(y, y)
    if cuu <= 0 or cvv <= 0:
        return None
    if cuv == 0:
        return "0"
    return format(Decimal(cuv) / (Decimal(cuu * cvv)).sqrt(), ".70g")


def _partial_from_crosses(n: int, x: str, y: str, ctrl: str | None,
                          ctt: int, cxy: int, cxt: int, cyt: int,
                          cxx: int, cyy: int) -> dict:
    def raw_of(cuv: int, cuu: int, cvv: int) -> str | None:
        if cuu <= 0 or cvv <= 0:
            return None
        return "0" if cuv == 0 else format(Decimal(cuv) / (Decimal(cuu * cvv)).sqrt(), ".70g")

    r_raw = raw_of(cxy, cxx, cyy)
    if ctrl is None:
        return {"status": "ok", "r_raw_hp": r_raw, "r_partial_hp": r_raw, "numerator": cxy}
    if ctt == 0:
        return {"status": "constant_control_raw", "r_raw_hp": r_raw,
                "r_partial_hp": r_raw, "numerator": cxy}
    num = cxy * ctt - cxt * cyt
    dx = cxx * ctt - cxt * cxt
    dy = cyy * ctt - cyt * cyt
    if dx <= 0 or dy <= 0:
        return {"status": "undefined_residual", "r_raw_hp": r_raw,
                "r_partial_hp": None, "numerator": num}
    rp = "0" if num == 0 else format(Decimal(num) / (Decimal(dx * dy)).sqrt(), ".70g")
    return {"status": "ok", "r_raw_hp": r_raw, "r_partial_hp": rp, "numerator": num}


def _partial_hp(m: RefMoments, x: str, y: str, ctrl: str) -> dict:
    r_raw = _pearson_hp(m, x, y)
    ctt = m.c(ctrl, ctrl)
    if ctt == 0:
        return {"status": "constant_control_raw", "r_raw_hp": r_raw,
                "r_partial_hp": _pearson_hp(m, x, y), "numerator": m.c(x, y)}
    cxy, cxt, cyt = m.c(x, y), m.c(x, ctrl), m.c(y, ctrl)
    cxx, cyy = m.c(x, x), m.c(y, y)
    num = cxy * ctt - cxt * cyt
    dx = cxx * ctt - cxt * cxt
    dy = cyy * ctt - cyt * cyt
    if dx <= 0 or dy <= 0:
        return {"status": "undefined_residual", "r_raw_hp": r_raw,
                "r_partial_hp": None, "numerator": num}
    if num == 0:
        rp = "0"
    else:
        rp = format(Decimal(num) / (Decimal(dx * dy)).sqrt(), ".70g")
    return {"status": "ok", "r_raw_hp": r_raw, "r_partial_hp": rp, "numerator": num}


def _load_json(path: Path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def run(dataset: Path) -> dict:
    manifest = _load_json(dataset / "dataset.json") if (dataset / "dataset.json").exists() else {}
    scales = manifest.get("channels", {})
    recipes: dict[str, dict] = {}
    rp = dataset / manifest.get("recipes_file", "recipes.json")
    if rp.exists():
        data = _load_json(rp)
        items = data.get("recipes", data) if isinstance(data, dict) else data
        for item in items:
            recipes[str(item["recipe_id"])] = item

    reports_dir = dataset / "reports"
    files = sorted(reports_dir.rglob("*.csv")) if reports_dir.is_dir() else [dataset]
    if not reports_dir.is_dir() and dataset.is_file():
        files = [dataset]

    per_recipe: dict[str, RefMoments] = {}
    pooled = RefMoments()
    rows_read = valid = invalid = 0
    reasons: dict[str, int] = {}
    t0 = time.perf_counter()

    for path in files:
        opener = gzip.open if path.name.endswith(".gz") else open
        with opener(path, "rt", encoding="utf-8", newline="") as fh:
            reader = csv.DictReader(fh)
            for row in reader:
                rows_read += 1
                try:
                    canon = {}
                    for k, v in row.items():
                        if k is None:
                            continue
                        ck = HEADER_LOOKUP.get(_norm_header(k))
                        if ck and ck not in canon:
                            canon[ck] = (v or "").strip()
                    rid = canon.get("recipe_id", "")
                    vals = {}
                    for ch in RAW:
                        token = canon.get(ch, "")
                        if any(c in token for c in ".eE"):
                            raise ValueError(f"non-integer {ch}={token!r}")
                        vals[ch] = int(token)
                    if not rid:
                        raise ValueError("missing recipe")
                    if recipes and rid not in recipes:
                        raise ValueError(f"unknown recipe {rid}")
                except Exception as exc:  # 参考实现同样独立计数无效行
                    invalid += 1
                    key = type(exc).__name__
                    reasons[key] = reasons.get(key, 0) + 1
                    continue
                valid += 1
                vals["deviation"] = vals["reading_b"] - vals["reading_a"]
                m = per_recipe.setdefault(rid, RefMoments())
                m.add(vals)
                pooled.add(vals)

    result_recipes: dict[str, dict] = {}
    grand_kg = Decimal(0)
    for rid in sorted(per_recipe):
        m = per_recipe[rid]
        rec_meta = recipes.get(rid, {})
        recipe_scales = json.loads(json.dumps(scales))
        origins = rec_meta.get("origins", {})
        for ch, origin in origins.items():
            recipe_scales.setdefault(ch, {})["origin_ticks"] = origin
        weight_meta = recipe_scales.get("reading_a", {})
        tick = Decimal(str(weight_meta.get("tick", "1")))
        origin = Decimal(str(weight_meta.get("origin_ticks", 0)))
        total_kg = (Decimal(m.s1["reading_a"]) - Decimal(m.n) * origin) * tick
        grand_kg += total_kg
        result_recipes[rid] = {
            "n": m.n,
            "total_weight_kg_hp": format(total_kg, ".70g"),
            "channels": _stats(m, recipe_scales),
            "relationships": {
                "scale_pair_after_temperature": _partial_hp(m, "reading_a", "reading_b", "temperature"),
                "humidity_drop_after_temperature": _partial_hp(m, "humidity", "deviation", "temperature"),
            },
        }

    # 组内合并：对各配方“组内中心化”的 C 量求和（控制配方固定效应）。
    def pooled_crosses(x: str, y: str, ctrl: str):
        n_tot = sum(m.n for m in per_recipe.values())
        return n_tot, (
            sum(m.c(ctrl, ctrl) for m in per_recipe.values()),
            sum(m.c(x, y) for m in per_recipe.values()),
            sum(m.c(x, ctrl) for m in per_recipe.values()),
            sum(m.c(y, ctrl) for m in per_recipe.values()),
            sum(m.c(x, x) for m in per_recipe.values()),
            sum(m.c(y, y) for m in per_recipe.values()),
        )

    wr_relationships = {}
    for key, x, y, ctrl in (
        ("scale_pair_after_temperature", "reading_a", "reading_b", "temperature"),
        ("humidity_drop_after_temperature", "humidity", "deviation", "temperature"),
    ):
        n_tot = sum(m.n for m in per_recipe.values())
        crosses = (
            sum(m.c(ctrl, ctrl) for m in per_recipe.values()),
            sum(m.c(x, y) for m in per_recipe.values()),
            sum(m.c(x, ctrl) for m in per_recipe.values()),
            sum(m.c(y, ctrl) for m in per_recipe.values()),
            sum(m.c(x, x) for m in per_recipe.values()),
            sum(m.c(y, y) for m in per_recipe.values()),
        )
        wr_relationships[key] = _partial_from_crosses(n_tot, x, y, ctrl, *crosses)
    wr_pooled = {"n_recipes": len(per_recipe), "relationships": wr_relationships}
    pooled_rel = {
        "scale_pair_after_temperature": _partial_hp(pooled, "reading_a", "reading_b", "temperature"),
        "humidity_drop_after_temperature": _partial_hp(pooled, "humidity", "deviation", "temperature"),
    }
    return {
        "tool": "tools/highprec_reference.py",
        "precision_digits": 80,
        "dataset": str(dataset),
        "elapsed_seconds": round(time.perf_counter() - t0, 3),
        "counts": {"files": len(files), "rows_read": rows_read, "valid": valid,
                   "invalid": invalid, "invalid_reasons": reasons},
        "grand_total_weight_kg_hp": format(grand_kg, ".70g"),
        "recipes": result_recipes,
        "within_recipe_pooled": wr_pooled,
        "pooled_raw_across_recipes": {
            "note": "跨配方原始矩合并（未做配方中心化），仅作诊断。",
            "n": pooled.n,
            "relationships": pooled_rel,
        },
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="独立高精度参考计算")
    ap.add_argument("dataset", type=Path)
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args(argv)
    result = run(args.dataset)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[reference] {args.dataset}: valid={result['counts']['valid']} "
          f"recipes={len(result['recipes'])} -> {args.out} "
          f"({result['elapsed_seconds']}s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
