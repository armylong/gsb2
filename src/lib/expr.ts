/**
 * 长度表达式的解析、CSS 编译与按语境求值。
 *
 * 支持的写法（与需求逐条对应）：
 *  - 单项：`16px`、`1rem`、`1.5em`、`200%`（也接受 `calc(...)` 包裹）
 *  - 一层两项加减：`2em + 8px`、`calc(2rem - 4px)`
 *
 * 关键：同一个单位在不同属性上的基准不同，求值时必须传入 ResolveKind：
 *  - cardFont  卡片字号：em / % 相对「页面继承的根字号」
 *  - innerFont 内层字号：em / % 相对「卡片的计算字号」
 *  - pad       内层留白：em 相对「内层自己的计算字号」；% 相对「卡片内容盒宽度」
 */

export type Unit = 'px' | 'rem' | 'em' | '%'

export interface Term {
  value: number
  unit: Unit
}

export interface Expr {
  /** 用户输入的原始文本（trim 后） */
  raw: string
  left: Term
  op: '+' | '-' | null
  right: Term | null
  /** 可直接写进 element.style 的合法 CSS 值 */
  css: string
}

export class ExprParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ExprParseError'
  }
}

export type ResolveKind = 'cardFont' | 'innerFont' | 'pad'

export interface ResolveContext {
  /** <html> 计算字号 px（rem 基准） */
  root: number
  /** .card 计算字号 px */
  cardFont: number
  /** .inner 计算字号 px（留白上 em 的基准） */
  innerFont: number
  /** .card 内容盒宽度 px（留白上 % 的基准 / 包含块宽度） */
  cardContentWidth: number
}

const NUMBER = '(?:\\d+(?:\\.\\d+)?|\\.\\d+)'
const TERM_RE = new RegExp(`^(${NUMBER})(px|rem|em|%)$`)

export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '0'
  // 最多保留 3 位小数，去掉多余的 0
  const rounded = Math.round(n * 1000) / 1000
  return String(rounded)
}

/** 像素值用于展示：最多两位小数 */
export function formatPx(n: number): string {
  if (!Number.isFinite(n)) return 'NaN'
  const rounded = Math.round(n * 100) / 100
  return String(rounded)
}

function parseTerm(text: string): Term {
  const m = TERM_RE.exec(text)
  if (!m) {
    throw new ExprParseError(
      `「${text}」不是合法的一项：应为 数字 + 单位，单位只支持 px、rem、em、%，例如 2em、1.5rem、12px、50%`,
    )
  }
  const value = parseFloat(m[1])
  if (value < 0) {
    throw new ExprParseError('单项不能是负数；两项相减请写成「大项 - 小项」')
  }
  return { value, unit: m[2] as Unit }
}

/**
 * 解析表达式。非法时抛 ExprParseError（消息可直接显示在输入旁）。
 */
export function parseExpr(input: string): Expr {
  if (input == null) throw new ExprParseError('请输入长度写法')
  let s = String(input).trim()
  if (!s) throw new ExprParseError('不能为空，例如 2em 或 2rem + 8px')

  // 去掉所有空白（容忍 `2 em`、`2em + 8px` 等写法），再剥掉一层 calc(...)
  s = s.replace(/\s+/g, '')
  const calcMatch = /^calc\((.*)\)$/i.exec(s)
  if (calcMatch) s = calcMatch[1]
  if (!s) throw new ExprParseError('calc() 里需要有内容，例如 calc(2em + 8px)')

  // 找第一层加减运算符：出现在单位/数字之后的 + / -
  let opIndex = -1
  let op: '+' | '-' | null = null
  for (let i = 1; i < s.length; i += 1) {
    const ch = s[i]
    if ((ch === '+' || ch === '-') && /[0-9a-zA-Z.%]/.test(s[i - 1])) {
      opIndex = i
      op = ch as '+' | '-'
      break
    }
  }

  if (opIndex === -1) {
    const left = parseTerm(s)
    return { raw: String(input).trim(), left, op: null, right: null, css: termToCss(left) }
  }

  const leftText = s.slice(0, opIndex)
  const rightText = s.slice(opIndex + 1)
  if (!leftText || !rightText) {
    throw new ExprParseError('加减式需要左右各一项，例如 2em + 8px')
  }
  if (/[()*/]/.test(rightText) || /[()*/]/.test(leftText)) {
    throw new ExprParseError('只支持一层「两项相加减」，不支持括号嵌套或乘除')
  }
  const left = parseTerm(leftText)
  const right = parseTerm(rightText)
  const expr: Expr = {
    raw: String(input).trim(),
    left,
    op,
    right,
    css: `calc(${termToCss(left)} ${op} ${termToCss(right)})`,
  }
  return expr
}

export function termToCss(t: Term): string {
  return `${formatNumber(t.value)}${t.unit}`
}

export function exprToCss(input: string): string {
  return parseExpr(input).css
}

/** 单个项在指定属性语境下换算成 px */
export function termToPx(t: Term, kind: ResolveKind, ctx: ResolveContext): number {
  switch (t.unit) {
    case 'px':
      return t.value
    case 'rem':
      // rem 永远相对 <html> 的 font-size（每个 iframe 文档各自独立）
      return t.value * ctx.root
    case 'em':
      if (kind === 'cardFont') {
        // 卡片自己的 font-size 里写 em：卡片的父级是 .page，继承根字号
        return t.value * ctx.root
      }
      if (kind === 'innerFont') {
        // 内层 font-size 里写 em：相对父级 .card 的计算字号
        return t.value * ctx.cardFont
      }
      // 留白上的 em：相对「设置留白的这个元素」即 .inner 自己的计算字号
      return t.value * ctx.innerFont
    case '%':
      if (kind === 'pad') {
        // 留白百分比相对包含块（.card 内容盒）的宽度，与字号无关
        return (t.value / 100) * ctx.cardContentWidth
      }
      if (kind === 'innerFont') {
        return (t.value / 100) * ctx.cardFont
      }
      // cardFont 的百分比同样相对页面继承的根字号
      return (t.value / 100) * ctx.root
  }
}

/** 整条表达式求值为 px */
export function evaluate(expr: Expr, kind: ResolveKind, ctx: ResolveContext): number {
  const a = termToPx(expr.left, kind, ctx)
  if (!expr.op || !expr.right) return a
  const b = termToPx(expr.right, kind, ctx)
  return expr.op === '+' ? a + b : a - b
}

/** 直接从原始字符串求值（配置都保证合法；失败返回 NaN） */
export function evaluateText(input: string, kind: ResolveKind, ctx: ResolveContext): number {
  try {
    return evaluate(parseExpr(input), kind, ctx)
  } catch {
    return Number.NaN
  }
}

export interface TermBreakdown {
  term: Term
  /** 这一项换算时使用的基准数值 px（px 项为 null） */
  basePx: number | null
  /** 基准的人类可读名称 */
  baseLabel: string
  /** 基准对应的可跳转控件 */
  owner: import('../types').ControlKey | null
  /** 该项换算结果 px */
  px: number
  /** 形如 `2 × 30px` 的展开 */
  math: string
}

/** 把表达式拆成「每一项 × 基准」的解释步骤 */
export function breakdown(expr: Expr, kind: ResolveKind, ctx: ResolveContext): TermBreakdown[] {
  const describe = (t: Term): TermBreakdown => {
    let basePx: number | null = null
    let baseLabel = '绝对像素，不需要基准'
    let owner: import('../types').ControlKey | null = null
    if (t.unit === 'rem') {
      basePx = ctx.root
      baseLabel = '根字号 <html> font-size'
      owner = 'root'
    } else if (t.unit === 'em') {
      if (kind === 'pad') {
        basePx = ctx.innerFont
        baseLabel = '内层 .inner 自己的计算字号（留白上的 em 看自己）'
        owner = 'innerFont'
      } else if (kind === 'innerFont') {
        basePx = ctx.cardFont
        baseLabel = '卡片 .card 的计算字号（字号上的 em 看父级）'
        owner = 'cardFont'
      } else {
        basePx = ctx.root
        baseLabel = '页面继承的根字号（卡片字号的 em 看父级）'
        owner = 'root'
      }
    } else if (t.unit === '%') {
      if (kind === 'pad') {
        basePx = ctx.cardContentWidth
        baseLabel = '卡片内容盒宽度（留白 % 的包含块宽度）'
        owner = 'pageWidth'
      } else if (kind === 'innerFont') {
        basePx = ctx.cardFont
        baseLabel = '卡片 .card 的计算字号（字号 % 相对父级字号）'
        owner = 'cardFont'
      } else {
        basePx = ctx.root
        baseLabel = '页面继承的根字号'
        owner = 'root'
      }
    }
    const px = termToPx(t, kind, ctx)
    const math =
      t.unit === 'px'
        ? `${formatNumber(t.value)}px`
        : `${formatNumber(t.value)} ${t.unit} × ${formatPx(basePx ?? 0)}px`
    return { term: t, basePx, baseLabel, owner, px, math }
  }
  const rows = [describe(expr.left)]
  if (expr.op && expr.right) rows.push(describe(expr.right))
  return rows
}

/** 表达式直接依赖的外层控件（用于影响分析 / 提示） */
export function dependencyKeys(expr: Expr, kind: ResolveKind): import('../types').ControlKey[] {
  const keys = new Set<import('../types').ControlKey>()
  const visit = (t: Term) => {
    if (t.unit === 'rem') keys.add('root')
    else if (t.unit === 'em' || t.unit === '%') {
      if (kind === 'pad') {
        if (t.unit === 'em') keys.add('innerFont')
        else keys.add('pageWidth')
      } else if (kind === 'innerFont') {
        keys.add('cardFont')
      } else {
        keys.add('root')
      }
    }
  }
  visit(expr.left)
  if (expr.right) visit(expr.right)
  return [...keys]
}

export interface EquivalentRow {
  /** 可填入输入框的合法写法 */
  exprText: string
  /** 用当前语境求值出的 px（横条宽度按它渲染） */
  px: number
  /** 该写法会被哪些外层控件影响 */
  owners: import('../types').ControlKey[]
  hint: string
}

/**
 * 针对某个目标像素值，生成同一语境下不同写法的等价形式，
 * 供「写法对齐尺」把不同写法的结果画在同一条零基线上比较。
 */
export function equivalentRows(
  targetPx: number,
  kind: ResolveKind,
  ctx: ResolveContext,
): EquivalentRow[] {
  const rows: EquivalentRow[] = []
  const push = (exprText: string, hint: string) => {
    try {
      const e = parseExpr(exprText)
      rows.push({ exprText, px: evaluate(e, kind, ctx), owners: dependencyKeys(e, kind), hint })
    } catch {
      /* 生成的写法一定合法 */
    }
  }

  push(`${formatPx(targetPx)}px`, '绝对像素，外层怎么改都不变')

  if (ctx.root > 0) {
    push(`${formatNumber(targetPx / ctx.root)}rem`, `相对根字号 ${formatPx(ctx.root)}px`)
  }
  if (kind === 'pad' && ctx.innerFont > 0) {
    push(`${formatNumber(targetPx / ctx.innerFont)}em`, `相对内层自身字号 ${formatPx(ctx.innerFont)}px`)
  }
  if (kind === 'innerFont' && ctx.cardFont > 0) {
    push(`${formatNumber(targetPx / ctx.cardFont)}em`, `相对卡片字号 ${formatPx(ctx.cardFont)}px`)
    push(`${formatNumber((targetPx / ctx.cardFont) * 100)}%`, `相对卡片字号 ${formatPx(ctx.cardFont)}px`)
  }
  if (kind === 'cardFont' && ctx.root > 0) {
    push(`${formatNumber((targetPx / ctx.root) * 100)}%`, `相对根字号 ${formatPx(ctx.root)}px`)
  }
  if (kind === 'pad' && ctx.cardContentWidth > 0) {
    push(`${formatNumber((targetPx / ctx.cardContentWidth) * 100)}%`, `相对卡片内容宽 ${formatPx(ctx.cardContentWidth)}px`)
  }

  // 一层两项加减的混合写法：rem 项取半 rem 粒度，余下用 px 补齐
  if (ctx.root > 0) {
    const remFactor = Math.round((targetPx / ctx.root) * 2) / 2
    const remPx = remFactor * ctx.root
    const pxPart = Math.round((targetPx - remPx) * 100) / 100
    if (remFactor > 0 && pxPart >= 0) {
      push(`calc(${formatNumber(remFactor)}rem + ${formatPx(pxPart)}px)`, '两项加减：相对根字号的项 + 绝对像素项')
    } else {
      push(`calc(${formatPx(targetPx * 0.5)}px + ${formatPx(targetPx * 0.5)}px)`, '两项加减（两个 px 项）')
    }
  } else {
    push(`calc(${formatPx(targetPx * 0.5)}px + ${formatPx(targetPx * 0.5)}px)`, '两项加减')
  }
  return rows
}
