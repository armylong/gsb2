/**
 * 化验读数的精度与显示舍入。
 *
 * 内部读数页要求“显示值可追溯到仪器分辨率”：每条记录带一个小数位精度，
 * 显示时按四舍五入（半值向上）格式化，且始终补零到规定位数（如 25.4 -> "25.40"）。
 */

/** 半值向上舍入到 digits 位小数（对负数按绝对值处理，符合化验室“四舍五入”习惯）。 */
export function roundHalfUp(value: number, digits: number): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  const shifted = value * factor;
  // 加一个相对量级的 epsilon，抵消 0.125*100 这类二进制浮点误差
  const eps = Number.EPSILON * Math.max(1, Math.abs(shifted));
  const rounded = Math.sign(shifted) * Math.floor(Math.abs(shifted) + 0.5 + eps) / factor;
  return rounded;
}

/** 按指定小数位格式化并补零：formatFixed(25.4, 2) === "25.40"。 */
export function formatFixed(value: number, digits: number): string {
  return roundHalfUp(value, digits).toFixed(digits);
}

/** 按有效数字位数舍入（高精度仪器场景的备用口径）。 */
export function formatSignificant(value: number, significantDigits: number): string {
  if (value === 0 || !Number.isFinite(value)) return value.toFixed(Math.max(0, significantDigits - 1));
  const digits = significantDigits - 1 - Math.floor(Math.log10(Math.abs(value)));
  return formatFixed(value, Math.max(0, digits));
}

/** 线性单位换算：baseValue 是基准单位数值；toBase 把显示单位折回基准。 */
export function convertLinear(baseValue: number, factorFromBase: number): number {
  // factorFromBase: 1 个显示单位 = factorFromBase 个基准单位
  return baseValue / factorFromBase;
}
