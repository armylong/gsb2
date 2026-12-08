#!/usr/bin/env python3
"""生成公告页用的本地测试字体（可复测，不依赖外网）。

做法：
1. 从 macOS 系统字体里子集化出两个极小的 woff2：
   - notice-en.woff2  只含英文标题用到的字符（源自 Georgia）
   - notice-zh.woff2  只含中文标题用到的字符（源自 Hiragino Sans GB）
2. 故意把字体的 hhea/OS2 行高指标放大（模拟真实世界里"标题字体行框比
   系统回退字体高很多"的 Web 字体），这样在未处理模式下，字体换上的瞬间
   会把发布时间和按钮往下顶，便于复现和测量位移。
3. 把放大后的真实指标写成 src/styles/generated/en-fallback.css 和
   zh-fallback.css：用 local() 系统字体 + ascent/descent/line-gap-override
   做出"度量匹配的回退字体"，处理模式下换字体时行框高度不变。

用法：python3 scripts/make-fonts.py   （需要 pip install fonttools brotli）
"""
import json
import os

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONT_OUT = os.path.join(ROOT, "public", "fonts")
CSS_OUT = os.path.join(ROOT, "src", "styles", "generated")

# 与 src/i18n.js 中的标题保持一致（子集只留标题字符，正文走系统字体）
EN_TITLE = "Temporary Closure Notice"
ZH_TITLE = "市公共图书馆临时闭馆通知"

# (源字体, fontNumber, 子集字符, 输出名, 放大后的 ascent/em, descent/em)
JOBS = [
    {
        "src": "/System/Library/Fonts/Supplemental/Georgia.ttf",
        "font_number": 0,
        "text": EN_TITLE,
        "out": "notice-en.woff2",
        "family": "NoticeEn",
        "fallback_family": "NoticeEnFallback",
        "fallback_local": ["Georgia", "Times New Roman", "serif"],
        "ascent_em": 1.50,
        "descent_em": 0.50,
        "css": "en-fallback.css",
    },
    {
        "src": "/System/Library/Fonts/Hiragino Sans GB.ttc",
        "font_number": 0,
        "text": ZH_TITLE,
        "out": "notice-zh.woff2",
        "family": "NoticeZh",
        "fallback_family": "NoticeZhFallback",
        # Chrome 的 local() 匹配 PostScript 名，不是显示名
        "fallback_local": ["PingFangSC-Regular", "HiraginoSansGB-W3", "Microsoft YaHei", "sans-serif"],
        "ascent_em": 2.60,
        "descent_em": 0.90,
        "css": "zh-fallback.css",
    },
]


def build(job):
    out_path = os.path.join(FONT_OUT, job["out"])
    opts = subset.Options()
    opts.flavor = "woff2"
    opts.desubroutinize = True
    try:
        font = subset.load_font(job["src"], opts)
    except subset.ttLib.TTLibFileIsCollectionError:
        font = TTFont(job["src"], fontNumber=job["font_number"])
    sub = subset.Subsetter(opts)
    sub.populate(text=job["text"])
    sub.subset(font)

    upem = font["head"].unitsPerEm
    ascent = round(job["ascent_em"] * upem)
    descent = -round(job["descent_em"] * upem)

    # 放大行高指标：hhea + OS/2 三处都改，保证各浏览器按 normal 行高计算一致
    hhea = font["hhea"]
    hhea.ascent = ascent
    hhea.descent = descent
    hhea.lineGap = 0
    os2 = font["OS/2"]
    os2.sTypoAscender = ascent
    os2.sTypoDescender = descent
    os2.sTypoLineGap = 0
    os2.usWinAscent = ascent
    os2.usWinDescent = -descent
    # 让 USE_TYPO_METRICS 不干扰（保持各浏览器走 hhea）
    os2.fsSelection &= ~0x80

    font.save(out_path)

    ascent_pct = round(ascent / upem * 1000) / 10
    descent_pct = round(-descent / upem * 1000) / 10
    locals_ = ", ".join(f"local('{name}')" for name in job["fallback_local"][:-1])
    css = (
        f"/* 由 scripts/make-fonts.py 生成，请勿手改。"
        f"指标来自 {job['out']}（ascent {ascent_pct}% / descent {descent_pct}%） */\n"
        f"@font-face {{\n"
        f"  font-family: '{job['fallback_family']}';\n"
        f"  src: {locals_};\n"
        f"  ascent-override: {ascent_pct}%;\n"
        f"  descent-override: {descent_pct}%;\n"
        f"  line-gap-override: 0%;\n"
        f"}}\n"
    )
    css_path = os.path.join(CSS_OUT, job["css"])
    with open(css_path, "w") as f:
        f.write(css)

    size = os.path.getsize(out_path)
    print(f"{job['out']}: {size} bytes, upem={upem}, "
          f"ascent={ascent_pct}%, descent={descent_pct}% -> {css_path}")
    return {
        "file": job["out"],
        "bytes": size,
        "family": job["family"],
        "fallbackFamily": job["fallback_family"],
        "ascentPct": ascent_pct,
        "descentPct": descent_pct,
    }


def main():
    os.makedirs(FONT_OUT, exist_ok=True)
    os.makedirs(CSS_OUT, exist_ok=True)
    metrics = [build(job) for job in JOBS]
    with open(os.path.join(CSS_OUT, "metrics.json"), "w") as f:
        json.dump(metrics, f, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
