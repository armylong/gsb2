// 色环电阻核心逻辑：颜色定义、双向读数、反查、数值解析

export type ColorCode =
  | 'black' | 'brown' | 'red' | 'orange' | 'yellow' | 'green'
  | 'blue' | 'violet' | 'grey' | 'white' | 'gold' | 'silver'

export interface ColorInfo {
  zh: string
  hex: string
  digit: number | null      // 作为数字环的值
  multiplier: number | null // 作为倍率环的乘数
  tolerance: number | null  // 作为误差环的 ±%
  tempco: number | null     // 作为第六环的温度系数 ppm/K
}

export const COLORS: Record<ColorCode, ColorInfo> = {
  black:  { zh: '黑', hex: '#262626', digit: 0, multiplier: 1,    tolerance: null,  tempco: 250 },
  brown:  { zh: '棕', hex: '#7b4b2a', digit: 1, multiplier: 10,   tolerance: 1,     tempco: 100 },
  red:    { zh: '红', hex: '#d0342c', digit: 2, multiplier: 100,  tolerance: 2,     tempco: 50 },
  orange: { zh: '橙', hex: '#e8801a', digit: 3, multiplier: 1e3,  tolerance: null,  tempco: 15 },
  yellow: { zh: '黄', hex: '#e8c51a', digit: 4, multiplier: 1e4,  tolerance: null,  tempco: 25 },
  green:  { zh: '绿', hex: '#2e8b57', digit: 5, multiplier: 1e5,  tolerance: 0.5,   tempco: 20 },
  blue:   { zh: '蓝', hex: '#2b5fbf', digit: 6, multiplier: 1e6,  tolerance: 0.25,  tempco: 10 },
  violet: { zh: '紫', hex: '#8a4baf', digit: 7, multiplier: 1e7,  tolerance: 0.1,   tempco: 5 },
  grey:   { zh: '灰', hex: '#8c8c8c', digit: 8, multiplier: 1e8,  tolerance: 0.05,  tempco: 1 },
  white:  { zh: '白', hex: '#f2f2f2', digit: 9, multiplier: 1e9,  tolerance: null,  tempco: null },
  gold:   { zh: '金', hex: '#c9a227', digit: null, multiplier: 0.1,  tolerance: 5,  tempco: null },
  silver: { zh: '银', hex: '#c0c0c0', digit: null, multiplier: 0.01, tolerance: 10, tempco: null },
}

export const COLOR_KEYS = Object.keys(COLORS) as ColorCode[]

export type Role = 'first-digit' | 'digit' | 'multiplier' | 'tolerance' | 'tempco'

export const ROLE_ZH: Record<Role, string> = {
  'first-digit': '首位数字',
  digit: '数字',
  multiplier: '倍率',
  tolerance: '误差',
  tempco: '温度系数',
}

export function rolesFor(count: number): Role[] {
  if (count === 4) return ['first-digit', 'digit', 'multiplier', 'tolerance']
  if (count === 5) return ['first-digit', 'digit', 'digit', 'multiplier', 'tolerance']
  return ['first-digit', 'digit', 'digit', 'multiplier', 'tolerance', 'tempco']
}

export interface BandEval {
  color: ColorCode
  role: Role
  valid: boolean
  meaning: string // 该环在此读法下的含义，或为什么无效
}

export interface Reading {
  bands: BandEval[]
  valid: boolean
  value: number | null        // 标称值 Ω
  tolerancePct: number | null // ±%
  range: [number, number] | null // [最小, 最大] Ω（闭区间）
  tempco: number | null       // ppm/K
}

function fmtMult(m: number): string {
  if (m >= 1) return `10^${Math.round(Math.log10(m))}`
  return String(m)
}

/** 按给定颜色顺序（从某一端开始）解码一条电阻 */
export function decode(colors: ColorCode[]): Reading {
  const roles = rolesFor(colors.length)
  const bands: BandEval[] = colors.map((c, i) => {
    const info = COLORS[c]
    const role = roles[i]
    let valid = true
    let meaning = ''
    if (role === 'first-digit') {
      if (info.digit === null) { valid = false; meaning = `${info.zh}色不能作数字环` }
      else if (info.digit === 0) { valid = false; meaning = '首位数字不能是黑（0）' }
      else meaning = `第1位数字 ${info.digit}`
    } else if (role === 'digit') {
      if (info.digit === null) { valid = false; meaning = `${info.zh}色不能作数字环` }
      else meaning = `数字 ${info.digit}`
    } else if (role === 'multiplier') {
      if (info.multiplier === null) { valid = false; meaning = `${info.zh}色没有倍率定义` }
      else meaning = `倍率 ×${fmtMult(info.multiplier)}`
    } else if (role === 'tolerance') {
      if (info.tolerance === null) { valid = false; meaning = `${info.zh}色没有误差定义` }
      else meaning = `误差 ±${info.tolerance}%`
    } else {
      if (info.tempco === null) { valid = false; meaning = `${info.zh}色没有温度系数定义` }
      else meaning = `温度系数 ${info.tempco} ppm/K`
    }
    return { color: c, role, valid, meaning }
  })

  const valid = bands.every((b) => b.valid)
  let value: number | null = null
  let tolerancePct: number | null = null
  let range: [number, number] | null = null
  let tempco: number | null = null

  if (valid) {
    const digits = bands
      .filter((b) => b.role === 'first-digit' || b.role === 'digit')
      .reduce((acc, b) => acc * 10 + COLORS[b.color].digit!, 0)
    const mult = COLORS[bands.find((b) => b.role === 'multiplier')!.color].multiplier!
    value = digits * mult
    tolerancePct = COLORS[bands.find((b) => b.role === 'tolerance')!.color].tolerance!
    range = [value * (1 - tolerancePct / 100), value * (1 + tolerancePct / 100)]
    const t = bands.find((b) => b.role === 'tempco')
    if (t) tempco = COLORS[t.color].tempco
  }
  return { bands, valid, value, tolerancePct, range, tempco }
}

/** 阻值格式化：自动选择 Ω / kΩ / MΩ / GΩ */
export function fmtOhm(v: number): string {
  const a = Math.abs(v)
  const f = (x: number) => Number(x.toPrecision(4)).toString()
  if (a >= 1e9) return f(v / 1e9) + ' GΩ'
  if (a >= 1e6) return f(v / 1e6) + ' MΩ'
  if (a >= 1e3) return f(v / 1e3) + ' kΩ'
  return f(v) + ' Ω'
}

export function fmtRange(range: [number, number]): string {
  return `${fmtOhm(range[0])} ～ ${fmtOhm(range[1])}`
}

const UNIT_FACTOR: Record<string, number> = { 'Ω': 1, 'kΩ': 1e3, 'MΩ': 1e6, 'GΩ': 1e9 }

/**
 * 解析用户输入的阻值。文本里可带单位后缀（如 "4.7k"、"10M"），
 * 没有后缀时采用下拉框选择的单位。返回 Ω，无法解析返回 null。
 * 不同单位的数值统一换算成 Ω 后可比较。
 */
export function parseOhm(text: string, unit: string): number | null {
  const m = text.trim().match(/^([0-9]*\.?[0-9]+)\s*([kKmMgG]?)\s*[ΩoOhHmM]*$/)
  if (!m) return null
  const v = parseFloat(m[1])
  if (!isFinite(v)) return null
  const suffix = m[2].toLowerCase()
  if (suffix === 'k') return v * 1e3
  if (suffix === 'm') return v * 1e6
  if (suffix === 'g') return v * 1e9
  return v * (UNIT_FACTOR[unit] ?? 1)
}

/** 假读数是否落在读法的误差范围内（闭区间，临界值算包含） */
export function inRange(r: Reading, ohm: number): boolean {
  return r.valid && r.range !== null && ohm >= r.range[0] && ohm <= r.range[1]
}

export interface Combo {
  colors: ColorCode[]
  value: number
  tolerancePct: number
  deviationPct: number // 标称值相对目标值的偏差 %
}

/** 从目标值和误差反查可用色环组合 */
export function reverseLookup(target: number, tolPct: number, count: number): Combo[] {
  const digitColors = COLOR_KEYS.filter((c) => COLORS[c].digit !== null)
  const firstDigits = digitColors.filter((c) => COLORS[c].digit! >= 1)
  const multColors = COLOR_KEYS.filter((c) => COLORS[c].multiplier !== null)
  const tolColors = COLOR_KEYS.filter((c) => COLORS[c].tolerance !== null)
  const tempcoColors = COLOR_KEYS.filter((c) => COLORS[c].tempco !== null)
  const digitCount = count - 2

  const results: Combo[] = []
  const digitSlots: ColorCode[] = new Array(digitCount)

  const visit = (pos: number) => {
    const pool = pos === 0 ? firstDigits : digitColors
    for (const c of pool) {
      digitSlots[pos] = c
      if (pos + 1 < digitCount) { visit(pos + 1); continue }
      const digits = digitSlots.reduce((acc, cc) => acc * 10 + COLORS[cc].digit!, 0)
      for (const mc of multColors) {
        const value = digits * COLORS[mc].multiplier!
        const dev = Math.abs(value - target) / target * 100
        if (dev > tolPct) continue
        for (const tc of tolColors) {
          const push = (extra: ColorCode[]) => {
            results.push({
              colors: [...digitSlots, mc, tc, ...extra],
              value,
              tolerancePct: COLORS[tc].tolerance!,
              deviationPct: dev,
            })
          }
          if (count === 6) {
            for (const pc of tempcoColors) push([pc])
          } else {
            push([])
          }
        }
      }
    }
  }
  visit(0)
  results.sort((a, b) => a.deviationPct - b.deviationPct || a.tolerancePct - b.tolerancePct)
  return results.slice(0, 80)
}
