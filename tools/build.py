#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build.py —— 样图锚点复核演示的一次性构建脚本（仅标准库 + PIL）。

产物输出到 dist/：
  dist/
    common/            两个产物共用的探针、懒加载放大模块、基础样式
    assets/            慢图 PNG（高度各不相同）+ 晚到字体 anchor-serif.ttf
    delays.json        本地服务器按 URL 后缀注入的延迟（秒）
    naive/index.html   产物 A：原生锚点，无图尺寸占位，复现资源到达后的跑偏
    fixed/index.html   产物 B：尺寸占位 + 资源驱动的锚点修正 + 手动历史位置

运行：python3 tools/build.py
"""
from __future__ import annotations

import json
import math
import shutil
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "src"
DIST = ROOT / "dist"

FONT_SRC = Path("/System/Library/Fonts/Supplemental/Georgia.ttf")
# 每张图的自然宽高（px）与服务器延迟（秒）。naive 版 <img> 不写宽高，
# 图到达前按 0 高度排版；fixed 版用同样的宽高做占位。
FIGURES = [
    dict(id="fig-1", title="卷草纹门楣花板",            w=960,  h=420,  delay=1.2),
    dict(id="fig-2", title="透雕灵芝纹雀替",            w=960,  h=640,  delay=2.4),
    dict(id="fig-3", title="回纹边框与锦地",            w=960,  h=360,  delay=0.8),
    dict(id="fig-4", title="博古纹隔扇花心",            w=960,  h=760,  delay=3.2),
    dict(id="fig-5", title="瑞兽纹撑栱（深链目标）",     w=960,  h=560,  delay=4.5),
    dict(id="fig-6", title="暗八仙纹束腰",              w=960,  h=480,  delay=5.8),
]
FONT_DELAY = 3.5      # 晚到字体延迟（秒）
ZOOM_DELAY = 0.9      # 懒加载放大模块延迟（秒）

SECTIONS = [
    {
        "id": "sec-1",
        "h2": "一、门楣卷草：连续纹样的起承转合",
        "fig": "fig-1",
        "paras": [
            "徽州木雕的门楣花板通常横贯整间厅堂，卷草纹以一条 S 形主蔓串联花叶，"
            "纹样在视觉上不断重复却暗藏疏密变化。复核时应先确认图 1 中主蔓的三个"
            "起峰位置是否与正文标注的比例一致，再核对边缘处的收头做法。",
            "由于花板在扫描时被分成左右两段，样图被拼接为一幅宽幅长图。它在页面"
            "中的占位高度明显高于普通插图，是后续锚点计算中最容易产生累计偏差的"
            "一类资源：图未到达时浏览器只知道一个零高度的 <img>。",
            "传统做法是在雕成后再髹桐油，木纹肌理随光线变化。本页把它作为第一张"
            "图例，也用来观察首屏之后第一张慢图到达时，已经定位好的滚动位置如何"
            "被整体推离原来的参考行。",
        ],
    },
    {
        "id": "sec-2",
        "h2": "二、雀替透雕：纵深与留底的比例",
        "fig": "fig-2",
        "paras": [
            "雀替位于梁柱交接处，透雕灵芝纹要求在一块薄板上分出三到四个纵深层次。"
            "图 2 特意保留了较高的自然尺寸，放大后才能看清刀路的叠压关系，因此它"
            "既是放大浏览模块的主要服务对象，也是一张加载较慢的高图。",
            "留底面积与纹样面积的比例，地方匠帮通常控制在四六之间。复核样图时可"
            "借助放大模块逐片核对，但普通的目录跳转不应该提前加载这段放大代码——"
            "它只在用户真正点开某一幅图时才按需请求。",
            "雀替两端的卷云收头与梁身的卷草纹存在呼应关系，读图时建议把图 1 与"
            "图 2 上下对照。两次跳转之间浏览器会在历史记录里保存各自的位置，后退"
            "时应当回到离开该图时的那一行，而不是重新跳到图顶。",
        ],
    },
    {
        "id": "sec-3",
        "h2": "三、回纹锦地：几何边框的模数",
        "fig": "fig-3",
        "paras": [
            "回纹由连续的直角折线构成，常作为边框或锦地使用。图 3 是本页唯一的"
            "横幅矮图，加载也最快，用来和后面的高图形成资源到达时间上的参差。",
            "几何纹样的复核重点是模数：单个回纹单元的宽高比、单元之间的搭接余量"
            "以及四角 45 度拼缝处是否错齿。矮图对版面高度的贡献小，但它出现在"
            "两幅高图之间，仍然会改变后续图注的绝对位置。",
            "锦地纹在髹漆后常被上层浮雕的阴影盖住大半，因此样图保留了未上漆的"
            "白坯状态。白坯扫描件反光少、边缘锐，适合作为字体替换前后文字回流的"
            "对照背景——注意观察图注与正文在晚到字体生效瞬间的行高变化。",
        ],
    },
    {
        "id": "sec-4",
        "h2": "四、隔扇花心：博古纹的层次编排",
        "fig": "fig-4",
        "paras": [
            "隔扇花心是整扇门窗的视觉中心，博古纹把鼎炉、书卷、宝瓶组织在同一"
            "构图里。图 4 是本页最高的一幅样图，也是延迟仅次于深链目标的资源，"
            "它的到达会把其下方所有锚点整体向下推一大截。",
            "层次编排遵循“远虚近实”：靠后的瓶炉用浅浮雕，前景的飘带用深浮雕。"
            "样图复核需要在放大状态下数清层次，但目录直达只需要把图顶对齐到"
            "视口参考线，两件事应当解耦。",
            "花心四周的榫卯边框在图中没有完全收进画面，裁剪线距纹样约留一个"
            "模数的空白。撰写说明时，这段空白被换算成图注上方的外边距；如果图"
            "没有预设尺寸，这条边距在慢网下会先塌缩、后撑开。",
        ],
    },
    {
        "id": "sec-5",
        "h2": "五、撑栱瑞兽：深链复核的目标页",
        "fig": "fig-5",
        "paras": [
            "撑栱上的瑞兽纹承担结构与装饰双重职能，图 5 是本演示的深链目标："
            "外部地址与目录都可以用 #fig-5 直接到达。它自身延迟 4.5 秒，上方又"
            "压着四张慢图，是观察“先落对行、随后跑偏”的关键图例。",
            "原生锚点跳转发生在 HTML 解析完成的瞬间，此时所有图都是零高度，"
            "浏览器依据当时的布局把图 5 顶端滚到视口顶部；随后图 1 至图 4 陆续"
            "到达、晚到字体在第 3.5 秒替换正文，目标一次次被推离参考线。",
            "修正版并不改变这些资源的加载顺序，而是在每次布局变化后重新计算"
            "目标与视口参考线之间的偏差并补偿滚动；一旦检测到用户主动滚动或"
            "按键，补偿立即永久停止，避免和用户抢夺滚动条。",
        ],
    },
    {
        "id": "sec-6",
        "h2": "六、束腰暗八仙：收梢纹样的节奏",
        "fig": "fig-6",
        "paras": [
            "束腰位于家具上下枨之间，暗八仙纹以八件法器代指八仙人物。图 6 是"
            "全页最后、也最慢的一张图（延迟 5.8 秒），用来确认资源在跳转之后"
            "很久才到达时，两个产物各自的最终落点。",
            "收梢纹样的节奏比门楣处更密，法器之间以绶带相连。复核报告需要回答"
            "三个问题：图像请求实际按什么顺序完成、每一次到达造成了多少布局"
            "位移、最终锚点相对参考线误差多少像素。",
            "本页所有测量由内置探针自动完成并在实测报告中按时间线列出。报告还会"
            "把滚轮、触摸、键盘引发的滚动标记为“用户滚动”，与资源引发的位移"
            "分开统计，二者在修正版中的待遇完全不同：前者锁定，后者补偿。",
        ],
    },
]

INTRO_PARAS = [
    "本篇是“样图锚点复核”的演示说明：同一篇包含六幅图例的长文，分别用一个朴素"
    "产物（naive）和一个修正产物（fixed）构建，配合可注入延迟的本地静态服务器，"
    "在真实浏览器里复现并测量慢图、晚到字体对锚点定位的影响。",
    "目录中的每一条都指向对应图例，也可以从外部地址直接携带 #fig-5 这样的片段"
    "直达。首屏样式只负责把正文排好；图例的放大浏览代码是独立的 zoom 模块，普通"
    "跳转不会发起它的请求，只有点击图例时才按需加载。",
    "为了让问题稳定复现，服务器对每幅图、对正文字体和 zoom 模块都配置了不同的"
    "人工延迟。探针会在内容就绪前后分别采样锚点的视口位置与文档参考位置，两条"
    "数据一起看，才能区分“参考线本身变了”与“滚动位置被推走了”。",
]


# --------------------------------------------------------------------------- #
# 资源生成
# --------------------------------------------------------------------------- #
def make_figure_image(fig: dict, idx: int, out: Path) -> None:
    w, h = fig["w"], fig["h"]
    img = Image.new("RGB", (w, h), (238, 228, 210))
    d = ImageDraw.Draw(img)

    # 暖色竖向渐变底，模拟旧木色
    top = (214, 184, 142)
    bot = (150, 108, 66)
    for y in range(h):
        t = y / max(h - 1, 1)
        d.line([(0, y), (w, y)], fill=tuple(
            int(top[c] + (bot[c] - top[c]) * t) for c in range(3)
        ))

    # 模数网格 + 同心卷草，六幅图用不同相位以示区分
    cell = 80
    for x in range(0, w, cell):
        d.line([(x, 0), (x, h)], fill=(120, 84, 48), width=1)
    for y in range(0, h, cell):
        d.line([(0, y), (w, y)], fill=(120, 84, 48), width=1)

    cx, cy = w // 2, h // 2
    for k in range(6):
        r = 60 + k * 34
        bbox = [cx - r, cy - r, cx + r, cy + r]
        start = (idx * 23 + k * 31) % 360
        d.arc(bbox, start=start, end=start + 270, fill=(82, 52, 28), width=5)
    for k in range(12):
        ang = 2 * math.pi * k / 12 + idx * 0.4
        rx = cx + int(math.cos(ang) * (min(w, h) // 2 - 70))
        ry = cy + int(math.sin(ang) * (min(w, h) // 2 - 70))
        d.ellipse([rx - 14, ry - 14, rx + 14, ry + 14],
                  outline=(70, 44, 24), width=4)

    # 图号与标题（用系统中文字体，找不到就退回默认位图字体）
    label = f"图 {idx} · {fig['title']}  ({w}×{h})"
    font = None
    for fp in (
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/STHeiti Light.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
    ):
        if Path(fp).exists():
            try:
                font = ImageFont.truetype(fp, 34)
                break
            except OSError:
                continue
    d.rectangle([24, 24, 24 + 11 * len(label), 78], fill=(238, 228, 210))
    d.text((34, 30), label, fill=(60, 38, 20), font=font)
    img.save(out, "PNG", optimize=True)


def build_assets() -> None:
    assets = DIST / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    for i, fig in enumerate(FIGURES, start=1):
        make_figure_image(fig, i, assets / f"{fig['id']}.png")
    if not FONT_SRC.exists():
        raise SystemExit(f"缺少字体文件：{FONT_SRC}")
    shutil.copyfile(FONT_SRC, assets / "anchor-serif.ttf")

    delays = {f"assets/{f['id']}.png": f["delay"] for f in FIGURES}
    delays["assets/anchor-serif.ttf"] = FONT_DELAY
    delays["common/zoom.js"] = ZOOM_DELAY
    (DIST / "delays.json").write_text(
        json.dumps(delays, ensure_ascii=False, indent=2), encoding="utf-8"
    )


# --------------------------------------------------------------------------- #
# 静态文件
# --------------------------------------------------------------------------- #
BASE_CSS = """/* base.css —— 两个产物共享的排版骨架（首屏关键样式，随 <link> 立即生效） */
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: #f6f2ea;
  color: #2b2118;
  line-height: 1.85;
  /* 晚到字体生效前先用系统衬线兜底，字体度量不同会产生可见回流 */
  font-family: "Anchor Serif", "Songti SC", "Times New Roman", serif;
}
.layout {
  display: grid;
  grid-template-columns: 240px minmax(0, 760px);
  gap: 48px;
  max-width: 1120px;
  margin: 0 auto;
  padding: 40px 24px 160px;
}
.toc {
  position: sticky;
  top: 24px;
  align-self: start;
  background: #fffaf1;
  border: 1px solid #e0d4c0;
  border-radius: 10px;
  padding: 16px 18px;
  font-size: 14px;
}
.toc h2 { margin: 0 0 10px; font-size: 15px; }
.toc ol { margin: 0; padding-left: 20px; }
.toc li { margin: 6px 0; }
.toc a { color: #7a4a22; text-decoration: none; }
.toc a:hover { text-decoration: underline; }
article h1 { font-size: 30px; line-height: 1.35; margin: 0 0 18px; }
article h2 { font-size: 22px; margin: 44px 0 14px; }
article p { margin: 0 0 18px; text-align: justify; }
figure { margin: 28px 0; background: #fffaf1; border: 1px solid #e0d4c0;
         border-radius: 10px; padding: 14px; }
figure img { display: block; width: 100%; cursor: zoom-in; border-radius: 6px; }
figcaption { margin-top: 10px; font-size: 14px; color: #6b5844; }
.badge { display: inline-block; font-size: 12px; padding: 1px 8px; border-radius: 999px;
         background: #efe2cf; color: #7a4a22; margin-left: 8px; vertical-align: middle; }
.note { background: #fff7e6; border: 1px solid #ecd9b6; border-radius: 8px;
        padding: 12px 16px; font-size: 14px; }
@media (max-width: 900px) {
  .layout { grid-template-columns: minmax(0, 1fr); }
  .toc { position: static; }
}
"""

NAIVE_CSS = """/* naive/style.css —— 朴素产物：刻意不做尺寸占位，依赖浏览器原生锚点 */
/* 默认关闭滚动锚定（overflow-anchor: none），复现“没有任何补救”的经典跑偏；
   访问 ?sa=1 可重新打开浏览器内置 scroll anchoring，对照其兜底边界。 */
html.oa-off,
html.oa-off body,
html.oa-off .layout,
html.oa-off article,
html.oa-off section,
html.oa-off figure,
html.oa-off figcaption,
html.oa-off p,
html.oa-off h1,
html.oa-off h2,
html.oa-off img { overflow-anchor: none; }
/* 图未到达前没有任何高度提示，<img> 以 0 高度参与排版 */
figure img { background: transparent; }
"""

FIXED_CSS = """/* fixed/style.css —— 修正产物：资源到达前就把最终尺寸的位置预留好 */
@font-face {
  font-family: "Anchor Serif";
  src: url("../assets/anchor-serif.ttf") format("truetype");
  font-display: swap;
  /* 用兜底字体的度量先排，晚到字体生效时行宽行高几乎不变 */
  size-adjust: 98%;
  ascent-override: 92%;
  descent-override: 24%;
  line-gap-override: 6%;
}
figure { position: relative; overflow: hidden; }
/* 与图片自然宽高一致的占位盒，慢图到达前由它独自决定 figure 高度 */
figure .ph {
  width: 100%;
  background: linear-gradient(100deg, #efe4d0 30%, #f8f1e3 50%, #efe4d0 70%);
  background-size: 200% 100%;
  animation: ph-shimmer 1.4s linear infinite;
  border-radius: 6px;
}
@keyframes ph-shimmer {
  from { background-position: 200% 0; }
  to   { background-position: -200% 0; }
}
figure .ph-tag {
  position: absolute; top: 10px; left: 24px;
  font-size: 12px; color: #8a6a44; background: rgba(255, 250, 241, .85);
  padding: 2px 8px; border-radius: 999px;
}
/* 未加载：img 绝对覆盖在占位盒上（inset 与 figure padding 对齐），不占流高。
   用 .ph ~ img 提高特异性，盖过 base.css 中的 figure img 规则。 */
figure .ph ~ img {
  position: absolute; top: 14px; left: 14px;
  width: calc(100% - 28px); height: auto;
}
/* 已加载：隐藏占位，img 回到正常流，高度与此前占位完全一致，无位移 */
figure.is-loaded .ph, figure.is-loaded .ph-tag { display: none; }
figure.is-loaded img {
  position: static; inset: auto; width: 100%;
}
.anchor-line {
  position: fixed; left: 0; right: 0; top: 0; z-index: 5;
  height: 0; border-top: 2px dashed rgba(180, 60, 40, .55);
  pointer-events: none;
}
.anchor-line span {
  position: absolute; right: 12px; top: 2px;
  font: 12px/1.4 system-ui; color: #b43c28;
  background: rgba(255, 250, 241, .9); padding: 0 6px; border-radius: 4px;
}
"""

FONT_FACE = """@font-face {
  font-family: "Anchor Serif";
  src: url("../assets/anchor-serif.ttf") format("truetype");
  font-display: swap;
}
"""

PROBE_JS = """/* probe.js —— 两个产物共享的测量探针。
   记录：资源请求/完成顺序、布局位移、滚动成因分类、锚点视口误差与文档参考位置。
   测量数据挂在 window.__PROBE__，并向控制台逐条打点。 */
(function () {
  var t0 = performance.now();
  var now = function () { return Math.round(performance.now() - t0); };
  var resources = [];
  var shifts = [];
  var scrolls = [];
  var samples = [];
  var marks = [];
  var lastInput = -1e9;
  var programUntil = 0;
  var anchorId = (location.hash || "").replace("#", "") ||
      new URLSearchParams(location.search).get("target") || "";
  var clsValue = 0, clsEntries = 0;

  function labelOf(u) {
    try { return new URL(u, location.href).pathname.split("/").filter(Boolean).pop(); }
    catch (e) { return String(u); }
  }
  function emit(line) { try { console.log("[probe] " + line); } catch (e) {} }
  function mark(type, detail) {
    var m = { t: now(), type: type, detail: detail || {} };
    marks.push(m); emit(type + " " + JSON.stringify(m.detail));
  }

  // ---- 资源顺序：PerformanceObserver 覆盖晚注册之前的 entry ----
  function recordEntry(en) {
    var name = labelOf(en.name);
    if (/\\.(png|ttf|js|css)(\\?|$)/.test(en.name) === false) return;
    resources.push({
      name: name,
      initiator: en.initiatorType,
      start: Math.round(en.startTime),
      dur: Math.round(en.duration),
      end: Math.round(en.startTime + en.duration),
      transfer: en.transferSize || 0
    });
  }
  if (window.PerformanceObserver) {
    try {
      new PerformanceObserver(function (list) {
        list.getEntries().forEach(recordEntry);
      }).observe({ entryTypes: ["resource"] });
    } catch (e) {}
  }
  document.addEventListener("DOMContentLoaded", function () {
    performance.getEntriesByType("resource").forEach(recordEntry);
    mark("dom-content-loaded");
  });
  window.addEventListener("load", function () { mark("window-load"); });

  // ---- 布局位移（CLS 明细） ----
  if (window.PerformanceObserver) {
    try {
      new PerformanceObserver(function (list) {
        list.getEntries().forEach(function (en) {
          if (!en.hadRecentInput) {
            clsValue += en.value; clsEntries += 1;
            shifts.push({ t: now(), value: Number(en.value.toFixed(5)),
              sources: (en.sources || []).map(function (s) {
                return s.node && (s.node.id || s.node.nodeName);
              }).slice(0, 3)
            });
          }
        });
      }).observe({ type: "layout-shift", buffered: true });
    } catch (e) {}
  }

  // ---- 字体到达时刻 ----
  if (document.fonts && document.fonts.addEventListener) {
    document.fonts.addEventListener("loadingdone", function (ev) {
      mark("font-loadingdone", { faces: (ev.fontfaces || []).map(function (f) {
        return f.family + " " + f.status;
      }) });
    });
  }

  // ---- 图片 load/error 时刻（补足资源时序的语义） ----
  document.addEventListener("load", function (ev) {
    if (ev.target && ev.target.tagName === "IMG") {
      mark("img-load", { id: ev.target.id || labelOf(ev.target.currentSrc) });
    }
  }, true);

  // ---- 滚动成因分类 ----
  ["wheel", "touchstart", "keydown", "pointerdown"].forEach(function (ev) {
    window.addEventListener(ev, function () { lastInput = now(); },
      { passive: true, capture: true });
  });
  var origScrollTo = window.scrollTo.bind(window);
  var origScrollBy = window.scrollBy.bind(window);
  window.__PROBE_SCROLL__ = function (kind) { programUntil = now() + 300; mark(kind); };
  window.scrollTo = function () {
    programUntil = now() + 300; return origScrollTo.apply(window, arguments);
  };
  window.scrollBy = function () {
    programUntil = now() + 300; return origScrollBy.apply(window, arguments);
  };
  var lastY = window.scrollY;
  window.addEventListener("scroll", function () {
    var y = window.scrollY, ts = now();
    var cause;
    if (Math.abs(y - lastY) < 0.5) { lastY = y; return; }
    if (ts - lastInput < 250) cause = "user";
    else if (ts <= programUntil) cause = "program";
    else cause = "resource-shift";
    scrolls.push({ t: ts, y: Math.round(y), dy: Math.round(y - lastY), cause: cause });
    lastY = y;
  }, { passive: true });

  // ---- 锚点采样：视口误差 + 文档参考位置（两条数据分开量） ----
  // capTop：图注（用户可见的锚点文字）相对视口的位置；
  // 目标图在加载前是 0 高度，仅看 figure 顶边会掩盖真实的可见跑偏量。
  function sample(stage) {
    var el = anchorId ? document.getElementById(anchorId) : null;
    var r = el ? el.getBoundingClientRect() : null;
    var cap = el ? el.querySelector("figcaption") : null;
    var cr = cap ? cap.getBoundingClientRect() : null;
    var s = {
      t: now(),
      stage: stage || "",
      scrollY: Math.round(window.scrollY),
      docHeight: Math.round(document.documentElement.getBoundingClientRect().height),
      targetTop: r ? Math.round(r.top) : null,      // 锚点相对视口参考线（顶边）的误差
      targetDocY: r ? Math.round(r.top + window.scrollY) : null,
      capTop: cr ? Math.round(cr.top) : null,       // 可见锚点（图注）的视口位置
      capDocY: cr ? Math.round(cr.top + window.scrollY) : null
    };
    samples.push(s);
    return s;
  }
  var autoTimer = setInterval(function () {
    if (now() > 8500) { clearInterval(autoTimer); return; }
    sample("auto");
  }, 500);
  // 供修正版标记“场景窗口边界”：该时刻之前的样本不计入加载途中误差
  // （主动跳转前的初始落点、历史后退前的上一个页面状态）。
  // 下一帧再记录，确保提交滚动（scrollTo）之后的位置才进入统计窗口。
  window.__PROBE_BOUNDARY__ = function (label) {
    requestAnimationFrame(function () {
      marks.push({ t: now(), type: "sample-boundary", detail: { label: label } });
    });
  };

  window.__PROBE__ = {
    sample: sample, mark: mark,
    getData: function () {
      performance.getEntriesByType("resource").forEach(function (en) {
        if (resources.some(function (r) {
          return r.name === labelOf(en.name);
        })) return;
        recordEntry(en);
      });
      sample("final");
      return {
        url: location.pathname + location.search + location.hash,
        anchorId: anchorId,
        cls: Number(clsValue.toFixed(5)),
        clsEntries: clsEntries,
        resources: resources.sort(function (a, b) { return a.end - b.end; }),
        shifts: shifts,
        scrolls: scrolls,
        samples: samples,
        marks: marks
      };
    }
  };
  mark("probe-installed", { anchor: anchorId });
})();
"""

ZOOM_JS = """/* zoom.js —— 图例放大浏览模块。
   刻意独立于首屏：只有用户点击某幅图例时才动态加载本文件（服务器另加 0.9s 延迟）。
   模块在首次点击之后才到达，因此加载完成后主动打开用户刚才点的那幅图。 */
(function () {
  var overlay = document.createElement("div");
  overlay.style.cssText =
    "position:fixed;inset:0;background:rgba(20,14,8,.78);z-index:50;" +
    "display:none;align-items:center;justify-content:center;cursor:zoom-out;";
  var big = document.createElement("img");
  big.style.cssText = "max-width:92vw;max-height:88vh;border-radius:8px;" +
    "box-shadow:0 12px 48px rgba(0,0,0,.5);";
  overlay.appendChild(big);
  document.body.appendChild(overlay);
  function open(src) {
    big.src = src;
    overlay.style.display = "flex";
    if (window.__PROBE__) window.__PROBE__.mark("zoom-open", { src: src.split("/").pop() });
  }
  overlay.addEventListener("click", function () {
    overlay.style.display = "none";
    if (window.__PROBE__) window.__PROBE__.mark("zoom-close");
  });
  document.addEventListener("click", function (ev) {
    var img = ev.target.closest && ev.target.closest("figure img");
    if (img) open(img.currentSrc || img.src);
  });
  // 首次点击先触发了本模块加载；就绪后把那次点击的目标补打开
  if (window.__zoomPending) open(window.__zoomPending);
  if (window.__PROBE__) window.__PROBE__.mark("zoom-module-ready");
})();
"""


def figure_html(fig: dict, idx: int, variant: str) -> str:
    cap = f"图 {idx}　{fig['title']}（自然尺寸 {fig['w']}×{fig['h']}，" \
          f"服务器延迟 {fig['delay']}s）"
    if variant == "naive":
        # 无宽高、无占位：图到达前以 0 高度排版
        return (
            f'<figure id="{fig["id"]}">\n'
            f'  <img src="../assets/{fig["id"]}.png" alt="{fig["title"]}" data-zoom>\n'
            f"  <figcaption>{cap}</figcaption>\n"
            f"</figure>"
        )
    # fixed：aspect-ratio 占位盒，img 绝对定位，load 后切回普通流
    return (
        f'<figure id="{fig["id"]}" data-w="{fig["w"]}" data-h="{fig["h"]}">\n'
        f'  <div class="ph" style="aspect-ratio:{fig["w"]}/{fig["h"]}"></div>\n'
        f'  <span class="ph-tag">预留占位 {fig["w"]}×{fig["h"]} · 等待慢图</span>\n'
        f'  <img src="../assets/{fig["id"]}.png" alt="{fig["title"]}" data-zoom>\n'
        f"  <figcaption>{cap}</figcaption>\n"
        f"</figure>"
    )


def render_html(variant: str) -> str:
    toc = ["<ol>"]
    for i, sec in enumerate(SECTIONS, 1):
        toc.append(f'<li><a href="#{sec["fig"]}">图 {i}　{FIGURES[i-1]["title"]}</a></li>')
    toc.append("</ol>")

    body = ['<h1>徽州木雕纹样图鉴（锚点复核样稿）</h1>']
    for p in INTRO_PARAS:
        body.append(f"<p>{p}</p>")
    body.append(
        '<p class="note">深链入口：可直接访问 '
        '<code>#fig-5</code>，或用查询参数 '
        '<code>?target=fig-5</code> 模拟外部地址直达。'
        "naive 版另支持 <code>?sa=1</code> 打开浏览器内置滚动锚定做对照。</p>"
    )
    for i, sec in enumerate(SECTIONS, 1):
        body.append(f'<section id="{sec["id"]}">')
        body.append(f'<h2>{sec["h2"]}</h2>')
        for p in sec["paras"]:
            body.append(f"<p>{p}</p>")
        body.append(figure_html(FIGURES[i - 1], i, variant))
        body.append("</section>")

    extra_css = FONT_FACE if variant == "naive" else ""
    if variant == "naive":
        script = (
            "<script>\n"
            "// 朴素产物：不写任何锚点修正/历史位置逻辑，全部交给浏览器原生行为。\n"
            "if (new URLSearchParams(location.search).get('sa') !== '1') {\n"
            "  document.documentElement.classList.add('oa-off');\n"
            "}\n"
            "// 外部地址用 ?target= 直达：只做一次原生式跳转，之后资源到达不再纠正。\n"
            "(function () {\n"
            "  var q = new URLSearchParams(location.search).get('target');\n"
            "  if (!q) return;\n"
            "  function go() {\n"
            "    var el = document.getElementById(q);\n"
            "    if (el) {\n"
            "      if (window.__PROBE__) window.__PROBE__.mark('query-target-jump', { id: q });\n"
            "      el.scrollIntoView();\n"
            "    }\n"
            "  }\n"
            "  if (document.readyState === 'loading')\n"
            "    document.addEventListener('DOMContentLoaded', go); else go();\n"
            "})();\n"
            "document.addEventListener('click', function (ev) {\n"
            "  var img = ev.target.closest && ev.target.closest('figure img');\n"
            "  if (img && !window.__zoomLoaded) {\n"
            "    window.__zoomLoaded = true;\n"
            "    window.__zoomPending = img.currentSrc || img.src;\n"
            "    var s = document.createElement('script');\n"
            "    s.src = '../common/zoom.js';\n"
            "    if (window.__PROBE__) window.__PROBE__.mark('zoom-requested');\n"
            "    document.head.appendChild(s);\n"
            "  }\n"
            "});\n"
            "</script>"
        )
        anchor_line = ""
    else:
        script = (
            "<script src=\"../common/fixed-app.js\"></script>"
        )
        anchor_line = (
            '<div class="anchor-line"><span>视口参考线（目标锚点应贴住此线，'
            "误差 0px）</span></div>"
        )

    return f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{'朴素产物' if variant == 'naive' else '修正产物'} · 样图锚点复核</title>
<script src="../common/probe.js"></script>
<link rel="stylesheet" href="../common/base.css">
<style>{extra_css}</style>
<link rel="stylesheet" href="style.css">
</head>
<body>
{anchor_line}
<div class="layout">
  <nav class="toc" aria-label="图例目录">
    <h2>图例目录</h2>
    {''.join(toc)}
  </nav>
  <article>
    {''.join(body)}
  </article>
</div>
{script}
</body>
</html>
"""


def copy_static() -> None:
    common = DIST / "common"
    common.mkdir(parents=True, exist_ok=True)
    (common / "base.css").write_text(BASE_CSS, encoding="utf-8")
    (common / "probe.js").write_text(PROBE_JS, encoding="utf-8")
    (common / "zoom.js").write_text(ZOOM_JS, encoding="utf-8")

    for variant, css in (("naive", NAIVE_CSS), ("fixed", FIXED_CSS)):
        d = DIST / variant
        d.mkdir(parents=True, exist_ok=True)
        (d / "style.css").write_text(css, encoding="utf-8")
        (d / "index.html").write_text(render_html(variant), encoding="utf-8")

    # fixed-app.js 直接来自 src，保持可独立审阅
    shutil.copyfile(SRC / "fixed-app.js", common / "fixed-app.js")


def main() -> None:
    if DIST.exists():
        shutil.rmtree(DIST)
    DIST.mkdir(parents=True)
    build_assets()
    copy_static()
    print("built ->", DIST)
    for p in sorted(DIST.rglob("*")):
        if p.is_file():
            print(" ", p.relative_to(DIST), p.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
