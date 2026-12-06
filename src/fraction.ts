/** 最简分数：始终以约分后的形式保存，用来精确核对"合计 = 1"。 */
export interface Fraction {
  n: number; // 分子
  d: number; // 分母（恒为正）
}

function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b !== 0) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a || 1;
}

export function frac(n: number, d: number = 1): Fraction {
  if (d === 0) throw new Error('分母不能为 0');
  if (d < 0) {
    n = -n;
    d = -d;
  }
  const g = gcd(n, d);
  return { n: n / g, d: d / g };
}

export const ZERO: Fraction = { n: 0, d: 1 };
export const ONE: Fraction = { n: 1, d: 1 };

export function fAdd(a: Fraction, b: Fraction): Fraction {
  return frac(a.n * b.d + b.n * a.d, a.d * b.d);
}

export function fMul(a: Fraction, b: Fraction): Fraction {
  return frac(a.n * b.n, a.d * b.d);
}

export function fDiv(a: Fraction, b: Fraction): Fraction {
  if (b.n === 0) throw new Error('不能除以 0');
  return frac(a.n * b.d, a.d * b.n);
}

export function fEq(a: Fraction, b: Fraction): boolean {
  return a.n === b.n && a.d === b.d;
}

export function fIsZero(a: Fraction): boolean {
  return a.n === 0;
}

export function fToNumber(a: Fraction): number {
  return a.n / a.d;
}

export function fToString(a: Fraction): string {
  return a.d === 1 ? `${a.n}` : `${a.n}/${a.d}`;
}

/** 例如 "2/5 = 0.4"；整数只显示整数 */
export function fDescribe(a: Fraction): string {
  if (a.d === 1) return `${a.n}`;
  return `${fToString(a)} ≈ ${(fToNumber(a)).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}`;
}
