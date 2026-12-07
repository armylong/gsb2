/**
 * 刻度计算用到的纯数学工具。
 * 所有函数对浮点误差保持防御性处理，刻度值在生成时按精度舍入。
 */

export const LOG10 = Math.log(10)

export function log10(x: number): number {
  return Math.log(x) / LOG10
}

export function isFiniteNumber(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x)
}

/** log 尺只接受严格正数 */
export function isPositive(x: number): boolean {
  return isFiniteNumber(x) && x > 0
}

/** 以 10 为底对齐到小数位：decimals=2 时步长为 0.01 */
export function stepForPrecision(precision: number): number {
  const p = Math.max(0, Math.floor(precision))
  return Math.pow(10, -p)
}

/**
 * 按观察精度做十进制舍入。
 * 借助指数记号把目标位移到个位再 Math.round，
 * 正确处理 1.005 -> 1.01 这类二进制浮点边界
 * （直接 (1.005).toFixed(2) 在 V8 中会得到 "1.00"）。
 */
export function roundToPrecision(x: number, precision: number): number {
  if (!isFiniteNumber(x)) return x
  const p = Math.max(0, Math.floor(precision))
  if (p === 0) return Math.round(x)
  const [mantissa, expStr] = x.toExponential().split('e')
  const shifted = Math.round(Number(`${mantissa}e${Number(expStr) + p}`))
  return Number(`${shifted}e${-p}`)
}

/** 把任意值吸附到 step 的整数倍（线性尺拖动 / 键盘用） */
export function snapToStep(x: number, step: number): number {
  if (!isFiniteNumber(x) || step <= 0) return x
  const decimals = step >= 1 ? 0 : Math.ceil(-log10(step))
  return roundToPrecision(Math.round(x / step) * step, decimals)
}

/** 把值夹在闭区间 [lo, hi] 内 */
export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x))
}

/**
 * 线性尺「好看」的主刻度步长。
 * 在 1/2/5 × 10^n 中挑选，使目标区间内刻度数不超过 targetTicks。
 */
export function niceLinearStep(span: number, targetTicks: number): number {
  if (!(span > 0) || !(targetTicks > 0)) return 1
  const rough = span / targetTicks
  const mag = Math.pow(10, Math.floor(log10(rough)))
  const norm = rough / mag
  let nice: number
  if (norm <= 1) nice = 1
  else if (norm <= 2) nice = 2
  else if (norm <= 5) nice = 5
  else nice = 10
  return nice * mag
}

/** 按精度需要的小数位数（步长 0.1 -> 1 位；步长 10 -> 0 位） */
export function decimalsForStep(step: number): number {
  if (step >= 1) return 0
  return Math.max(0, Math.ceil(-log10(step)))
}

/**
 * 找到 log 尺上「吸附网格」中不小于 x 的最近值。
 * 网格为每个十进制位的 1..9 倍（含跨十年的 10^n 边界）。
 */
export function logGridCeil(x: number): number {
  if (!(x > 0)) return x
  const floor = Math.floor(log10(x))
  for (let exp = floor - 1; exp <= floor + 1; exp++) {
    const base = Math.pow(10, exp)
    for (let m = 1; m <= 9; m++) {
      const candidate = m * base
      if (candidate >= x * (1 - 1e-12)) return candidate
    }
  }
  return x
}

/** log 吸附网格中不大于 x 的最近值 */
export function logGridFloor(x: number): number {
  if (!(x > 0)) return x
  const ceil = logGridCeil(x)
  if (ceil <= x * (1 + 1e-12)) return ceil
  const exp = Math.floor(log10(ceil))
  const mantissa = ceil / Math.pow(10, exp)
  if (mantissa <= 1.0000001) return 9 * Math.pow(10, exp - 1)
  return (mantissa - 1) * Math.pow(10, exp)
}
