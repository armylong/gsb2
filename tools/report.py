#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
report.py —— 把 run_tests.py 的产物汇总成单个自包含 HTML 对照报告。

报告按场景分页，每个场景给出：
  · 结论卡片：最终锚点误差、CLS、滚动成因统计、场景专属指标
  · 资源请求顺序对照（按完成时间排序，标注人工延迟与发起者）
  · 锚点时间线：视口误差 targetTop 与文档参考位置 targetDocY 两条曲线分开画
  · 滚动事件流：用户 / 程序 / 资源位移 / 原生锚点 四类着色
  · 同帧截图左右对照
build_report(run_dir) 由 run_tests.py 调用，也可单独 python3 -I tools/report.py <run_dir>
"""
from __future__ import annotations

import base64
import json
import sys
from pathlib import Path

VARIANTS = ("naive", "fixed")
VARIANT_LABEL = {"naive": "朴素产物 naive", "fixed": "修正产物 fixed"}

SCENARIO_TITLES = {
    "deeplink_hash": "场景 1 · #hash 深链冷启动",
    "deeplink_query": "场景 2 · ?target= 查询参数直达",
    "history_back": "场景 3 · 历史后退位置核对",
    "user_scroll": "场景 4 · 用户主动滚动保护",
    "zoom_lazy": "场景 5 · 放大模块懒加载",
    "scroll_anchor_sa1": "场景 6 · 浏览器内置 scroll anchoring 对照（naive ?sa=1）",
}
SCENARIO_ORDER = list(SCENARIO_TITLES)


def load_run(run_dir: Path) -> dict:
    run = {}
    for scenario in SCENARIO_ORDER:
        run[scenario] = {}
        for variant in VARIANTS:
            d = run_dir / scenario / variant
            pj = d / "probe.json"
            if pj.exists():
                run[scenario][variant] = json.loads(pj.read_text(encoding="utf-8"))
    return run


def img_data_uri(path: Path) -> str:
    if not path.exists():
        return ""
    mime = "image/png"
    b64 = base64.b64encode(path.read_bytes()).decode("ascii")
    return f"data:{mime};base64,{b64}"


def derive_cards(scenario: str, data: dict) -> list[dict]:
    final = next((s for s in reversed(data["samples"])
                  if s.get("targetTop") is not None), None)
    anchored = [s for s in data["samples"] if s.get("targetTop") is not None]
    # 只统计最后一个“场景窗口边界”之后的样本（主动跳转/历史后退之前的状态剔除）
    boundaries = [m["t"] for m in data.get("marks", [])
                  if m.get("type") == "sample-boundary"]
    boundary = max(boundaries, default=-1)
    drift = [s for s in anchored if s["t"] >= boundary]
    cards = []
    if final:
        err = int(final["targetTop"])
        cards.append({
            "label": "最终锚点视口误差",
            "value": f"{err:+d} px",
            "good": abs(err) <= 10,
            "hint": "目标元素顶端相对视口参考线（y=0）的距离，0 为完全对齐",
        })
        cards.append({
            "label": "锚点文档参考位置",
            "value": f"{int(final['targetDocY'])} px",
            "good": True,
            "hint": "目标在文档中的绝对 y；与 scrollY 之差即视口误差",
        })
        max_mid = max((abs(int(s["targetTop"])) for s in drift), default=0)
        cards.append({
            "label": "加载途中最大锚点误差",
            "value": f"{max_mid} px",
            "good": max_mid <= 15,
            "hint": "资源陆续到达期间，目标偏离参考线的最大瞬时值",
        })
        cap_final = next((int(s["capTop"]) for s in reversed(drift)
                          if s.get("capTop") is not None), None)
        cap_max = max((abs(int(s["capTop"])) for s in drift
                       if s.get("capTop") is not None), default=0)
        if cap_final is not None:
            cards.append({
                "label": "图注（可见锚点）最终位置",
                "value": f"{cap_final:+d} px",
                "good": abs(cap_final) <= 40,
                "hint": "图注相对视口顶边的位置；图本身 0 高度时 figure 顶边会掩盖该跑偏",
            })
            cards.append({
                "label": "图注加载途中最大偏离",
                "value": f"{cap_max} px",
                "good": cap_max <= 60,
                "hint": "整个加载过程中图注离视口顶边最远的一次",
            })
    cards.append({
        "label": "累计布局位移 CLS",
        "value": f"{data['cls']:.4f}",
        "good": data["cls"] < 0.05,
        "hint": f"共 {data['clsEntries']} 次 layout-shift 条目（未计用户输入瞬间）",
    })
    causes = {"user": 0, "program": 0, "resource-shift": 0}
    for s in data["scrolls"]:
        causes[s["cause"]] = causes.get(s["cause"], 0) + 1
    cards.append({
        "label": "滚动成因（用户/程序/资源位移）",
        "value": f"{causes.get('user', 0)} / {causes.get('program', 0)} / "
                 f"{causes.get('resource-shift', 0)}",
        "good": causes.get("resource-shift", 0) == 0,
        "hint": "资源位移类滚动即“页面自己跑偏”的次数",
    })
    if scenario == "user_scroll":
        us = data.get("_userScroll", {})
        net = us.get("netKept", 0)
        cards.append({
            "label": "用户滚走后的净位移保持",
            "value": f"{net:+d} px",
            "good": abs(net) <= 4,
            "hint": "滚轮结束到全部资源稳定之间，滚动位置是否被程序拉回",
        })
    if scenario == "history_back":
        h = data.get("_history", {})
        err = h.get("errorVsFig5", 0)
        cards.append({
            "label": "后退恢复位置误差",
            "value": f"{err:+d} px",
            "good": abs(err) <= 15,
            "hint": "后退后位置与离开图 5 时记录位置之差",
        })
        cards.append({
            "label": "后退后迟到资源再漂移",
            "value": f"{h.get('lateDrift', 0):+d} px",
            "good": abs(h.get("lateDrift", 0)) <= 4,
        })
    if scenario == "zoom_lazy":
        z = data.get("_zoom", {})
        cards.append({
            "label": "zoom.js 请求（点击前→点击后）",
            "value": f"{z.get('requestsBeforeClick', 0)} → "
                     f"{z.get('requestsAfterClick', 0)}",
            "good": z.get("requestsBeforeClick", 1) == 0
                    and z.get("requestsAfterClick", 0) >= 1,
            "hint": "普通跳转不得提前请求放大模块",
        })
    return cards


def build_report(run_dir: Path) -> Path:
    run = load_run(run_dir)
    payload = {"scenarios": [], "titles": SCENARIO_TITLES,
               "variantLabels": VARIANT_LABEL}
    for scenario in SCENARIO_ORDER:
        sc = {"key": scenario, "variants": {}}
        for variant in VARIANTS:
            data = run[scenario].get(variant)
            if not data:
                continue
            # probe.json 不含截图清单，直接扫描场景目录下的 PNG
            shot_dir = run_dir / scenario / variant
            names = sorted(p.name for p in shot_dir.glob("*.png"))
            shots = [{"name": n, "uri": img_data_uri(shot_dir / n)} for n in names]
            sc["variants"][variant] = {
                "data": data,
                "cards": derive_cards(scenario, data),
                "shots": shots,
            }
        payload["scenarios"].append(sc)

    html = HTML_TEMPLATE.replace("__PAYLOAD__",
                                 json.dumps(payload, ensure_ascii=False))
    out = run_dir / "report.html"
    out.write_text(html, encoding="utf-8")
    return out


HTML_TEMPLATE = r"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>样图锚点复核 · 双产物对照报告</title>
<style>
  :root { --naive: #b43c28; --fixed: #2c7a4b; --ink:#241a12; --line:#e3d8c6;
          --bg:#f7f2e8; --card:#fffaf1; }
  * { box-sizing: border-box; }
  body { margin:0; font:14px/1.65 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
         background:var(--bg); color:var(--ink); }
  header { padding:22px 28px 14px; border-bottom:1px solid var(--line); background:#fff; }
  header h1 { margin:0 0 6px; font-size:20px; }
  header p { margin:2px 0; color:#6b5844; }
  .tabs { display:flex; gap:6px; padding:12px 28px 0; flex-wrap:wrap; }
  .tabs button { border:1px solid var(--line); background:#fff; padding:7px 14px;
                 border-radius:8px 8px 0 0; cursor:pointer; font-size:13px; }
  .tabs button.active { background:var(--ink); color:#fff; border-color:var(--ink); }
  main { padding:20px 28px 60px; }
  .panel { display:none; } .panel.active { display:block; }
  h2 { font-size:16px; margin:26px 0 10px; border-left:4px solid var(--ink);
       padding-left:8px; }
  .cols { display:grid; grid-template-columns:1fr 1fr; gap:16px; }
  .col { background:var(--card); border:1px solid var(--line); border-radius:10px;
         padding:14px 16px; }
  .col.naive { border-top:4px solid var(--naive); }
  .col.fixed { border-top:4px solid var(--fixed); }
  .col h3 { margin:0 0 10px; font-size:14px; }
  .cards { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
  .card { border:1px solid var(--line); border-radius:8px; padding:8px 10px; background:#fff; }
  .card .k { font-size:12px; color:#8a755c; }
  .card .v { font-size:17px; font-weight:650; margin-top:2px; }
  .card.good .v { color:var(--fixed); }
  .card.bad .v { color:var(--naive); }
  .card .hint { font-size:11px; color:#a08c72; margin-top:2px; }
  table { width:100%; border-collapse:collapse; font-size:12px; background:#fff;
          border:1px solid var(--line); border-radius:8px; overflow:hidden; }
  th,td { padding:5px 8px; border-bottom:1px solid var(--line); text-align:right; }
  th:first-child,td:first-child, td.l { text-align:left; }
  th { background:#f1e7d6; font-weight:600; }
  tr.font td { background:#fdf3e2; }
  tr.zoom td { background:#eef4ff; }
  .timeline { position:relative; }
  canvas { width:100%; height:210px; background:#fff; border:1px solid var(--line);
           border-radius:8px; }
  .legend { font-size:12px; color:#6b5844; margin:4px 0 0; }
  .legend b { font-weight:700; }
  .scrolls { font-family:ui-monospace,Menlo,monospace; font-size:12px;
             max-height:170px; overflow:auto; background:#fff; border:1px solid var(--line);
             border-radius:8px; padding:8px 10px; }
  .scrolls .user { color:var(--fixed); font-weight:700; }
  .scrolls .program { color:#345d9d; }
  .scrolls .resource-shift { color:var(--naive); font-weight:700; }
  .shots { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
  figure.shot { margin:0; background:#fff; border:1px solid var(--line); border-radius:8px;
                padding:8px; }
  figure.shot img { width:100%; display:block; border:1px solid #eee; }
  figure.shot figcaption { font-size:12px; color:#6b5844; margin-top:5px; }
  .shot-row-title { grid-column:1/3; font-size:13px; font-weight:650; margin-top:8px; }
  code { background:#f1e7d6; padding:1px 5px; border-radius:4px; }
  .verdict { padding:10px 14px; border-radius:8px; margin-bottom:14px; font-size:13px; }
  .verdict.bad { background:#fbe7e2; border:1px solid #e6b3a6; }
  .verdict.good { background:#e6f3ec; border:1px solid #aed5bf; }
</style>
</head>
<body>
<header>
  <h1>样图锚点复核 · naive / fixed 双产物对照报告</h1>
  <p>同一篇六图例长文、同一套慢图与晚到字体延迟，在真实 Chromium 中实测。红色列为朴素产物，绿色列为修正产物。</p>
  <p>锚点视口误差 = 目标元素顶端相对视口参考线 y=0 的距离；文档参考位置单独记录，用于区分“参考位置变化”与“滚动被推走”。</p>
</header>
<nav class="tabs" id="tabs"></nav>
<main id="main"></main>
<script>
const PAYLOAD = __PAYLOAD__;
const CAUSE_LABEL = { user:"用户滚动", program:"程序滚动",
  "resource-shift":"资源位移", unknown:"其他" };

function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

function cardsHtml(cards) {
  const wrap = el("div", "cards");
  for (const c of cards) {
    const d = el("div", "card " + (c.good ? "good" : "bad"));
    d.appendChild(el("div", "k", c.label));
    d.appendChild(el("div", "v", c.value));
    if (c.hint) d.appendChild(el("div", "hint", c.hint));
    wrap.appendChild(d);
  }
  return wrap;
}

function resourcesTable(data) {
  const t = el("table");
  t.innerHTML = "<tr><th class='l'>资源</th><th>发起者</th><th>开始(ms)</th>" +
    "<th>耗时(ms)</th><th>完成(ms)</th><th>字节</th></tr>";
  for (const r of data.resources) {
    const tr = el("tr");
    if (r.name.endsWith(".ttf")) tr.className = "font";
    if (r.name.includes("zoom")) tr.className = "zoom";
    tr.innerHTML = `<td class="l">${r.name}</td><td>${r.initiator}</td>` +
      `<td>${r.start}</td><td>${r.dur}</td><td>${r.end}</td><td>${r.transfer}</td>`;
    t.appendChild(tr);
  }
  return t;
}

function drawTimeline(canvas, data) {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth, H = 210;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  const samples = data.samples.filter(s => s.targetTop != null);
  if (!samples.length) {
    ctx.fillStyle = "#a08c72"; ctx.fillText("无锚点样本", 12, 20);
    return;
  }
  const tMax = Math.max(...samples.map(s => s.t), 100);
  const tops = samples.map(s => s.targetTop);
  const caps = samples.map(s => s.capTop);
  const docs = samples.map(s => s.targetDocY);
  const minD = Math.min(...docs), maxD = Math.max(...docs);
  const pad = { l: 46, r: 46, t: 14, b: 26 };
  const x = t => pad.l + (t / tMax) * (W - pad.l - pad.r);
  const viewVals = tops.concat(caps.filter(v => v != null));
  const viewMax = Math.max(800, ...viewVals.map(Math.abs)) * 1.1;
  const yTop = v => pad.t + (v / viewMax) * (H - pad.t - pad.b) * 0.5
      + (H - pad.t - pad.b) * 0.5;
  const yDoc = v => pad.t + (1 - (v - minD) / Math.max(1, maxD - minD))
      * (H - pad.t - pad.b);

  ctx.strokeStyle = "#e3d8c6"; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(pad.l, yTop(0)); ctx.lineTo(W - pad.r, yTop(0)); ctx.stroke();
  ctx.fillStyle = "#a08c72"; ctx.font = "11px sans-serif";
  ctx.fillText("0", 24, yTop(0) + 4);

  function line(vals, yFn, color, width) {
    ctx.strokeStyle = color; ctx.lineWidth = width || 2; ctx.beginPath();
    let started = false;
    samples.forEach((s, i) => {
      if (vals[i] == null) return;
      const px = x(s.t), py = yFn(vals[i]);
      started ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
      started = true;
    });
    ctx.stroke();
    ctx.fillStyle = color;
    samples.forEach((s, i) => {
      if (vals[i] == null) return;
      ctx.beginPath(); ctx.arc(x(s.t), yFn(vals[i]), 2.6, 0, Math.PI * 2); ctx.fill();
    });
  }
  line(docs, yDoc, "#345d9d");          // 文档参考位置
  line(tops, yTop, "#b43c28");          // figure 顶边视口误差
  line(caps, yTop, "#c98a2b", 2.4);     // 图注（可见锚点）
  ctx.fillStyle = "#a08c72";
  ctx.fillText("时间 (ms) →", W - 78, H - 8);
}

function scrollLog(data) {
  const box = el("div", "scrolls");
  if (!data.scrolls.length) { box.textContent = "（无滚动事件）"; return box; }
  for (const s of data.scrolls) {
    const d = el("div", s.cause);
    d.textContent = `+${String(s.t).padStart(5)}ms  y=${String(s.y).padStart(6)}  ` +
      `Δy=${String(s.dy).padStart(6)}  [${CAUSE_LABEL[s.cause] || s.cause}]`;
    box.appendChild(d);
  }
  return box;
}

function verdict(sc) {
  const summarize = item => {
    if (!item) return null;
    const d = item.data;
    const b = Math.max(0, ...d.marks.filter(m => m.type === "sample-boundary").map(m => m.t));
    const ss = d.samples.filter(x => x.targetTop != null && x.t >= b);
    const finalErr = ss.length ? Math.abs(ss[ss.length - 1].targetTop) : null;
    const maxMid = ss.length ? Math.max(...ss.map(x => Math.abs(x.targetTop))) : 0;
    const shifts = d.scrolls.filter(s => s.cause === "resource-shift").length;
    return { finalErr, maxMid, cls: d.cls, shifts };
  };
  const n = summarize(sc.variants.naive);
  const f = summarize(sc.variants.fixed);
  const fmt = x => x == null ? "—"
    : `终态 ${x.finalErr}px / 途中最大 ${x.maxMid}px / CLS ${x.cls.toFixed(4)} / 资源位移滚动 ${x.shifts} 次`;
  const good = f && f.cls < 0.01 && f.maxMid <= 15 && f.shifts === 0;
  const d = el("div", "verdict " + (good ? "good" : "bad"));
  d.innerHTML = `自动结论（终态误差 / 加载途中最大误差 / CLS / 资源位移滚动次数）<br>` +
    `🔴 naive：<b>${fmt(n)}</b><br>` +
    `🟢 fixed：<b>${f ? fmt(f) : "本场景无 fixed 列"}</b>`;
  return d;
}

function render(sc) {
  const main = document.getElementById("main");
  main.innerHTML = "";
  const panel = el("div", "panel active");
  panel.appendChild(verdict(sc));

  const cols = el("div", "cols");
  for (const variant of ["naive", "fixed"]) {
    const item = sc.variants[variant];
    if (!item) continue;
    const col = el("div", "col " + variant);
    col.appendChild(el("h3", null,
      (variant === "naive" ? "🔴 " : "🟢 ") + PAYLOAD.variantLabels[variant]));
    col.appendChild(cardsHtml(item.cards));
    cols.appendChild(col);
  }
  panel.appendChild(cols);

  panel.appendChild(el("h2", null, "资源请求顺序（按完成时间；黄=晚到字体，蓝=懒加载 zoom）"));
  const rcols = el("div", "cols");
  for (const variant of ["naive", "fixed"]) {
    const item = sc.variants[variant];
    if (!item) continue;
    const col = el("div", "col " + variant);
    col.appendChild(resourcesTable(item.data));
    rcols.appendChild(col);
  }
  panel.appendChild(rcols);

  panel.appendChild(el("h2", null, "锚点时间线：视口误差（红，应为 0）与文档参考位置（蓝）"));
  const tcols = el("div", "cols");
  for (const variant of ["naive", "fixed"]) {
    const item = sc.variants[variant];
    if (!item) continue;
    const col = el("div", "col " + variant);
    const cv = document.createElement("canvas");
    col.appendChild(cv);
    col.appendChild(el("div", "legend",
      "<b style='color:#b43c28'>红线 targetTop</b>：figure 顶边视口误差；" +
      "<b style='color:#c98a2b'>橙线 capTop</b>：图注（可见锚点）视口位置；" +
      "<b style='color:#345d9d'>蓝线 targetDocY</b>：锚点文档绝对位置"));
    tcols.appendChild(col);
    requestAnimationFrame(() => drawTimeline(cv, item.data));
  }
  panel.appendChild(tcols);

  panel.appendChild(el("h2", null, "滚动事件流（区分用户滚动与资源引起的位移）"));
  const scols = el("div", "cols");
  for (const variant of ["naive", "fixed"]) {
    const item = sc.variants[variant];
    if (!item) continue;
    const col = el("div", "col " + variant);
    col.appendChild(scrollLog(item.data));
    scols.appendChild(col);
  }
  panel.appendChild(scols);

  panel.appendChild(el("h2", null, "同帧截图对照"));
  const shots = el("div", "shots");
  const names = new Set();
  ["naive", "fixed"].forEach(v => (sc.variants[v]?.shots || [])
    .forEach(s => names.add(s.name)));
  for (const name of names) {
    shots.appendChild(el("div", "shot-row-title", name));
    for (const variant of ["naive", "fixed"]) {
      const s = (sc.variants[variant]?.shots || []).find(x => x.name === name);
      if (!s) continue;
      const fig = el("figure", "shot");
      const img = document.createElement("img");
      img.src = s.uri; fig.appendChild(img);
      fig.appendChild(el("figcaption", null,
        PAYLOAD.variantLabels[variant] + " · " + s.name));
      shots.appendChild(fig);
    }
  }
  panel.appendChild(shots);
  main.appendChild(panel);
}

const tabs = document.getElementById("tabs");
PAYLOAD.scenarios.forEach((sc, i) => {
  const b = el("button", i === 0 ? "active" : "", PAYLOAD.titles[sc.key]);
  b.onclick = () => {
    tabs.querySelectorAll("button").forEach(x => x.classList.remove("active"));
    b.classList.add("active");
    render(sc);
  };
  tabs.appendChild(b);
});
render(PAYLOAD.scenarios[0]);
</script>
</body>
</html>
"""

if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("用法：python3 -I tools/report.py <run 目录>", file=sys.stderr)
        raise SystemExit(1)
    p = build_report(Path(sys.argv[1]).resolve())
    print(p)
