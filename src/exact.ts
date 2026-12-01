// 精确数值层：所有长度内部统一用 BigInt 定点数表示，单位为 1e-9 mm。
// 显示时的四舍五入只发生在 formatMm，判定和比较永远用精确值，
// 因此切换小数显示位数不会改变任何结果，卡在界限上也能正确判断。

export const UNITS_PER_MM = 1_000_000_000n;
// 1 in = 25.4 mm，定义值，精确
export const UNITS_PER_IN = 25_400_000_000n;

export type Unit = 'mm' | 'in';

/**
 * 把十进制字符串解析为内部精确值；无法精确表示（位数过多或非法）时返回 null。
 * mm 最多 9 位小数，inch 最多 8 位小数（保证乘 25.4 后仍是整数个 1e-9 mm）。
 */
export function parseValue(input: string, unit: Unit): bigint | null {
  const t = input.trim();
  const m = /^([+-]?)(\d*)(?:\.(\d+))?$/.exec(t);
  if (!m || (!m[2] && !m[3])) return null;
  const neg = m[1] === '-';
  const frac = m[3] ?? '';
  const maxFrac = unit === 'mm' ? 9 : 8;
  if (frac.length > maxFrac) return null;
  const scale = 10n ** BigInt(frac.length);
  const scaled = BigInt(m[2] || '0') * scale + BigInt(frac || '0');
  const per = unit === 'mm' ? UNITS_PER_MM : UNITS_PER_IN;
  const num = scaled * per;
  if (num % scale !== 0n) return null;
  const v = num / scale;
  return neg ? -v : v;
}

/** 格式化为 mm 字符串，仅用于显示；四舍五入（半进）到指定小数位。 */
export function formatMm(v: bigint, decimals: number): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const d = Math.max(0, Math.min(9, Math.trunc(decimals)));
  const factor = 10n ** BigInt(9 - d);
  let q = a / factor;
  const r = a % factor;
  if (r * 2n >= factor) q += 1n;
  const pow = 10n ** BigInt(d);
  const intPart = q / pow;
  const fracPart = (q % pow).toString().padStart(d, '0');
  return (neg ? '-' : '') + intPart.toString() + (d > 0 ? '.' + fracPart : '');
}
