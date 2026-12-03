import type {
  CallNumber,
  PartialCallNumber,
  SegmentKind,
  Split,
} from './types';

/** 完整编号解析：接受 "F27.19.3/2"、"f 27 .19 /1" 这类宽松写法 */
export function parseCallNumber(raw: string): CallNumber | null {
  const s = raw.trim().toUpperCase();
  const m = /^([A-Z])\s*(\d+)((?:\s*\.\s*\d+)*?)(?:\s*\/\s*(\d+))?$/.exec(s);
  if (!m) return null;
  const [, cls, areaStr, subStr, volStr] = m;
  const subs = subStr
    .split('.')
    .map((x) => x.trim())
    .filter((x) => x.length > 0)
    .map((x) => Number(x));
  if (subs.some((n) => !Number.isSafeInteger(n))) return null;
  return {
    cls,
    area: Number(areaStr),
    subs,
    volume: volStr === undefined ? null : Number(volStr),
  };
}

export function formatCallNumber(c: CallNumber): string {
  const sub = c.subs.map((n) => `.${n}`).join(' ');
  const vol = c.volume === null ? '' : ` /${c.volume}`;
  return `${c.cls} ${c.area}${sub ? ' ' + sub : ''}${vol}`;
}

/** 不含册号的前缀，用于区分“缺册号”和“第 1 册” */
export function formatPrefix(c: CallNumber): string {
  const sub = c.subs.map((n) => `.${n}`).join(' ');
  return `${c.cls} ${c.area}${sub ? ' ' + sub : ''}`;
}

function cmpNum(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * 基准排序比较。规则依次为：字母类目 → 整数区（数值）→
 * 逐段细分（缺位最小）→ 册号（缺省最小，所以没册号的在 /1 之前）。
 */
export function compareCallNumber(a: CallNumber, b: CallNumber): number {
  if (a.cls !== b.cls) return a.cls < b.cls ? -1 : 1;
  const area = cmpNum(a.area, b.area);
  if (area !== 0) return area;
  const len = Math.max(a.subs.length, b.subs.length);
  for (let i = 0; i < len; i++) {
    const av = a.subs[i] ?? 0;
    const bv = b.subs[i] ?? 0;
    const r = cmpNum(av, bv);
    if (r !== 0) return r;
  }
  // 注意：长度相同、值相同才算细分相等；但缺位补 0 后值相等即同序，
  // 例如 .1 与 .1.0 视为同序（本样例不会制造这种歧义）。
  const av = a.volume === null ? -1 : a.volume;
  const bv = b.volume === null ? -1 : b.volume;
  return cmpNum(av, bv);
}

export function sameCallNumber(a: CallNumber, b: CallNumber): boolean {
  return compareCallNumber(a, b) === 0;
}

/** 两个编号第一个不同的段，用于“首先用哪段区分” */
export function firstDifferingSegment(
  a: CallNumber,
  b: CallNumber,
): { kind: SegmentKind; subIndex?: number } | null {
  if (a.cls !== b.cls) return { kind: 'class' };
  if (a.area !== b.area) return { kind: 'area' };
  const len = Math.max(a.subs.length, b.subs.length);
  for (let i = 0; i < len; i++) {
    const av = a.subs[i] ?? 0;
    const bv = b.subs[i] ?? 0;
    if (av !== bv) return { kind: 'sub', subIndex: i };
  }
  if (a.volume !== b.volume) return { kind: 'volume' };
  return null;
}

/**
 * 部分编号解析（看不清的标签）。
 * 数字段支持：完整数字 "19"、前缀 "1*"、整段任意 "*"；
 * 段留空 = 整段看不清；册号留空 = 任意，单独勾选“标签明确无册号”。
 */
export function parsePartial(raw: string): PartialCallNumber | null {
  const s = raw.trim().toUpperCase();
  if (!s) return null;
  // 只允许类目字母、数字、点、星号、斜杠和空白；其他字符（如 ?、中文）直接判无效
  if (/[^A-Z0-9.*\s/]/.test(s)) return null;
  const token = /(\d+\*|\d+|\*)/;
  const classM = /^([A-Z?*])?/.exec(s);
  const cls = classM && classM[1] && classM[1] !== '?' && classM[1] !== '*'
    ? classM[1]
    : null;

  const areaM = new RegExp(`^(?:[A-Z])?\\s*${token.source}?`).exec(s);
  const area = areaM && areaM[1] ? areaM[1] : null;
  if (!cls && !area) return null;

  // 注意分支顺序：\d+\* 必须在 \d+ 前面，否则 "2*" 会先被 \d+ 吃掉星号
  const subs: (string | null)[] = [];
  const subRe = /\.\s*(\d+\*|\d+|\*|)/g;
  let mm: RegExpExecArray | null;
  while ((mm = subRe.exec(s)) !== null) {
    const v = mm[1];
    subs.push(v === '' || v === undefined ? null : v);
  }

  const volM = /\/\s*(\d+)?/.exec(s);
  const volume = volM && volM[1] !== undefined ? Number(volM[1]) : null;
  const volumeAbsent = volM !== null && volM[1] === undefined;

  return { cls, area, subs, volume, volumeAbsent };
}

function tokenMatches(token: string | null, value: number): boolean {
  if (token === null) return true; // 整段看不清
  if (token === '*') return true;
  if (token.endsWith('*')) return String(value).startsWith(token.slice(0, -1));
  return value === Number(token);
}

/** 一本已上架的书是否符合这张部分标签 */
export function partialMatches(p: PartialCallNumber, c: CallNumber): boolean {
  if (p.cls !== null && p.cls !== c.cls) return false;
  if (!tokenMatches(p.area, c.area)) return false;
  for (let i = 0; i < p.subs.length; i++) {
    const tok = p.subs[i];
    if (tok === null) continue; // 这一位看不清，任意
    if (!tokenMatches(tok, c.subs[i] ?? 0)) return false;
  }
  if (p.volumeAbsent) {
    if (c.volume !== null) return false;
  } else if (p.volume !== null) {
    if (c.volume !== p.volume) return false;
  }
  return true;
}

/** 按分界列表决定一个编号属于第几层（0 = 最上层） */
export function layerIndexFor(c: CallNumber, splits: Split[]): number {
  let idx = 0;
  for (let i = 0; i < splits.length; i++) {
    if (compareCallNumber(c, splits[i].at) <= 0) return idx;
    idx += 1;
  }
  return idx;
}

/** 把编号压成可做 Map key 的规范字符串 */
export function callKey(c: CallNumber): string {
  return `${c.cls}|${c.area}|${c.subs.join('.')}|${c.volume === null ? '-' : c.volume}`;
}

export function describeSegment(kind: SegmentKind, subIndex?: number): string {
  switch (kind) {
    case 'class':
      return '字母类目';
    case 'area':
      return '整数区（按数值比，不按位数）';
    case 'sub':
      return `逐位细分号第 ${(subIndex ?? 0) + 1} 段（按数值比）`;
    case 'volume':
      return '册号（缺册号排在 /1 前面）';
  }
}
