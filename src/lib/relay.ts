// 字体接力分析：把文本切成字素簇（grapheme cluster），再按字体顺序做逐码点回退解析。
// 这是对浏览器行为的近似：浏览器实际按"字形"回退，这里按码点判断覆盖，
// 对常见情况（拉丁/汉字/符号/组合附加符号）足够一致，页面里有相应提示。

export interface FontSpec {
  id: string
  family: string
  color: string
  blurb: string
  coverage: [number, number][] // 闭区间码点范围
  weights: Record<string, string> // 字重 -> 字体文件 URL
}

export interface Manifest {
  generatedAt: string
  note: string
  fonts: FontSpec[]
}

export type ResolvedFont = string // FontSpec.id 或 'system'

export interface CpResolution {
  cp: number
  fontId: ResolvedFont
}

export interface ClusterInfo {
  index: number
  text: string
  codepoints: number[]
  cps: CpResolution[]
  /** 簇内第一个（基）字符解析到的字体，用于着色 */
  fontId: ResolvedFont
  /** 簇内不同码点解析到了不同字体（如 基字+组合符号） */
  mixed: boolean
}

export interface Segment {
  fontId: ResolvedFont
  text: string
  from: number // 起始簇下标（含）
  to: number // 结束簇下标（不含）
}

export interface Analysis {
  clusters: ClusterInfo[]
  segments: Segment[]
  /** 解析到系统字体的簇数 */
  systemCount: number
}

export function covers(font: FontSpec, cp: number): boolean {
  return font.coverage.some(([lo, hi]) => cp >= lo && cp <= hi)
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })

export function splitGraphemes(text: string): string[] {
  return [...segmenter.segment(text)].map((s) => s.segment)
}

/** effectiveFonts: 已按"启用 + 已加载"过滤、并按接力顺序排好的字体 */
export function analyze(text: string, effectiveFonts: FontSpec[]): Analysis {
  const graphemes = splitGraphemes(text)
  const clusters: ClusterInfo[] = graphemes.map((g, index) => {
    const codepoints = [...g].map((ch) => ch.codePointAt(0)!)
    const cps: CpResolution[] = codepoints.map((cp) => {
      const hit = effectiveFonts.find((f) => covers(f, cp))
      return { cp, fontId: hit ? hit.id : 'system' }
    })
    const fontId = cps[0]?.fontId ?? 'system'
    const mixed = cps.some((c) => c.fontId !== fontId)
    return { index, text: g, codepoints, cps, fontId, mixed }
  })

  const segments: Segment[] = []
  for (const c of clusters) {
    const last = segments[segments.length - 1]
    if (last && last.fontId === c.fontId && last.to === c.index) {
      last.text += c.text
      last.to = c.index + 1
    } else {
      segments.push({ fontId: c.fontId, text: c.text, from: c.index, to: c.index + 1 })
    }
  }
  return { clusters, segments, systemCount: clusters.filter((c) => c.fontId === 'system').length }
}

/** 两组解析结果之间，字体归属发生变化的簇下标 */
export function diffClusterFonts(a: Analysis | null, b: Analysis | null): Set<number> {
  const changed = new Set<number>()
  if (!a || !b) return changed
  const n = Math.max(a.clusters.length, b.clusters.length)
  for (let i = 0; i < n; i++) {
    if (a.clusters[i]?.fontId !== b.clusters[i]?.fontId) changed.add(i)
  }
  return changed
}

const CP_NAMES: Record<number, string> = {
  0x2211: 'N 元求和号', 0x222b: '积分号', 0x3c0: '希腊小写字母 pi', 0x221a: '根号',
  0xb1: '正负号', 0x2264: '小于等于', 0x2265: '大于等于', 0x2260: '不等于',
  0x221e: '无穷大', 0xd7: '乘号', 0xf7: '除号', 0x2248: '约等于',
  0x394: '希腊大写字母 Delta', 0x2202: '偏微分号',
  0x304: '组合长音符号（Combining Macron）', 0x301: '组合尖音符（Combining Acute）',
  0x3002: '句号 。', 0xff0c: '全角逗号 ，', 0xff1a: '全角冒号 ：', 0x3001: '顿号 、',
  0xff08: '全角左括号 （', 0xff09: '全角右括号 ）', 0x20: '空格',
}

export function cpLabel(cp: number): string {
  const hex = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0')
  const name =
    CP_NAMES[cp] ??
    (cp >= 0x4e00 && cp <= 0x9fff
      ? 'CJK 统一表意文字'
      : cp >= 0x20000 && cp <= 0x2a6df
        ? 'CJK 统一表意文字扩展 B'
        : cp >= 0x1f000
          ? 'Emoji / 补充符号'
          : cp >= 0x300 && cp <= 0x36f
            ? '组合附加符号'
            : cp >= 0x20 && cp <= 0x7e
              ? `ASCII '${String.fromCodePoint(cp)}'`
              : '')
  return name ? `${hex} ${name}` : hex
}

export function formatRanges(ranges: [number, number][]): string {
  const hex = (n: number) => 'U+' + n.toString(16).toUpperCase().padStart(4, '0')
  return ranges.map(([lo, hi]) => (lo === hi ? hex(lo) : `${hex(lo)}–${hex(hi)}`)).join('  ')
}
