#!/usr/bin/env python3
"""
构建印刷专用字体 print/fonts/checksheet-print.woff2（子集化，本地、可复现）。

思路：
  1. 扫描本项目中会进入印刷纸面的文本文件，收集全部用字；
  2. 取开源 OFL 字体 Noto Sans SC（可变字重）的 Regular 实例；
  3. 用 fontTools 子集化并压缩为 WOFF2，只保留实际用到的字形。

源字体不进仓库（放在 tmp/fontbuild/，该目录已被 .gitignore 的 tmp/ 忽略）。
首次准备源字体：
  mkdir -p tmp/fontbuild
  curl -L -o tmp/fontbuild/NotoSansSC-Regular.ttf \
    https://github.com/google/fonts/raw/main/ofl/notosanssc/NotoSansSC%5Bwght%5D.ttf
  python3 -m venv tmp/fontenv
  tmp/fontenv/bin/pip install fonttools brotli
  tmp/fontenv/bin/python tools/build-print-font.py
"""
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SRC = REPO / "tmp" / "fontbuild" / "NotoSansSC-Regular.ttf"
OUT = REPO / "print" / "fonts" / "checksheet-print.woff2"

SCAN_GLOBS = [
    "index.html",
    "assets/*.js",
    "assets/*.css",
    "print/*.js",
    "print/*.css",
]

# 无论扫描结果如何都保留的字符：ASCII 可见字符 + 常用排版符号
EXTRA = "".join(chr(c) for c in range(0x20, 0x7F)) + "±≤≥℃φ°Ω·—…✓□☑×→"


def collect_charset():
    chars = set(EXTRA)
    files = []
    for pattern in SCAN_GLOBS:
        files.extend(sorted(REPO.glob(pattern)))
    for path in files:
        try:
            text = path.read_text(encoding="utf-8")
        except OSError:
            continue
        chars.update(text)
    return "".join(sorted(chars)), files


def main():
    if not SRC.exists():
        print(f"[build-font] 缺少源字体 {SRC}", file=sys.stderr)
        print(__doc__, file=sys.stderr)
        return 2

    charset, files = collect_charset()
    print(f"[build-font] 扫描 {len(files)} 个文本文件，收集 {len(charset)} 个字符")

    from fontTools.ttLib import TTFont
    from fontTools.subset import Subsetter, Options

    font = TTFont(str(SRC))
    if "fvar" in font:
        from fontTools.varLib.instancer import instantiateVariableFont
        instantiateVariableFont(font, {"wght": 400}, inplace=True)
        print("[build-font] 已实例化可变字体 wght=400 (Regular)")

    options = Options()
    options.flavor = "woff2"
    options.desubroutinize = True
    options.name_IDs = ["*"]
    options.notdef_outline = True
    options.recalc_bounds = True

    subsetter = Subsetter(options=options)
    subsetter.populate(text=charset)
    subsetter.subset(font)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    font.save(str(OUT))

    size = OUT.stat().st_size
    check = TTFont(str(OUT))
    cmap = check.getBestCmap()
    missing = [ch for ch in "设备校对单核对已待JC-060✓±≤℃" if ord(ch) not in cmap]
    print(f"[build-font] 输出 {OUT.relative_to(REPO)} ({size/1024:.1f} KiB)")
    print(f"[build-font] 子集字形数 {len(check.getGlyphOrder())}；关键字符缺失: {missing or '无'}")
    if missing:
        return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
