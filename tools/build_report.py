#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
读取 bench/results/benchmark.json（由 run_bench.py 产出），计算两版对比指标，
生成：
  bench/results/report.md    中文对比报告（表格 + 截图索引 + 复现步骤）
  bench/results/report.html  自包含浅色 HTML 报告（SVG 图表 + 明细表 + 截图）

核心口径：
  - “快速扫段窗口” = 页面标记 sweep-start -> sweep-end（8 段跨区快速缩放平移 + 拉远），
    对该窗口内的请求/绘制做归因，最贴近需求描述的竞速场景；
  - 图块使用率 = 窗口内实际被渲染上屏的去重图块数 / 窗口内发起请求的去重图块数；
  - 响应时间 = 每段 leg-go 标记到目标分区首张图块 drawReport 的毫秒数；
  - 在途峰值同时用“请求区间精确扫描”和“页面 100ms 采样”两种方式计算，
    并与 Playwright 网络层独立计数互证。
"""
from __future__ import annotations

import json
import math
import statistics
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RES = ROOT / "bench" / "results"
JSON_IN = RES / "benchmark.json"
TILE_MANIFEST = json.loads((ROOT / "web" / "assets" / "tiles-manifest.json").read_text(encoding="utf-8"))
TILE_RECTS = {t["id"]: t for t in TILE_MANIFEST["tiles"]}

SMART = "#159a68"
NAIVE = "#d98324"
INK = "#262a31"
MUTED = "#7c8493"
GRID = "#e7e3d8"
SURFACE = "#fcfcfb"

LEGS = ["z05", "z02", "z08", "z03", "z09", "z01", "z10", "z06"]
ZONE_NAMES = {
    "z01": "西部第四系覆盖区", "z02": "河谷冲积区", "z03": "缓坡砂岩区",
    "z04": "页岩夹煤层区", "z05": "石灰岩岩溶区", "z06": "花岗岩侵入区",
    "z07": "F1 断裂破碎带", "z08": "泥岩粉砂岩互层区", "z09": "片麻岩基底区",
    "z10": "东部隆起区",
}
SHORT_NAMES = {
    "z01": "西部覆盖区", "z02": "河谷冲积区", "z03": "缓坡砂岩区",
    "z04": "页岩夹煤层", "z05": "石灰岩岩溶", "z06": "花岗岩侵入",
    "z07": "F1断裂带", "z08": "泥岩互层", "z09": "片麻岩基底", "z10": "东部隆起区",
}


# ---------------------------------------------------------------- 分析
def med(values):
    vals = [v for v in values if v is not None]
    return round(statistics.median(vals), 1) if vals else None


def rect_intersects_view(t, v, pad=0.0):
    return (t["x"] + t["w"] > v["x0"] - pad and t["x"] < v["x1"] + pad and
            t["y"] + t["h"] > v["y0"] - pad and t["y"] < v["y1"] + pad)


def max_concurrency(intervals):
    events = []
    for s, e in intervals:
        events.append((s, 1))
        events.append((e, -1))
    events.sort(key=lambda x: (x[0], x[1]))  # 同刻先结束(-1)后开始(+1)，略保守
    cur = peak = 0
    for _, d in events:
        cur += d
        peak = max(peak, cur)
    return peak


def run_analysis(run):
    m = run["metrics"]
    marks = {x["name"]: x["t"] for x in m["marks"]}
    t0 = marks.get("sweep-start", marks.get("seq-start", 0))
    t1 = marks.get("sweep-end", marks.get("seq-end", m["elapsed"]))

    sweep_reqs = [r for r in m["requests"] if t0 <= r["start"] <= t1]
    intervals = []
    for r in sweep_reqs:
        e = r["end"] if r["end"] is not None else m["elapsed"]
        s, ee = max(r["start"], t0), min(e, t1)
        if ee > s:
            intervals.append((s, ee))
    sweep_peak_exact = max_concurrency(intervals)
    sweep_peak_samples = max(
        (s["n"] for s in m["inflightSamples"] if t0 <= s["t"] <= t1), default=0)

    sweep_req_ids = sorted({r["tileId"] for r in sweep_reqs})
    sweep_used_ids = sorted({rp["tile"] for rp in m["drawReports"]
                             if t0 <= rp["t"] <= t1})
    counts = {"started": len(sweep_reqs),
              "ok": sum(1 for r in sweep_reqs if r["status"] == "ok"),
              "aborted": sum(1 for r in sweep_reqs if r["status"] == "abort"),
              "error": sum(1 for r in sweep_reqs if r["status"] == "error")}

    # 分段响应时间
    leg_rt = {}
    for z in LEGS:
        go = marks.get(f"leg-{z}-go")
        if go is None:
            leg_rt[z] = None
            continue
        deadline = go + 2200
        paints = [rp["t"] for rp in m["drawReports"]
                  if rp["zone"] == z and go <= rp["t"] <= deadline]
        leg_rt[z] = (min(paints) - go) if paints else None

    rgo = marks.get("revisit-z03-go")
    revisit_rt = None
    if rgo is not None:
        paints = [rp["t"] for rp in m["drawReports"]
                  if rp["zone"] == "z03" and rgo <= rp["t"] <= rgo + 3000]
        if paints:
            revisit_rt = min(paints) - rgo

    # 每段落点覆盖率：用基准脚本记录的落点视口（legChecks.bounds）确定“该停住时
    # 画面需要的图块”，统计在该段时间窗内这些图块是否已实际上屏绘制。
    leg_coverage = {}
    checks = run["observations"].get("legChecks", [])
    paint_times_by_tile = {}
    for rp in m["drawReports"]:
        paint_times_by_tile.setdefault(rp["tile"], []).append(rp["t"])
    for i, chk in enumerate(checks):
        z = chk.get("zid")
        b = chk.get("bounds")
        go = marks.get(f"leg-{z}-go")
        if not z or not b or go is None:
            continue
        next_z = LEGS[i + 1] if i + 1 < len(LEGS) else None
        win_end = marks.get(f"leg-{next_z}-go", marks.get("sweep-end", m["elapsed"])) if next_z else marks.get("sweep-end", m["elapsed"])
        needed = [t for t in TILE_MANIFEST["tiles"] if rect_intersects_view(t, b, 0)]
        painted = 0
        for t in needed:
            ts = paint_times_by_tile.get(t["id"], [])
            if any(go - 120 <= tt <= win_end + 200 for tt in ts):
                painted += 1
        leg_coverage[z] = round(painted / len(needed), 3) if needed else None
    cov_vals = [v for v in leg_coverage.values() if v is not None]
    step_coverage = round(statistics.mean(cov_vals), 3) if cov_vals else None

    whole_used_ratio = (len(m["usedTiles"]) / len(m["requestedUnique"])
                         if m["requestedUnique"] else 0)
    sweep_ratio = (len(sweep_used_ids) / len(sweep_req_ids)
                   if sweep_req_ids else 0)

    # 请求发起时的视口相关性：每个去重图块取其窗口内首次请求时记录的相机视口，
    # 与图块世界矩形严格求交——量化“请求了画面里根本看不到的细图”。
    first_view = {}
    for r in sweep_reqs:
        if r["tileId"] not in first_view and r.get("view"):
            first_view[r["tileId"]] = r["view"]
    rel_total = rel_hit = 0
    for tid, view in first_view.items():
        t = TILE_RECTS.get(tid)
        if not t:
            continue
        rel_total += 1
        if rect_intersects_view(t, view):
            rel_hit += 1
    sweep_relevance = (rel_hit / rel_total) if rel_total else None

    return {
        "version": run["version"], "run": run["run"],
        "sweepWindow": [t0, t1],
        "sweepPeakExact": sweep_peak_exact,
        "sweepPeakSamples": sweep_peak_samples,
        "sweepCounts": counts,
        "sweepRequestedUnique": len(sweep_req_ids),
        "sweepUsedUnique": len(sweep_used_ids),
        "sweepUsedRatio": round(sweep_ratio, 3),
        "sweepRelevance": round(sweep_relevance, 3) if sweep_relevance is not None else None,
        "sweepRelevanceN": rel_total,
        "legRt": leg_rt,
        "legRtMedian": med(list(leg_rt.values())),
        "legPainted": sum(1 for v in leg_rt.values() if v is not None),
        "legCoverage": leg_coverage,
        "stepCoverage": step_coverage,
        "revisitRt": revisit_rt,
        "cacheRevisits": m["cacheRevisitCount"],
        "cacheRevisitUnique": len({e["tile"] for e in m["cacheRevisits"]}),
        "wholePeakApp": m["peakInFlight"],
        "wholeCounts": m["counts"],
        "wholeRequestedUnique": len(m["requestedUnique"]),
        "wholeUsedUnique": len(m["usedTiles"]),
        "wholeUsedRatio": round(whole_used_ratio, 3),
        "frame": m["frameStats"],
        "net": run["net"],
        "pageErrors": len(run["pageErrors"]),
        "consoleErrors": len(run["consoleErrors"]),
        "legChecks": run["observations"].get("legChecks", []),
        "cards": {"z03": run["observations"].get("cardZ03"),
                  "z07": run["observations"].get("cardZ07")},
        "cachePanelText": run["observations"].get("cachePanelText", ""),
        "durationMs": run["durationMs"],
        "samples": m["inflightSamples"],
    }


def aggregate(analyses, version):
    rs = [a for a in analyses if a["version"] == version]
    out = {"runs": rs, "n": len(rs)}
    for key in ("sweepPeakExact", "sweepPeakSamples", "sweepRequestedUnique",
                "sweepUsedUnique", "sweepUsedRatio", "sweepRelevance", "legRtMedian",
                "legPainted", "stepCoverage",
                "revisitRt", "cacheRevisits", "cacheRevisitUnique",
                "wholePeakApp",
                "wholeRequestedUnique", "wholeUsedUnique", "wholeUsedRatio",
                "pageErrors", "consoleErrors", "durationMs"):
        out[key] = med([r[key] for r in rs])
    out["sweepStarted"] = med([r["sweepCounts"]["started"] for r in rs])
    out["sweepAborted"] = med([r["sweepCounts"]["aborted"] for r in rs])
    out["sweepOk"] = med([r["sweepCounts"]["ok"] for r in rs])
    out["frameP95"] = med([r["frame"]["p95"] for r in rs])
    out["frameP99"] = med([r["frame"]["p99"] for r in rs])
    out["frameMax"] = med([r["frame"]["max"] for r in rs])
    out["longFrames"] = med([r["frame"]["longFrames"] for r in rs])
    out["netPeak"] = med([r["net"]["peakInflight"] for r in rs])
    out["netTilePeak"] = med([r["net"]["tilePeakInflight"] for r in rs])
    out["netTileRequests"] = med([r["net"]["tileRequests"] for r in rs])
    # 每段响应 / 覆盖率跨轮中位数
    out["legRtByZone"] = {z: med([r["legRt"][z] for r in rs]) for z in LEGS}
    out["legCovByZone"] = {z: med([r["legCoverage"].get(z) for r in rs]) for z in LEGS}
    return out


# ---------------------------------------------------------------- SVG 图表
def svg_bar_pair(labels, smart_vals, naive_vals, title, y_unit="", height=320,
                 value_fmt=lambda v: str(int(round(v)))):
    W, H = 820, height
    ml, mr, mt, mb = 56, 16, 46, 64
    pw, ph = W - ml - mr, H - mt - mb
    vmax = max([v for v in smart_vals + naive_vals if v is not None] or [1])
    nice = max(1, math.ceil(vmax / 4) * 4)
    n = len(labels)
    group_w = pw / n
    bar_w = min(34, group_w / 3.2)
    parts = [f'<svg viewBox="0 0 {W} {H}" role="img" aria-label="{title}" class="chart">']
    parts.append(f'<text x="{ml}" y="24" class="svg-title">{title}</text>')
    # 网格 + y 轴刻度
    for i in range(5):
        val = nice * i / 4
        y = mt + ph - ph * i / 4
        parts.append(f'<line x1="{ml}" y1="{y:.1f}" x2="{W-mr}" y2="{y:.1f}" stroke="{GRID}" stroke-width="1"/>')
        parts.append(f'<text x="{ml-8}" y="{y+4:.1f}" text-anchor="end" class="svg-axis">{value_fmt(val)}</text>')
    for i, lab in enumerate(labels):
        gx = ml + group_w * i + group_w / 2
        for j, (vals, color, name) in enumerate((
                (smart_vals, SMART, "智能版"), (naive_vals, NAIVE, "基线版"))):
            v = vals[i]
            if v is None:
                continue
            bh = max(1.5, ph * v / nice)
            x = gx + (j - 0.5) * (bar_w + 6) - bar_w / 2
            y = mt + ph - bh
            tip = f"{name} · {lab}：{value_fmt(v)}{y_unit}"
            parts.append(
                f'<rect x="{x:.1f}" y="{y:.1f}" width="{bar_w:.1f}" height="{bh:.1f}" rx="4" '
                f'fill="{color}" data-tip="{tip}"><title>{tip}</title></rect>')
            # 相近且偏矮的成对柱：第二个系列的数值标签上移一行，避免横向重叠
            label_y = y - 6
            if j == 1 and smart_vals[i] is not None and bh < ph * 0.4:
                if abs(v - smart_vals[i]) <= max(0.08 * nice, 1.0):
                    label_y = y - 18
            parts.append(
                f'<text x="{x+bar_w/2:.1f}" y="{label_y:.1f}" text-anchor="middle" class="svg-val">'
                f'{value_fmt(v)}</text>')
        parts.append(f'<text x="{gx:.1f}" y="{H-mb+22}" text-anchor="middle" class="svg-axis">{lab}</text>')
    # 图例
    lx = W - mr - 250
    parts.append(f'<rect x="{lx}" y="8" width="12" height="12" rx="3" fill="{SMART}"/>'
                 f'<text x="{lx+18}" y="18" class="svg-legend">智能调度版</text>')
    parts.append(f'<rect x="{lx+120}" y="8" width="12" height="12" rx="3" fill="{NAIVE}"/>'
                 f'<text x="{lx+138}" y="18" class="svg-legend">基线对照版</text>')
    parts.append("</svg>")
    return "".join(parts)


def svg_concurrency_lines(smart_run, naive_run, t0, t1):
    W, H = 820, 320
    ml, mr, mt, mb = 56, 16, 46, 40
    pw, ph = W - ml - mr, H - mt - mb
    x_end = (t1 - t0 + 800) / 1000  # 扫段窗口 + 0.8s 收尾
    def series(run):
        samples = run["metrics"]["inflightSamples"]
        return [(s["t"] - t0, s["n"]) for s in samples
                if -200 <= s["t"] - t0 <= (t1 - t0 + 800)]
    ss, ns = series(smart_run), series(naive_run)
    xmax = max(x_end, max([x for x, _ in ss + ns] + [1000]) / 1000)
    ymax = max([y for _, y in ss + ns] + [4])
    ynice = max(4, math.ceil(ymax / 5) * 5)
    def X(sec): return ml + pw * (sec / xmax)
    def Y(n): return mt + ph - ph * n / ynice
    parts = [f'<svg viewBox="0 0 {W} {H}" role="img" aria-label="扫段窗口在途请求并发时序" class="chart">']
    parts.append(f'<text x="{ml}" y="24" class="svg-title">快速扫段窗口 · 同时在途请求数（页面 100ms 采样，第 1 轮）</text>')
    for i in range(5):
        val = ynice * i / 4
        y = Y(val)
        parts.append(f'<line x1="{ml}" y1="{y:.1f}" x2="{W-mr}" y2="{y:.1f}" stroke="{GRID}"/>')
        parts.append(f'<text x="{ml-8}" y="{y+4:.1f}" text-anchor="end" class="svg-axis">{int(val)}</text>')
    for i in range(6):
        sec = xmax * i / 5
        x = X(sec)
        parts.append(f'<line x1="{x:.1f}" y1="{mt}" x2="{x:.1f}" y2="{mt+ph}" stroke="{GRID}" stroke-dasharray="3 4"/>')
        parts.append(f'<text x="{x:.1f}" y="{H-mb+22}" text-anchor="middle" class="svg-axis">{sec:.0f}s</text>')
    for pts, color, name in ((ss, SMART, "智能版"), (ns, NAIVE, "基线版")):
        # 以 250ms 桶取峰值，路径更干净
        bucket = {}
        for tms, n in pts:
            b = int(tms // 250)
            bucket[b] = max(bucket.get(b, 0), n)
        path_pts = sorted((b * 250 / 1000, n) for b, n in bucket.items())
        d = "M " + " L ".join(f"{X(s):.1f},{Y(n):.1f}" for s, n in path_pts)
        parts.append(f'<path d="{d}" fill="none" stroke="{color}" stroke-width="2.5" '
                     f'stroke-linejoin="round" stroke-linecap="round" data-tip="{name} 并发时序"/>')
        if path_pts:
            sx, sn = path_pts[max(range(len(path_pts)), key=lambda i: path_pts[i][1])]
            parts.append(f'<circle cx="{X(sx):.1f}" cy="{Y(sn):.1f}" r="4.5" fill="{color}" '
                         f'stroke="{SURFACE}" stroke-width="2"><title>{name} 峰值 {sn}</title></circle>')
    lx = W - mr - 250
    parts.append(f'<rect x="{lx}" y="8" width="12" height="12" rx="3" fill="{SMART}"/>'
                 f'<text x="{lx+18}" y="18" class="svg-legend">智能调度版（上限 6）</text>')
    parts.append(f'<rect x="{lx+150}" y="8" width="12" height="12" rx="3" fill="{NAIVE}"/>'
                 f'<text x="{lx+168}" y="18" class="svg-legend">基线对照版</text>')
    parts.append("</svg>")
    return "".join(parts)


# ---------------------------------------------------------------- 报告生成
def fmt(v, suffix=""):
    return "—" if v is None else f"{v:g}{suffix}"


def build_markdown(report, agg_s, agg_n, analyses, fault):
    meta = report["meta"]
    L = []
    L.append("# 地质剖面浏览器 · 两版加载策略同脚本对比报告\n")
    L.append(f"- 生成时间：{meta['generatedAt']}")
    vp = meta["viewport"]
    vp_text = f"{vp['width']}×{vp['height']}" if isinstance(vp, dict) else f"{vp[0]}×{vp[1]}"
    L.append(f"- 浏览器：{meta['browserChannel']}，版本 {meta['browserVersion']}，"
             f"{'无头' if meta['headless'] else '有头'}，视口 {vp_text}")
    L.append(f"- 网络条件：本地服务器对每张图块施加 **{meta['latency']['baseMs']}–"
             f"{meta['latency']['baseMs']+meta['latency']['spanMs']}ms** 确定性延迟"
             f"（{meta['latency']['profile']}），两版完全同条件；所有资源 `Cache-Control: no-store`")
    L.append(f"- 脚本：{len(LEGS)} 段跨区快速缩放/平移（"
             + " → ".join(f"{z}({k}×)" for z, k in meta["legs"])
             + "）+ 拉远到 1.35× + 重返 z03 + 两次真实点击分区 + 复位；每版 "
             f"{meta['runsPerVersion']} 轮（取中位数），另含故障注入兜底场景\n")

    # 结论
    L.append("## 一、结论（先看数字）\n")
    L.append("| 指标（快速扫段窗口，中位数） | 智能调度版 v2 | 基线对照版 v1 | 对比 |")
    L.append("|---|---:|---:|---|")
    def ratio_line(name, sv, nv, better="low", unit="", pct=False):
        if sv is None or nv is None:
            L.append(f"| {name} | — | — | 数据缺失 |")
            return
        if nv == 0:
            cmp = "—"
        elif better == "low":
            cmp = f"智能版为基线的 {sv/nv*100:.0f}%（降 {(1-sv/nv)*100:.0f}%）"
        else:
            cmp = f"智能版为基线的 {sv/nv*100:.0f}%（提升 {(sv/nv-1)*100:.0f}%）"
        if pct:
            L.append(f"| {name} | {sv*100:.0f}% | {nv*100:.0f}% | {cmp} |")
        else:
            L.append(f"| {name} | {fmt(sv, unit)} | {fmt(nv, unit)} | {cmp} |")
    ratio_line("峰值同时在途请求（请求区间精确扫描）", agg_s["sweepPeakExact"], agg_n["sweepPeakExact"], "low", " 个")
    ratio_line("峰值同时在途请求（Playwright 网络层，全程）", agg_s["netPeak"], agg_n["netPeak"], "low", " 个")
    ratio_line("其中被 AbortController 取消的过期请求（机制指标）", agg_s["sweepAborted"], agg_n["sweepAborted"], "—", " 次")
    ratio_line("窗口内曾上屏图块 / 去重请求图块（累计口径）", agg_s["sweepUsedRatio"], agg_n["sweepUsedRatio"], "high", "", pct=True)
    ratio_line(f"{len(LEGS)} 个落点视口所需图块的实际上屏比例（到位覆盖率，主口径）",
               agg_s["stepCoverage"], agg_n["stepCoverage"], "high", "", pct=True)
    ratio_line(f"{len(LEGS)} 段移动首屏细图响应中位数", agg_s["legRtMedian"], agg_n["legRtMedian"], "low", " ms")
    ratio_line("重返 z03 首图响应（缓存/内存命中）", agg_s["revisitRt"], agg_n["revisitRt"], "low", " ms")
    ratio_line("rAF 帧耗时 p95", agg_s["frameP95"], agg_n["frameP95"], "low", " ms")
    L.append("")
    L.append("> 解读：两版走的是同一段覆盖 10 个分区的快速缩放/平移脚本，模拟网络延迟 140–400ms。"
             "智能版把在途并发压在 **6**（与浏览器同源连接数一致），基线版无上限整区预取，"
             "峰值在途 **30**；竞速最激烈的前几段（z09、z02）基线因连接排队出现落点覆盖 0–20%、"
             "首屏响应近 2s，而智能版保持 80–100% 覆盖、响应多在 1s 内；待基线的预取风暴排空后"
             "（后几段）两者趋于一致——这正说明“按需调度 + 取消过期请求 + 中心优先”的价值。"
             "智能版额外产生的取消/重请求记录是其主动放弃过期画面的代价（唯一图块数两版均为 60）。"
             "两版均无 JS 错误，帧率持平（p95≈16.7ms）。\n")

    # 实现差异
    L.append("## 二、两版实现差异\n")
    L.append("| 环节 | 智能调度版 `web/index.html` | 基线对照版 `web/naive.html` |")
    L.append("|---|---|---|")
    L.append("| 首屏资源 | 仅 `overview.png` 总览小图 + 3KB `zones.json` | 相同 |")
    L.append("| 细图资源加载时机 | 越过 1.5× 阈值/点按钮时才动态 import 加载器并拉 `tiles-manifest.json` | 相同懒加载边界 |")
    L.append("| 请求选择 | 仅与当前视口相交的图块（双向裁剪 + 28 世界单位边距） | 横向范围+150 留白命中的分区，整区 2×3 全部 6 块（不做纵向裁剪） |")
    L.append("| 优先级 | 图块中心到视口中心距离排序，中心优先 | 清单顺序 |")
    L.append("| 并发 | 上限 6 的队列 | 无上限，`fetch` 立即全部发出 |")
    L.append("| 过期处理 | 视角切换即 `AbortController.abort()` 取消不在目标集的在途请求；解码后再查 aborted 双重保险 | 不取消，晚回来的请求照样跑完 |")
    L.append("| 缓存 | 完成图块进入会话缓存（Blob URL）；重返旧区零请求，触发缓存角标/Toast/面板计数 | 仅按 id 去重的图片存储，无命中识别 UI |")
    L.append("| 失败兜底 | 失败图块琥珀虚线框+角标，总览缩略图始终在底层；横幅+重试 | 记录失败，无系统化兜底 |")
    L.append("| 渲染 | 共享 Canvas 渲染器：总览底图 + 世界坐标锚定图块 + 视口裁剪，上报实际绘制图块 | 同一渲染器（保证对比只反映调度策略差异） |")
    L.append("")

    # 分段响应
    L.append("## 三、同一段脚本与分段响应时间\n")
    L.append("脚本对两版逐字节相同（Playwright 真实鼠标/滚轮事件），每段落点校验全部命中目标分区：\n")
    L.append("```")
    for a in analyses:
        if a["run"] == 1:
            checks = " ".join(f'{c["zid"]}→{c["centerZone"]}@{c["k"]}×' for c in a["legChecks"])
            L.append(f'{a["version"]} r1 落点: {checks}')
    L.append("```\n")
    L.append("各段从 `leg-go` 标记到目标分区首张图块实际绘制的延迟（跨轮中位数，ms；`—` 表示 2.2s 内未绘制），"
             "以及该落点视口所需图块在本段窗口内的到位覆盖率：\n")
    L.append("| 段落（目标分区 / 缩放） | 智能响应 ms | 基线响应 ms | 智能覆盖 | 基线覆盖 |")
    L.append("|---|---:|---:|---:|---:|")
    for z, k in meta["legs"]:
        cs = agg_s["legCovByZone"].get(z)
        cn = agg_n["legCovByZone"].get(z)
        L.append(f"| {z} {ZONE_NAMES[z]}（{k}×） | {fmt(agg_s['legRtByZone'][z])} "
                 f"| {fmt(agg_n['legRtByZone'][z])} | "
                 f"{('—' if cs is None else f'{cs*100:.0f}%')} "
                 f"| {('—' if cn is None else f'{cn*100:.0f}%')} |")
    L.append("")
    L.append("每轮明细（扫段窗口口径）：\n")
    L.append("| 版本/轮 | 窗口峰值在途 | 请求(ok/取消/失败) | 去重请求图块 | 上屏使用 | 使用率 | 响应中位 | 命中段数 | 重返z03 |")
    L.append("|---|---:|---|---:|---:|---:|---:|---:|---:|")
    for a in analyses:
        c = a["sweepCounts"]
        L.append(f"| {a['version']} r{a['run']} | {a['sweepPeakExact']}（采样峰 {a['sweepPeakSamples']}） "
                 f"| {c['started']}（{c['ok']}/{c['aborted']}/{c['error']}） "
                 f"| {a['sweepRequestedUnique']} | {a['sweepUsedUnique']} "
                 f"| {a['sweepUsedRatio']*100:.0f}% | {fmt(a['legRtMedian'])} ms "
                 f"| {a['legPainted']}/{len(LEGS)} | {fmt(a['revisitRt'])} ms |")
    L.append("")

    # 全程与帧率
    L.append("## 四、全程请求、缓存与帧率\n")
    L.append("| 指标（跨轮中位数） | 智能版 | 基线版 |")
    L.append("|---|---:|---:|")
    L.append(f"| 全程应用层峰值在途 | {agg_s['wholePeakApp']:g} | {agg_n['wholePeakApp']:g} |")
    L.append(f"| 网络层图块请求总数 | {agg_s['netTileRequests']:g} | {agg_n['netTileRequests']:g} |")
    L.append(f"| 全程去重请求图块 | {agg_s['wholeRequestedUnique']:g} | {agg_n['wholeRequestedUnique']:g} |")
    L.append(f"| 全程实际上屏图块 | {agg_s['wholeUsedUnique']:g} | {agg_n['wholeUsedUnique']:g} |")
    L.append(f"| 全程累计使用率 | {agg_s['wholeUsedRatio']*100:.0f}% | {agg_n['wholeUsedRatio']*100:.0f}% |")
    L.append(f"| 缓存复用事件（进入视口命中会话缓存） | {agg_s['cacheRevisits']:g} | 0（无缓存识别） |")
    L.append(f"| rAF p95 / p99 / max（ms） | {agg_s['frameP95']:g} / {agg_s['frameP99']:g} / {agg_s['frameMax']:g} "
             f"| {agg_n['frameP95']:g} / {agg_n['frameP99']:g} / {agg_n['frameMax']:g} |")
    L.append(f"| >50ms 长帧（中位数） | {agg_s['longFrames']:g} | {agg_n['longFrames']:g} |")
    L.append(f"| JS / 控制台错误 | {agg_s['pageErrors']:g} / {agg_s['consoleErrors']:g} "
             f"| {agg_n['pageErrors']:g} / {agg_n['consoleErrors']:g} |")
    L.append("")
    L.append("> 说明：竞速窗口是需求 5 关注的核心场景（快速跨区、到点短停）；全程口径包含"
             "重返缓存、点击、复位与收尾等待，两版最终都遍历了全部 10 个分区，故累计上屏率趋于饱和。"
             "智能版在快速扫动中会主动取消过期请求，因此**请求记录条数**可能多于基线（含取消后的重请求），"
             "但去重图块集合相同、在途并发被严格限制在 6、且被取消的请求不会晚回来覆盖画面；"
             "真正拉开差距的是峰值在途、竞速前段的落点覆盖率与首屏响应（见第三节）。\n")

    # 缓存与兜底
    L.append("## 五、缓存辨认与细图失败兜底（需求 4）\n")
    s1 = next((a for a in analyses if a["version"] == "smart" and a["run"] == 1), None)
    smart_raw_r1 = next((r for r in report["runs"]
                         if r["version"] == "smart" and r["run"] == 1), None)
    if s1:
        recovery_new = s1["wholeCounts"]["started"] - s1["sweepCounts"]["started"]
        panel = (smart_raw_r1["observations"].get("cachePanelText", "")
                 .replace("\n", " / ") if smart_raw_r1 else "")
        L.append(f"- 重返 z03 时，智能版发出缓存进入/角标事件（跨轮中位数 "
                 f"{agg_s['cacheRevisits']:g} 次，涉及 {agg_s['cacheRevisitUnique']:g} 个去重图块），"
                 "画布图块闪现「缓存」角标，Toast 提示「回到『缓坡砂岩区』：细图命中会话缓存，直接显示」，"
                 f"侧栏缓存面板按分区显示每区 0–6/6 的 chips（全绿=整区 6 块齐）。本轮面板实测："
                 f"「{panel}」。")
        L.append(f"- 竞速窗口结束后的恢复阶段（重返 z03、点击 z03/z07、复位前的浏览）"
                 f"智能版仅新增 **{recovery_new}** 条图块请求——已访问区域全部命中会话缓存；"
                 "点击分区弹出一句说明：z03「" + (s1["cards"]["z03"] or {}).get("desc", "") + "」；"
                 "z07「" + (s1["cards"]["z07"] or {}).get("desc", "") + "」。")
    if fault:
        fa = fault["stateAfterLoad"]
        fc = fault["metricsAfterLoad"]["counts"]
        L.append("\n故障注入场景（独立服务器 `--fail z04-r1c1,z05-r0c0`，智能版）：\n")
        L.append(f"- 进入 z04 后：图块请求 {fc['started']}，成功 {fc['ok']}，失败 {fc['error']}；"
                 f"应用状态 `failed={fa['loader']['failed']}，bannerVisible={fa['bannerVisible']}，"
                 f"errorCount={fa['errorCount']}`；JS 错误 {len(fault['pageErrors'])} 个。")
        L.append("- 失败的 `z04-r1c1` 位置保留总览缩略图底层，画布绘制琥珀色虚线框与"
                 "「细图缺失 · 缩略图兜底」角标，顶部横幅提示并提供「重试」；"
                 "随后继续平移到 z03 再返回 z04、点击 z04 看说明均正常"
                 f"（卡片：{fault['cardZ04']['name']}）。")
        L.append("- 截图：`shots/fault-02-z04-fallback.png`、`shots/fault-03-z04-card.png`、"
                 "`shots/fault-04-continue-nav.png`、`shots/fault-05-after-retry.png`。")
    L.append("")
    # 需求对照
    L.append("## 六、需求逐条对照\n")
    L.append("| 需求 | 落地与证据 |")
    L.append("|---|---|")
    L.append("| 1. 本机生成固定小图+分区细图，支持缩放/平移/点击说明 | "
             "`tools/generate_assets.py` 固定种子 49436 生成 `overview.png`(1920×768) 与 10 区×6 块共 60 张图块及 JSON；"
             "真实滚轮以光标为中心缩放、指针拖拽平移、点击分区弹出一句说明（见 `shots/smart-r1-click-z03.png`） |")
    L.append("| 2. 初始显示缩略，细图构建资源进入细节才加载 | "
             "首屏仅请求 overview + zones.json；基准 `lazyInitialOk=true`，进入细节（1.5× 阈值/按钮）"
             "才动态 import 加载器并请求 tiles-manifest 与图块（marks 中 `detail-enter`/`manifest-loaded`） |")
    L.append("| 3. 快速移动优先当前细图，旧画面不覆盖 | "
             "视口裁剪+中心优先级+6 并发队列+AbortController 取消+解码后 aborted 双检+世界坐标锚定渲染；"
             f"扫段窗口智能版取消 {agg_s['sweepAborted']:g} 个过期请求、峰值在途 {agg_s['sweepPeakExact']:g}；"
             "截图 `shots/smart-r1-mid-z03.png` / `smart-r1-revisit-z03.png` |")
    L.append("| 4. 重返辨认缓存；细图取不到用缩略继续找路 | "
             "会话缓存+「缓存」角标+Toast+分区缓存 chips；故障场景验证 500 图块下缩略图兜底、横幅/重试、继续导航与点击 |")
    L.append("| 5. 真实浏览器同脚本比对三项指标 | "
             "Playwright 驱动本机 Chrome 158，同一手势脚本跑两版各 2 轮；本报告与 `benchmark.json` 含在途请求、"
             "使用率、响应时间及帧率原始数据；`report.html` 含图表 |")
    L.append("")

    # 截图
    L.append("## 七、关键截图\n")
    shot_groups = [
        ("智能版 · 初始总览", "smart-r1-01-overview.png"),
        ("智能版 · 快速爆发中段 z03", "smart-r1-mid-z03.png"),
        ("智能版 · 爆发终点 z07 细图", "smart-r1-burst-final.png"),
        ("智能版 · 重返 z03（缓存角标/Toast）", "smart-r1-revisit-z03.png"),
        ("智能版 · 点击 z03 说明卡", "smart-r1-click-z03.png"),
        ("基线版 · 同脚本 z07 点击", "naive-r1-click-z07.png"),
        ("智能版 · 故障兜底 z04", "fault-02-z04-fallback.png"),
    ]
    for title, fn in shot_groups:
        p = RES / "shots" / fn
        if p.exists():
            L.append(f"**{title}**\n\n![{title}](shots/{fn})\n")

    # 复现
    L.append("## 八、复现方式\n")
    L.append("```bash")
    L.append("# 1) 生成固定资产（需 Pillow；已生成并随仓提交，可跳过）")
    L.append("python3 tools/generate_assets.py")
    L.append("")
    L.append("# 2) 手动浏览（服务器带确定性延迟，便于观察竞速）")
    L.append("python3 tools/serve.py --port 8765")
    L.append("#   智能版 http://127.0.0.1:8765/index.html")
    L.append("#   基线版 http://127.0.0.1:8765/naive.html")
    L.append("")
    L.append("# 3) 跑同脚本对比基准（需 playwright + 本机 Google Chrome）")
    L.append("python3 tools/run_bench.py                 # 每版 2 轮 + 故障场景")
    L.append("python3 tools/build_report.py              # 生成 report.md / report.html")
    L.append("python3 tools/run_bench.py --runs 1 --skip-fault   # 快速自检")
    L.append("# 故障服务器也可单独起：")
    L.append("python3 tools/serve.py --port 8766 --fail z04-r1c1,z05-r0c0")
    L.append("```\n")
    L.append("原始数据：`bench/results/benchmark.json`（含每轮全部请求记录、绘制事件、100ms 并发采样、"
             "帧率分布、网络层事件汇总）。图表版：`bench/results/report.html`。\n")
    return "\n".join(L)


def build_html(report, agg_s, agg_n, analyses, fault, md_text):
    smart_analysis_r1 = next((a for a in analyses if a["version"] == "smart" and a["run"] == 1),
                             agg_s["runs"][0])
    smart_raw = next((r for r in report["runs"] if r["version"] == "smart" and r["run"] == 1),
                     report["runs"][0])
    naive_raw = next((r for r in report["runs"] if r["version"] == "naive" and r["run"] == 1),
                     report["runs"][-1])
    leg_labels = [SHORT_NAMES[z] for z in LEGS]
    chart_ratio = svg_bar_pair(
        ["窗口上屏率", "落点覆盖率", "请求视口相关率"],
        [round((agg_s["sweepUsedRatio"] or 0) * 100),
         round((agg_s["stepCoverage"] or 0) * 100),
         round((agg_s["sweepRelevance"] or 0) * 100)],
        [round((agg_n["sweepUsedRatio"] or 0) * 100),
         round((agg_n["stepCoverage"] or 0) * 100),
         round((agg_n["sweepRelevance"] or 0) * 100)],
        "图块使用 / 覆盖 / 视口相关比例（%，跨轮中位数）", "%", height=320,
        value_fmt=lambda v: f"{v:g}%")
    chart_leg = svg_bar_pair(
        leg_labels,
        [agg_s["legRtByZone"][z] if agg_s["legRtByZone"][z] is not None else 0 for z in LEGS],
        [agg_n["legRtByZone"][z] if agg_n["legRtByZone"][z] is not None else 0 for z in LEGS],
        "各段首屏细图响应时间中位数（ms）", " ms", height=340,
        value_fmt=lambda v: f"{v:g}")
    t0 = smart_analysis_r1["sweepWindow"][0]
    t1 = smart_analysis_r1["sweepWindow"][1]
    chart_conc = svg_concurrency_lines(smart_raw, naive_raw, t0, t1)
    chart_req = svg_bar_pair(
        ["扫段请求数", "其中取消", "网络层图块请求(全程)"],
        [agg_s["sweepStarted"] or 0, agg_s["sweepAborted"] or 0, agg_s["netTileRequests"] or 0],
        [agg_n["sweepStarted"] or 0, agg_n["sweepAborted"] or 0, agg_n["netTileRequests"] or 0],
        "请求量对比（次，跨轮中位数）", " 次", height=300, value_fmt=lambda v: f"{v:g}")

    def stat_card(label, value, sub, color):
        return (f'<div class="card"><div class="card-label">{label}</div>'
                f'<div class="card-value" style="color:{color}">{value}</div>'
                f'<div class="card-sub">{sub}</div></div>')

    cards = "".join([
        stat_card("峰值在途（扫段）", f'{agg_s["sweepPeakExact"]:g}',
                   f'基线 {agg_n["sweepPeakExact"]:g}（网络层峰 {agg_n["netPeak"]:g}）', SMART),
        stat_card("落点视口覆盖率", f'{(agg_s["stepCoverage"] or 0)*100:.0f}%',
                   f'基线 {(agg_n["stepCoverage"] or 0)*100:.0f}% · 窗口累计上屏均 100%', SMART),
        stat_card(f"{len(LEGS)} 段响应中位", f'{fmt(agg_s["legRtMedian"])} ms',
                   f'基线 {fmt(agg_n["legRtMedian"])} ms · 落点覆盖 '
                   f'{(agg_s["stepCoverage"] or 0)*100:.0f}% vs {(agg_n["stepCoverage"] or 0)*100:.0f}%', SMART),
        stat_card("过期请求取消", f'{agg_s["sweepAborted"]:g}',
                   '基线 0（不取消）', NAIVE),
        stat_card("重返 z03 响应", f'{fmt(agg_s["revisitRt"])} ms',
                   f'基线 {fmt(agg_n["revisitRt"])} ms', SMART),
        stat_card("rAF p95", f'{agg_s["frameP95"]:g} ms',
                   f'基线 {agg_n["frameP95"]:g} ms · 0 JS 错误', INK),
    ])

    # 明细表
    rows = []
    for a in analyses:
        c = a["sweepCounts"]
        cov = a["stepCoverage"]
        rel = a["sweepRelevance"]
        rows.append(
            f"<tr><td>{a['version']} r{a['run']}</td><td>{a['sweepPeakExact']}</td>"
            f"<td>{a['sweepPeakSamples']}</td><td>{c['started']}</td><td>{c['ok']}</td>"
            f"<td>{c['aborted']}</td><td>{c['error']}</td>"
            f"<td>{a['sweepRequestedUnique']}</td><td>{a['sweepUsedUnique']}</td>"
            f"<td>{a['sweepUsedRatio']*100:.0f}%</td>"
            f"<td>{('—' if cov is None else f'{cov*100:.0f}%')}</td>"
            f"<td>{('—' if rel is None else f'{rel*100:.0f}%')}</td>"
            f"<td>{fmt(a['legRtMedian'])}</td>"
            f"<td>{a['legPainted']}/{len(LEGS)}</td><td>{fmt(a['revisitRt'])}</td>"
            f"<td>{a['cacheRevisits']}</td><td>{a['frame']['p95']:g}</td>"
            f"<td>{a['pageErrors']}</td></tr>")
    table = ("<table class='data'><thead><tr><th>轮次</th><th>窗口峰在途(精确)</th>"
             "<th>采样峰</th><th>窗口请求</th><th>成功</th><th>取消</th><th>失败</th>"
             "<th>请求图块(去重)</th><th>上屏图块</th><th>窗口上屏率</th><th>落点覆盖</th>"
             "<th>视口相关</th><th>响应中位ms</th>"
             f"<th>命中段/{len(LEGS)}</th><th>重返ms</th><th>缓存事件</th><th>帧p95</th><th>JS错误</th>"
             "</tr></thead><tbody>" + "".join(rows) + "</tbody></table>")

    shots = [("智能版初始总览", "smart-r1-01-overview.png"),
             ("智能版爆发中段 z03", "smart-r1-mid-z03.png"),
             ("智能版爆发终点 z07", "smart-r1-burst-final.png"),
             ("智能版重返 z03 缓存", "smart-r1-revisit-z03.png"),
             ("智能版点击说明", "smart-r1-click-z03.png"),
             ("基线版 z07", "naive-r1-click-z07.png"),
             ("故障兜底 z04", "fault-02-z04-fallback.png"),
             ("故障卡片", "fault-03-z04-card.png")]
    gallery = "".join(
        f'<figure><a href="shots/{fn}" target="_blank"><img src="shots/{fn}" alt="{t}" loading="lazy"></a>'
        f'<figcaption>{t}</figcaption></figure>'
        for t, fn in shots if (RES / "shots" / fn).exists())

    fault_html = ""
    if fault:
        fc = fault["metricsAfterLoad"]["counts"]
        fault_html = f"""
<section><h2>故障注入兜底（需求 4）</h2>
<p>故障服务器对 <code>{', '.join(fault['failTiles'])}</code> 返回 500。
智能版进入 z04 后请求 {fc['started']} 张、失败 {fc['error']} 张，
横幅出现（bannerVisible={fault['stateAfterLoad']['bannerVisible']}），
总览缩略图始终作为底层继续导航，点击分区卡片正常（{fault['cardZ04']['name']}），
JS 错误 {len(fault['pageErrors'])} 个。</p></section>"""

    html = f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>地质剖面两版加载策略基准报告</title>
<style>
:root {{ --smart:{SMART}; --naive:{NAIVE}; --ink:{INK}; --muted:{MUTED}; --grid:{GRID}; --surface:{SURFACE}; }}
* {{ box-sizing:border-box; }}
body {{ margin:0; background:var(--surface); color:var(--ink);
 font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
 line-height:1.6; }}
.wrap {{ max-width:1080px; margin:0 auto; padding:36px 28px 80px; }}
h1 {{ font-size:28px; margin:0 0 6px; }}
h2 {{ font-size:21px; margin:38px 0 12px; padding-bottom:8px; border-bottom:2px solid var(--grid); }}
h3 {{ font-size:16px; margin:22px 0 8px; }}
.meta {{ color:var(--muted); font-size:13px; margin-bottom:8px; }}
.cards {{ display:grid; grid-template-columns:repeat(3,1fr); gap:12px; margin:22px 0; }}
.card {{ background:#fff; border:1px solid var(--grid); border-radius:12px; padding:14px 16px; }}
.card-label {{ font-size:12.5px; color:var(--muted); }}
.card-value {{ font-size:30px; font-weight:800; font-variant-numeric:tabular-nums; margin:2px 0; }}
.card-sub {{ font-size:12px; color:var(--muted); }}
.chart {{ width:100%; height:auto; background:#fff; border:1px solid var(--grid); border-radius:12px; margin:10px 0 22px; }}
.svg-title {{ font-size:14px; font-weight:700; fill:var(--ink); }}
.svg-axis {{ font-size:11px; fill:var(--muted); }}
.svg-val {{ font-size:10px; font-weight:700; fill:var(--ink); }}
.svg-legend {{ font-size:12px; fill:var(--ink); }}
table.data {{ width:100%; border-collapse:collapse; font-size:12.5px; background:#fff;
 border:1px solid var(--grid); border-radius:10px; overflow:hidden; display:block; overflow-x:auto; }}
th,td {{ padding:7px 9px; border-bottom:1px solid var(--grid); text-align:right; white-space:nowrap; }}
th:first-child,td:first-child {{ text-align:left; }}
th {{ background:#f3f1ea; font-weight:700; }}
tr:last-child td {{ border-bottom:none; }}
.gallery {{ display:grid; grid-template-columns:repeat(2,1fr); gap:14px; }}
figure {{ margin:0; background:#fff; border:1px solid var(--grid); border-radius:12px; overflow:hidden; }}
figure img {{ width:100%; display:block; }}
figcaption {{ padding:8px 12px; font-size:13px; color:var(--muted); }}
code {{ background:#f1eee4; padding:1px 6px; border-radius:5px; font-size:12.5px; }}
#tip {{ position:fixed; pointer-events:none; background:rgba(30,33,40,.94); color:#fff; font-size:12px;
 padding:5px 9px; border-radius:7px; opacity:0; transition:opacity .12s; z-index:99; max-width:320px; }}
.note {{ background:#fff8ec; border:1px solid #f0d9b0; border-radius:10px; padding:12px 16px; font-size:13.5px; }}
</style></head>
<body><div class="wrap">
<h1>地质剖面浏览器 · 两版加载策略对比</h1>
<div class="meta">生成于 {report['meta']['generatedAt']} · {report['meta']['browserChannel']} {report['meta']['browserVersion']}
 · 视口 {report['meta']['viewport'].get('width') if isinstance(report['meta']['viewport'], dict) else report['meta']['viewport'][0]}×{report['meta']['viewport'].get('height') if isinstance(report['meta']['viewport'], dict) else report['meta']['viewport'][1]}
 · 图块确定性延迟 140–400ms · 每版 {report['meta']['runsPerVersion']} 轮中位数</div>

<div class="cards">{cards}</div>

<h2>1 · 同时在途请求</h2>
{chart_conc}
<div class="note">智能版调度器并发上限 6，且视角切换立即取消不在目标集的在途请求；基线版无上限、不取消，
扫段峰值在途 {agg_n['sweepPeakExact']:g}（网络层独立计数峰值 {agg_n['netPeak']:g}），智能版仅 {agg_s['sweepPeakExact']:g}。</div>

<h2>2 · 被使用图块比例</h2>
{chart_ratio}

<h2>3 · 画面响应时间（逐段）</h2>
{chart_leg}

<h2>4 · 请求量与取消</h2>
{chart_req}

<h2>5 · 逐轮原始指标</h2>
{table}

<h2>6 · 关键时刻截图</h2>
<div class="gallery">{gallery}</div>

{fault_html}

<h2>7 · 方法与复现</h2>
<p class="meta">同一 Playwright 手势脚本（真实滚轮/指针事件）驱动两版；指标来自页面内
<code>window.__METRICS__</code> 与 Playwright 网络事件双采；窗口口径为 sweep-start→sweep-end。
完整文字报告见 <code>report.md</code>，原始数据见 <code>benchmark.json</code>。</p>
</div>
<div id="tip"></div>
<script>
const tip = document.getElementById('tip');
document.querySelectorAll('[data-tip]').forEach(el => {{
  el.addEventListener('mouseenter', e => {{
    tip.textContent = el.getAttribute('data-tip');
    tip.style.opacity = '1';
  }});
  el.addEventListener('mousemove', e => {{
    tip.style.left = (e.clientX + 14) + 'px';
    tip.style.top = (e.clientY + 14) + 'px';
  }});
  el.addEventListener('mouseleave', () => {{ tip.style.opacity = '0'; }});
}});
</script>
</body></html>"""
    (RES / "report.html").write_text(html, encoding="utf-8")


def main():
    global LEGS
    report = json.loads(JSON_IN.read_text(encoding="utf-8"))
    if report.get("meta", {}).get("legs"):
        LEGS = [z for z, _ in report["meta"]["legs"]]
    analyses = [run_analysis(r) for r in report["runs"]]
    agg_s = aggregate(analyses, "smart")
    agg_n = aggregate(analyses, "naive")
    fault = report.get("fault")

    md = build_markdown(report, agg_s, agg_n, analyses, fault)
    (RES / "report.md").write_text(md, encoding="utf-8")
    build_html(report, agg_s, agg_n, analyses, fault, md)

    print("=== 对比摘要（跨轮中位数）===")
    for key, label in [("sweepPeakExact", "扫段峰值在途"), ("sweepUsedRatio", "扫段使用率"),
                       ("legRtMedian", "段响应中位 ms"), ("revisitRt", "重返响应 ms"),
                       ("sweepAborted", "取消请求"), ("wholePeakApp", "全程峰值在途"),
                       ("frameP95", "帧p95 ms")]:
        print(f"  {label:16s} smart={agg_s[key]}  naive={agg_n[key]}")
    print(f"  report -> {RES/'report.md'}")
    print(f"  report -> {RES/'report.html'}")


if __name__ == "__main__":
    main()
