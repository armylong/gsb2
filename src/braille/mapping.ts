/**
 * 英文一级（不缩写 / uncontracted）盲文点码表。
 *
 * 点码已经对照 liblouis 官方表（en-us-g1.ctb / litdigits6Dots.uti /
 * en-ueb-chardefs.uti）与 Wikipedia「English Braille」基础标点图核对：
 *  - 字母 a–z 为标准六点形；
 *  - 数字 1–0 与 a–j 同形，前面加数字号 ⠼（dots 3456），连续数字只加一次；
 *  - 单个大写字母前加大写提示点 ⠠（dot 6）；本实现对每个大写字母各加一个
 *    大写点（EBAE 基础写法），且提示点与所修饰字符绑定、同行不拆；
 *  - 标点采用经典 EBAE 单格点形：
 *      , 2  ; 23  : 25  . 256  ! 235  ? 236  ' 3  - 36
 *      ( ) 均为 2356（EBAE 中括号同形，靠上下文区分）
 *      直双引号 " 取开引号点形 236（与 ? 同形，EBAE 惯例）
 *
 * 注意：这是「逐字符、不使用任何缩写/ contractions」的教学校样模型，
 * 不实现 Grade 2 缩写与 UEB 的多格标点规则。
 */
import type { DotNumber } from './types';

export const CAPITAL_SIGN: DotNumber[] = [6];
export const NUMBER_SIGN: DotNumber[] = [3, 4, 5, 6];

/** 小写字母 -> 点号 */
export const LETTER_DOTS: Record<string, DotNumber[]> = {
  a: [1],
  b: [1, 2],
  c: [1, 4],
  d: [1, 4, 5],
  e: [1, 5],
  f: [1, 2, 4],
  g: [1, 2, 4, 5],
  h: [1, 2, 5],
  i: [2, 4],
  j: [2, 4, 5],
  k: [1, 3],
  l: [1, 2, 3],
  m: [1, 3, 4],
  n: [1, 3, 4, 5],
  o: [1, 3, 5],
  p: [1, 2, 3, 4],
  q: [1, 2, 3, 4, 5],
  r: [1, 2, 3, 5],
  s: [2, 3, 4],
  t: [2, 3, 4, 5],
  u: [1, 3, 6],
  v: [1, 2, 3, 6],
  w: [2, 4, 5, 6],
  x: [1, 3, 4, 6],
  y: [1, 3, 4, 5, 6],
  z: [1, 3, 5, 6],
};

/** 数字字符 -> 点号（数字模式下与 a–j 同形） */
export const DIGIT_DOTS: Record<string, DotNumber[]> = {
  '1': [1], // a
  '2': [1, 2], // b
  '3': [1, 4], // c
  '4': [1, 4, 5], // d
  '5': [1, 5], // e
  '6': [1, 2, 4], // f
  '7': [1, 2, 4, 5], // g
  '8': [1, 2, 5], // h
  '9': [2, 4], // i
  '0': [2, 4, 5], // j
};

/** 支持的标点 -> 点号与中文名称 */
export const PUNCTUATION: Record<string, { dots: DotNumber[]; name: string }> = {
  ',': { dots: [2], name: '逗号' },
  ';': { dots: [2, 3], name: '分号' },
  ':': { dots: [2, 5], name: '冒号' },
  '.': { dots: [2, 5, 6], name: '句号' },
  '!': { dots: [2, 3, 5], name: '感叹号' },
  '?': { dots: [2, 3, 6], name: '问号' },
  "'": { dots: [3], name: '撇号' },
  '-': { dots: [3, 6], name: '连字符' },
  '(': { dots: [2, 3, 5, 6], name: '左括号' },
  ')': { dots: [2, 3, 5, 6], name: '右括号' },
  '"': { dots: [2, 3, 6], name: '双引号（开引号形）' },
};

export const SUPPORTED_PUNCT_CHARS = Object.keys(PUNCTUATION);

export function isAsciiLetter(ch: string): boolean {
  return ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z';
}

export function isAsciiDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

/** 把点号数组转成 Unicode 盲文字符（仅用于文本提示/调试，界面用圆点渲染） */
export function dotsToUnicodeBraille(dots: readonly DotNumber[]): string {
  let bits = 0;
  for (const d of dots) bits |= 1 << (d - 1);
  return String.fromCodePoint(0x2800 + bits);
}

/** 点号的人类可读形式，如「1-2-4」 */
export function dotsLabel(dots: readonly DotNumber[]): string {
  return dots.length ? dots.join('-') : '无点（空格）';
}

/** 不支持字符的原因分类与说明 */
export function describeUnsupported(ch: string, codePoint: number): { category: string; reason: string } {
  const hex = codePoint.toString(16).toUpperCase().padStart(codePoint > 0xffff ? 5 : 4, '0');
  let category = '其他字符';
  if (codePoint >= 0x4e00 && codePoint <= 0x9fff) category = '中文字符';
  else if (codePoint >= 0x3000 && codePoint <= 0x303f) category = '中文标点';
  else if (codePoint >= 0xff00 && codePoint <= 0xffef) category = '全角字符';
  else if (codePoint >= 0x1f000) category = 'emoji / 图形符号';
  else if (codePoint >= 0x2000 && codePoint <= 0x2bff) category = '排版符号 / 图形';
  else if (codePoint > 127) category = '非基础拉丁字符 / 符号';

  const reason =
    `暂不支持「${ch}」（U+${hex}，${category}）：` +
    `本校样只转写 A–Z、a–z、0–9、空格以及 ${SUPPORTED_PUNCT_CHARS.join(' ')} 这几种常用标点；` +
    `该字符已按原位置保留为占位格，不影响后续字符的对应关系。`;
  return { category, reason };
}
