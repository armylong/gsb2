// 进位制基础工具：数字字符解析、校验、比较
export type Base = 2 | 8 | 10 | 16;
export const BASES: Base[] = [2, 8, 10, 16];
export const BASE_NAMES: Record<Base, string> = {
  2: '二进制',
  8: '八进制',
  10: '十进制',
  16: '十六进制',
};

const ALPHABET = '0123456789ABCDEF';

/** 字符 → 数值，非法字符返回 -1（不区分大小写） */
export function digitValue(ch: string): number {
  if (!ch) return -1;
  return ALPHABET.indexOf(ch[0].toUpperCase());
}

/** 数值 → 显示字符（0-15 以内用数字字母，超出用十进制数字串） */
export function toDigitChar(v: number): string {
  return v >= 0 && v < 16 ? ALPHABET[v] : String(v);
}

/** 当前进位制允许的数字字符，用于提示 */
export function baseDigitsHint(base: Base): string {
  return ALPHABET.slice(0, base).split('').join(' ');
}

export interface ParsedOperand {
  digits: number[]; // 从左到右，非法位填 0 占位
  invalid: number[]; // 非法字符的下标（从左数，0 起）
}

export function parseOperand(raw: string, base: Base): ParsedOperand {
  const digits: number[] = [];
  const invalid: number[] = [];
  const s = raw.trim();
  for (let i = 0; i < s.length; i++) {
    const v = digitValue(s[i]);
    if (v < 0 || v >= base) {
      invalid.push(i);
      digits.push(0);
    } else {
      digits.push(v);
    }
  }
  return { digits, invalid };
}

/** 等长数字数组按字典序比较：1 表示 a 大，-1 表示 b 大，0 相等 */
export function compareDigits(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}
