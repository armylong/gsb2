/**
 * EX-1 展品标签条码规则（本页自用的简化规则，不对应任何商用码制）。
 *
 * 编号：8–12 位数字，允许前导零。
 * 每个数字由 5 根黑条组成，条与条之间空 1 个模；黑条宽 1 模（窄）或 2 模（宽），
 * 同一数字里恰好有两根宽条，10 个数字的宽窄组合互不相同，见 DIGIT_PATTERN。
 * 数字与数字之间再空 1 个模。
 * 首尾各一个哨：黑 2 模、白 1 模、黑 2 模；哨与数字之间再空 1 个模。
 * 标签左右留白（静区）由页面上「两端留白」控制，范围 2–8 毫米。
 *
 * 模宽 = (标签宽 − 2 × 留白) / 总模数，是连续量；落到打印机上每个边界取整像素，
 * 细条被并掉、宽窄比被扭歪，都是这里来的。
 */

export const DIGIT_PATTERN: readonly (readonly [1 | 2, 1 | 2, 1 | 2, 1 | 2, 1 | 2])[] = [
  [2, 2, 1, 1, 1],
  [2, 1, 2, 1, 1],
  [2, 1, 1, 2, 1],
  [2, 1, 1, 1, 2],
  [1, 2, 2, 1, 1],
  [1, 2, 1, 2, 1],
  [1, 2, 1, 1, 2],
  [1, 1, 2, 2, 1],
  [1, 1, 2, 1, 2],
  [1, 1, 1, 2, 2],
]

/** 首尾哨：黑 2、白 1、黑 2 */
export const GUARD_WIDTHS = [2, 1, 2] as const

export const MIN_DIGITS = 8
export const MAX_DIGITS = 12
export const MIN_MARGIN_MM = 2
export const MAX_MARGIN_MM = 8

export const SAMPLE_CODES = [
  { code: '00127735', note: '前导零，0 重复，宽窄相间' },
  { code: '0012773500', note: '十位，尾部一对 0' },
  { code: '09090909', note: '0 与 9 隔位重复' },
  { code: '00112773', note: '开头连续重复 1' },
  { code: '001277350012', note: '十二位，细条最密' },
] as const

export type ElementKind = 'bar' | 'gap'
export type ElementRole = 'guard-start' | 'guard-end' | 'digit-bar' | 'digit-gap' | 'char-gap' | 'sep'

export interface CodeElement {
  kind: ElementKind
  /** 在整个符号里的顺序，从 0 开始 */
  index: number
  /** 属于第几位数字；哨与哨旁空为 -1 */
  digitIndex: number
  /** 数字内第几根条 / 第几个条间空；哨内第几段；其它为 -1 */
  barIndex: number
  role: ElementRole
  /** 符号坐标系里的起止模数（从起始哨左边界算起） */
  startModule: number
  endModule: number
  /** 数字条：2 为宽条、1 为窄条；空与哨为 null */
  widthClass: 1 | 2 | null
}

export interface DigitBar {
  digitIndex: number
  barIndex: number
  digit: number
  startModule: number
  endModule: number
  wide: boolean
}

export interface EncodedCode {
  code: string
  elements: CodeElement[]
  /** 符号总模数，不含两端留白 */
  totalModules: number
  digitBars: DigitBar[]
  /** 数字区（第一根数字条到最后一根数字条）的模坐标 */
  dataStartModule: number
  dataEndModule: number
}

export interface CodeError {
  message: string
}

export function validateCode(raw: string): CodeError | null {
  if (!raw) return { message: '先填入编号' }
  if (!/^[0-9]+$/.test(raw)) return { message: '编号只能包含数字 0–9' }
  if (raw.length < MIN_DIGITS) return { message: `编号至少 ${MIN_DIGITS} 位` }
  if (raw.length > MAX_DIGITS) return { message: `编号最多 ${MAX_DIGITS} 位` }
  return null
}

/** 总模数只与位数有关：固定结构 12 模 + 每位 11 模 + 位间空 (n-1) 模 = 12n + 11。 */
export function totalModulesFor(codeLength: number): number {
  return 12 * codeLength + 11
}

/** 生成完整符号：起哨 + 哨旁空 + 每位数字（5 条 + 4 空）+ 位间空 + 哨旁空 + 止哨。 */
export function encode(code: string): EncodedCode {
  const elements: CodeElement[] = []
  const digitBars: DigitBar[] = []
  let cursor = 0

  const pushBar = (width: 1 | 2, role: ElementRole, digitIndex = -1, barIndex = -1) => {
    elements.push({
      kind: 'bar',
      index: elements.length,
      digitIndex,
      barIndex,
      role,
      startModule: cursor,
      endModule: cursor + width,
      widthClass: width,
    })
    cursor += width
  }
  const pushGap = (width: number, role: ElementRole, digitIndex = -1, barIndex = -1) => {
    elements.push({
      kind: 'gap',
      index: elements.length,
      digitIndex,
      barIndex,
      role,
      startModule: cursor,
      endModule: cursor + width,
      widthClass: null,
    })
    cursor += width
  }

  // 起始哨：黑 2 / 白 1 / 黑 2，哨后空 1
  pushBar(2, 'guard-start', -1, 0)
  pushGap(1, 'guard-start', -1, 0)
  pushBar(2, 'guard-start', -1, 1)
  pushGap(1, 'sep')

  for (let d = 0; d < code.length; d++) {
    const digit = Number(code[d])
    const pattern = DIGIT_PATTERN[digit]
    for (let b = 0; b < 5; b++) {
      const width = pattern[b]
      const start = cursor
      pushBar(width, 'digit-bar', d, b)
      digitBars.push({ digitIndex: d, barIndex: b, digit, startModule: start, endModule: cursor, wide: width === 2 })
      if (b < 4) pushGap(1, 'digit-gap', d, b)
    }
    if (d < code.length - 1) pushGap(1, 'char-gap', d, 4)
  }

  // 哨旁空 1 + 终止哨：黑 2 / 白 1 / 黑 2
  pushGap(1, 'sep')
  pushBar(2, 'guard-end', -1, 0)
  pushGap(1, 'guard-end', -1, 0)
  pushBar(2, 'guard-end', -1, 1)

  const firstDigit = digitBars[0]
  const lastDigit = digitBars[digitBars.length - 1]
  return {
    code,
    elements,
    totalModules: cursor,
    digitBars,
    dataStartModule: firstDigit ? firstDigit.startModule : 0,
    dataEndModule: lastDigit ? lastDigit.endModule : 0,
  }
}

/** 中文位置描述，报告、标注、导出的核对信息共用 */
export function describeElement(
  el: Pick<CodeElement, 'role' | 'digitIndex' | 'barIndex' | 'kind'>,
): string {
  switch (el.role) {
    case 'guard-start':
      return el.kind === 'bar' ? `起始哨第 ${el.barIndex + 1} 根粗条` : '起始哨内空'
    case 'guard-end':
      return el.kind === 'bar' ? `终止哨第 ${el.barIndex + 1} 根粗条` : '终止哨内空'
    case 'sep':
      return '哨旁空'
    case 'char-gap':
      return `第 ${el.digitIndex + 1} 位后的位间空`
    case 'digit-gap':
      return `第 ${el.digitIndex + 1} 位第 ${el.barIndex + 1} 个条间空`
    case 'digit-bar':
      return `第 ${el.digitIndex + 1} 位第 ${el.barIndex + 1} 根条`
  }
}
