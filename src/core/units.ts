import type { Unit, Verdict } from './types';

// 1 inch = 25.4 mm = 25400 微米
export const UM_PER_INCH = 25_400;
export const UM_PER_MM = 1_000;

/**
 * 把用户输入解析为整数微米。
 * - mm：最多 3 位小数，第 4 位四舍五入到微米
 * - in：最多 6 位小数，按 25400 换算后四舍五入到微米
 * 空串 => null（缺测）。无法解析抛错，由调用方提示。
 */
export function parseToUm(text: string, unit: Unit): number | null {
  const t = text.trim();
  if (t === '' || t === '—' || t === '-' || t.toLowerCase() === 'na') return null;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) {
    throw new Error(`无法解析读数「${text}」`);
  }
  const v = Number(t);
  if (!Number.isFinite(v)) throw new Error(`读数不是有限数：${text}`);
  const umFloat = unit === 'in' ? v * UM_PER_INCH : v * UM_PER_MM;
  return Math.round(umFloat);
}

/** 整数微米 => 显示字符串。显示只用于看，绝不回灌判定。 */
export function formatUm(um: number | null, unit: Unit): string {
  if (um === null) return '缺测';
  const v = unit === 'in' ? um / UM_PER_INCH : um / UM_PER_MM;
  // mm 保留 3 位（微米精度），inch 保留 6 位；两者都能无损呈现整数微米
  return unit === 'in'
    ? v.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')
    : v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * 故意比判定精度少一位的「页面舍入显示」，用来证明显示舍入不改变判定。
 * mm 显示 2 位（10 微米档），inch 显示 4 位（2.54 微米档）。
 */
export function roundedDisplayUm(um: number | null, unit: Unit): string {
  if (um === null) return '缺测';
  const v = unit === 'in' ? um / UM_PER_INCH : um / UM_PER_MM;
  return unit === 'in' ? v.toFixed(4) : v.toFixed(2);
}

/** 含端点判定：lower <= value <= upper 即通过 */
export function judge(
  readingUm: number | null,
  lowerUm: number,
  upperUm: number
): Verdict {
  if (readingUm === null) return 'missing';
  return readingUm >= lowerUm && readingUm <= upperUm ? 'pass' : 'fail';
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  pass: '正常',
  fail: '超差',
  missing: '缺测',
  stale: '判定过期'
};
