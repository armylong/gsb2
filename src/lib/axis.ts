import { Ratio, abs, cmp, ratioToNumber, sub, add, div, ratio } from './rational'
import { FormatDef, StoredCode, allCodes } from './format'

/**
 * 主数轴用"局部线性窗口"：把输入和它左右各几格一起框进来，
 * 数值坐标就是线性的，所以相邻格距的疏密变化（跨指数分界处）一眼可见。
 */

export interface LocalWindow {
  min: Ratio
  max: Ratio
  /** 窗口内所有可存储值（按数值升序） */
  codes: StoredCode[]
  /** 输入落在窗口内 */
  inside: boolean
}

export function localWindow(
  fmt: FormatDef,
  value: Ratio,
  lo: StoredCode,
  hi: StoredCode,
  steps = 3,
): LocalWindow {
  const codes = allCodes(fmt)
  const loIdx = indexOfValue(codes, lo.value)
  const hiIdx = indexOfValue(codes, hi.value)
  let a = Math.max(0, loIdx - steps)
  let b = Math.min(codes.length - 1, hiIdx + steps)
  let min = codes[a]!.value
  let max = codes[b]!.value
  // 输入必须在窗口内，且不能卡在边框上：越界时把窗口再撑开一段，让针有地方站
  const span = sub(max, min)
  if (cmp(value, max) > 0 && !(hi.kind === 'zero')) {
    const extra = div(span, ratio(4))
    max = add(value, extra)
  }
  if (cmp(value, min) < 0) {
    const extra = div(span, ratio(4))
    min = sub(value, extra)
  }
  const inside = cmp(value, max) <= 0 && cmp(value, min) >= 0
  return { min, max, codes: codes.slice(a, b + 1), inside }
}

function indexOfValue(codes: StoredCode[], v: Ratio): number {
  let lo = 0
  let hi = codes.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const c = cmp(v, codes[mid]!.value)
    if (c === 0) return mid
    if (c < 0) hi = mid - 1
    else lo = mid + 1
  }
  return Math.max(0, Math.min(codes.length - 1, lo))
}

export function positionIn(value: Ratio, w: LocalWindow): number {
  // 0..1
  const span = sub(w.max, w.min)
  if (span.n === 0n) return 0.5
  const n = sub(value, w.min)
  return Math.max(-0.08, Math.min(1.08, ratioToNumber(n) / ratioToNumber(span)))
}

