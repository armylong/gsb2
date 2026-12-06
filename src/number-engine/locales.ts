/**
 * 本地化数字书写习惯描述。
 * - dot 系: 点作小数分隔符, 逗号作分组符 (如 1,234.56)
 * - comma 系: 逗号作小数分隔符, 点/空格作分组符 (如 1.234,56 或 1 234,56)
 */
export interface LocaleProfile {
  /** 内部标识 */
  id: string
  /** 展示名 */
  label: string
  /** 小数分隔符(单个字符) */
  decimalSeparator: string
  /** 该习惯下允许出现的分组符 */
  groupSeparators: string[]
  /** 规范化展示时使用的分组符 */
  primaryGroupSeparator: string
  /** Intl 区域代码, 用于分组格式化 */
  intlLocale: string
}

export const DOT_LOCALE: LocaleProfile = {
  id: 'dot',
  label: '点小数 (1,234.56)',
  decimalSeparator: '.',
  groupSeparators: [',', ' ', ' ', ' '],
  primaryGroupSeparator: ',',
  intlLocale: 'en-US',
}

export const COMMA_LOCALE: LocaleProfile = {
  id: 'comma',
  label: '逗号小数 (1.234,56)',
  decimalSeparator: ',',
  groupSeparators: ['.', ' ', ' ', ' '],
  primaryGroupSeparator: '.',
  intlLocale: 'de-DE',
}

export const LOCALES: Record<string, LocaleProfile> = {
  dot: DOT_LOCALE,
  comma: COMMA_LOCALE,
}

/** 各种形态的空格: 普通空格 / 不换行空格 NBSP / 窄不换行空格 NNBSP */
const ALL_WHITESPACE = new Set([' ', ' ', ' ', ' ', ' '])

/** 把输入里的各种空白归一为普通空格, 并去掉全部空白以外的不可见字符 */
export function normalizeWhitespace(raw: string): string {
  let out = ''
  for (const ch of raw) {
    if (ALL_WHITESPACE.has(ch)) {
      out += ' '
    } else if (ch === '​' || ch === '﻿' || ch === '︀') {
      // 零宽空格 / BOM 等直接丢弃
      continue
    } else {
      out += ch
    }
  }
  return out.trim()
}
