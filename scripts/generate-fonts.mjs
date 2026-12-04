// 生成三套"可分发"的演示字体（合成字形，无版权问题）：
//   Relay Sans Demo —— 基本拉丁字母/数字/ASCII 标点，400+700 两个字重
//   Relay Math Demo —— 常用数学符号，仅 400
//   Relay Han  Demo —— 样例文本用到的汉字与全角标点（仅 BMP），仅 400
// 每套字形画法不同（方框斜杠 / 圆环 / 方框叉），页面上肉眼即可分辨当前用了哪套。
// 同时输出 public/fonts/fonts.json 清单，记录每套字体的覆盖范围，供页面说明与覆盖检查。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import opentype from 'opentype.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'public', 'fonts')
fs.mkdirSync(outDir, { recursive: true })

const samples = JSON.parse(fs.readFileSync(path.join(root, 'src', 'data', 'samples.json'), 'utf8'))

const UP_EM = 1000
const ASC = 800
const DESC = -200

// ---------- 字形画法 ----------
// 在 (x0,bottom)-(x1,top) 内画一个"笔画条"（实心矩形）
function bar(p, x0, y0, x1, y1) {
  p.moveTo(x0, y0)
  p.lineTo(x1, y0)
  p.lineTo(x1, y1)
  p.lineTo(x0, y1)
  p.close()
}
// 斜条：从 (ax,ay) 到 (bx,by)，宽度 t 的平行四边形
function diag(p, ax, ay, bx, by, t) {
  const dx = bx - ax, dy = by - ay
  const len = Math.hypot(dx, dy) || 1
  const nx = (-dy / len) * t / 2, ny = (dx / len) * t / 2
  p.moveTo(ax + nx, ay + ny)
  p.lineTo(bx + nx, by + ny)
  p.lineTo(bx - nx, by - ny)
  p.lineTo(ax - nx, ay - ny)
  p.close()
}
function ring(p, cx, cy, r, t) {
  // 外圆 + 反向内圆（挖洞）
  const k = 0.5523 * r
  p.moveTo(cx + r, cy)
  p.bezierCurveTo(cx + r, cy + k, cx + k, cy + r, cx, cy + r)
  p.bezierCurveTo(cx - k, cy + r, cx - r, cy + k, cx - r, cy)
  p.bezierCurveTo(cx - r, cy - k, cx - k, cy - r, cx, cy - r)
  p.bezierCurveTo(cx + k, cy - r, cx + r, cy - k, cx + r, cy)
  p.close()
  const r2 = r - t, k2 = 0.5523 * r2
  p.moveTo(cx + r2, cy)
  p.bezierCurveTo(cx + r2, cy - k2, cx + k2, cy - r2, cx, cy - r2)
  p.bezierCurveTo(cx - k2, cy - r2, cx - r2, cy - k2, cx - r2, cy)
  p.bezierCurveTo(cx - r2, cy + k2, cx - k2, cy + r2, cx, cy + r2)
  p.bezierCurveTo(cx + k2, cy + r2, cx + r2, cy + k2, cx + r2, cy)
  p.close()
}

// style: 'sans' 方框+斜杠 | 'math' 圆环+点 | 'han' 方框+X
function drawGlyph(style, stroke) {
  const p = new opentype.Path()
  const m = 70                      // 边距
  const top = 700, bottom = 0
  const w = style === 'han' ? UP_EM - 2 * m : 480
  const x0 = m, x1 = m + w
  if (style === 'math') {
    ring(p, UP_EM / 2, (top + bottom) / 2, 300, stroke)
    ring(p, UP_EM / 2, (top + bottom) / 2, 60, 60) // 中心实心点
  } else {
    // 外框（四条边）
    bar(p, x0, top - stroke, x1, top)
    bar(p, x0, bottom, x1, bottom + stroke)
    bar(p, x0, bottom, x0 + stroke, top)
    bar(p, x1 - stroke, bottom, x1, top)
    if (style === 'sans') {
      diag(p, x0 + stroke, bottom + stroke, x1 - stroke, top - stroke, stroke)
    } else {
      // han：X 形两斜杠
      diag(p, x0 + stroke, bottom + stroke, x1 - stroke, top - stroke, stroke * 0.8)
      diag(p, x0 + stroke, top - stroke, x1 - stroke, bottom + stroke, stroke * 0.8)
    }
  }
  return p
}

function makeFont({ family, style, weight, stroke, codepoints, advance }) {
  const glyphs = [
    new opentype.Glyph({ name: '.notdef', unicode: 0, advanceWidth: 600, path: drawGlyph('han', 60) }),
  ]
  for (const cp of codepoints) {
    const ch = String.fromCodePoint(cp)
    const isSpace = ch.trim() === ''
    glyphs.push(new opentype.Glyph({
      name: `u${cp.toString(16).toUpperCase().padStart(4, '0')}`,
      unicode: cp,
      advanceWidth: isSpace ? 300 : (typeof advance === 'function' ? advance(cp) : advance),
      path: isSpace ? new opentype.Path() : drawGlyph(style, stroke),
    }))
  }
  const font = new opentype.Font({
    familyName: family,
    styleName: weight >= 700 ? 'Bold' : 'Regular',
    unitsPerEm: UP_EM,
    ascender: ASC,
    descender: DESC,
    glyphs,
  })
  const file = `${family.replace(/\s+/g, '')}-${weight}.ttf`
  fs.writeFileSync(path.join(outDir, file), Buffer.from(font.toArrayBuffer()))
  return `/fonts/${file}`
}

// ---------- 字符集 ----------
const range = (lo, hi) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)

const MATH_CPS = [0x2211, 0x222B, 0x03C0, 0x221A, 0x00B1, 0x2264, 0x2265, 0x2260, 0x221E, 0x00D7, 0x00F7, 0x2248, 0x0394, 0x2202]

// 从样例文本提取 BMP 内的汉字与全角标点（>0xFFFF 的生僻字/表情故意不收录，用于演示缺字）
const hanSet = new Set()
for (const s of samples) {
  for (const ch of s.text) {
    const cp = ch.codePointAt(0)
    const inCjk = cp >= 0x2E80 && cp <= 0x9FFF
    const inCjkPunct = cp >= 0x3000 && cp <= 0x303F
    const inFullwidth = cp >= 0xFF00 && cp <= 0xFF65
    if (inCjk || inCjkPunct || inFullwidth) hanSet.add(cp)
  }
}
const HAN_CPS = [...hanSet].sort((a, b) => a - b)

const toRanges = (cps) => {
  const sorted = [...cps].sort((a, b) => a - b)
  const ranges = []
  for (const cp of sorted) {
    const last = ranges[ranges.length - 1]
    if (last && cp === last[1] + 1) last[1] = cp
    else ranges.push([cp, cp])
  }
  return ranges
}

// ---------- 生成 ----------
const sans400 = makeFont({ family: 'Relay Sans Demo', style: 'sans', weight: 400, stroke: 60, codepoints: range(0x20, 0x7E), advance: 560 })
const sans700 = makeFont({ family: 'Relay Sans Demo', style: 'sans', weight: 700, stroke: 130, codepoints: range(0x20, 0x7E), advance: 610 })
const math400 = makeFont({ family: 'Relay Math Demo', style: 'math', weight: 400, stroke: 90, codepoints: MATH_CPS, advance: 640 })
const han400 = makeFont({ family: 'Relay Han Demo', style: 'han', weight: 400, stroke: 70, codepoints: HAN_CPS, advance: 820 })

const manifest = {
  generatedAt: new Date().toISOString(),
  note: '合成演示字体：字形为几何图案，仅用于演示字体接力，可自由分发。',
  fonts: [
    {
      id: 'relay-sans',
      family: 'Relay Sans Demo',
      color: '#2563eb',
      blurb: `基本拉丁字母、数字与 ASCII 标点（U+0020–007E，共 95 字）。有 400/700 两个字重。`,
      coverage: toRanges(range(0x20, 0x7E)),
      weights: { '400': sans400, '700': sans700 },
    },
    {
      id: 'relay-math',
      family: 'Relay Math Demo',
      color: '#059669',
      blurb: `常用数学符号 ${MATH_CPS.map((c) => String.fromCodePoint(c)).join(' ')}（共 ${MATH_CPS.length} 字）。仅 400 字重。`,
      coverage: toRanges(MATH_CPS),
      weights: { '400': math400 },
    },
    {
      id: 'relay-han',
      family: 'Relay Han Demo',
      color: '#d97706',
      blurb: `内置样例文本用到的汉字与全角标点（仅 BMP，共 ${HAN_CPS.length} 字）。仅 400 字重；BMP 之外的生僻字与 emoji 不覆盖。`,
      coverage: toRanges(HAN_CPS),
      weights: { '400': han400 },
    },
  ],
}
fs.writeFileSync(path.join(outDir, 'fonts.json'), JSON.stringify(manifest, null, 2))
console.log(`生成完成：Relay Sans(400/700) 95 字、Relay Math ${MATH_CPS.length} 字、Relay Han ${HAN_CPS.length} 字`)
