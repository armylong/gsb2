/**
 * 阅读友好的文本归一化与命中定位。
 *
 * 匹配规则（对查询与正文做同一套归一化）：
 *  - 全角 ASCII（Ａ-Ｚ、ａ-ｚ、０-９、全角标点、全角空格）折叠为半角；
 *  - 常见 dash（– — −）折叠为 ASCII '-'；
 *  - 英文大小写统一（toLowerCase）；
 *  - 所有空白字符（空格 / Tab / 换行 / 全角空格 / NBSP…）从归一化串中剔除，
 *    于是「精密 测量」能命中「精密测量」，「150mm」能命中「150 mm」，
 *    喷涂警示里字间留空的「警 告」也能被「警告」命中。
 *
 * 关键：归一化时为每个保留下来的字符记录它在**原文 UTF-16 偏移**中的位置，
 * 因此归一化串上的匹配区间可以映射回原文区间，高亮永远覆盖原文真实字符
 * （包括匹配跨度内被跳过的空格），不会出现高亮与原文错位。
 */

export interface NormalizedText {
  /** 归一化后的字符串（用于 indexOf 匹配） */
  norm: string;
  /** norm[i] 对应原文的 UTF-16 起始偏移 */
  map: number[];
}

/** 把单个码位折叠成用于匹配的字符串（本项目语料中结果均为 1 个 UTF-16 码元）。 */
export function foldCodePoint(codePoint: number): string {
  // 全角 ASCII 区段 U+FF01..U+FF5E → 对应半角 U+0021..U+007E
  if (codePoint >= 0xff01 && codePoint <= 0xff5e) {
    return String.fromCodePoint(codePoint - 0xfee0).toLowerCase();
  }
  // 全角空格 U+3000 交给空白剔除逻辑
  // 常见长短横线 / 减号统一为 ASCII 连字符
  if (codePoint === 0x2013 || codePoint === 0x2014 || codePoint === 0x2012 || codePoint === 0x2212) {
    return '-';
  }
  return String.fromCodePoint(codePoint).toLowerCase();
}

function isWhitespaceCodePoint(codePoint: number): boolean {
  // \s 覆盖 ASCII 空白、U+3000 全角空格、U+00A0 NBSP 等
  return /\s/u.test(String.fromCodePoint(codePoint));
}

/** 构建带原文偏移映射的归一化文本。 */
export function normalizeWithMap(text: string): NormalizedText {
  let norm = '';
  const map: number[] = [];
  for (let i = 0; i < text.length;
    // 按码位遍历；i 始终是 UTF-16 偏移
  ) {
    const codePoint = text.codePointAt(i) ?? 0;
    const charLen = codePoint > 0xffff ? 2 : 1;
    if (!isWhitespaceCodePoint(codePoint)) {
      const folded = foldCodePoint(codePoint);
      for (const ch of folded) {
        norm += ch;
        map.push(i);
      }
    }
    i += charLen;
  }
  return { norm, map };
}

/** 只取归一化字符串（查询用；查询同样剔除空白、折叠全半角与大小写）。 */
export function normalizeQuery(query: string): string {
  return normalizeWithMap(query).norm;
}

export interface RawMatch {
  /** 归一化串中的起始下标 */
  nStart: number;
  /** 归一化串中的结束下标（不含） */
  nEnd: number;
  /** 原文中的起始 UTF-16 偏移（含） */
  start: number;
  /** 原文中的结束 UTF-16 偏移（不含） */
  end: number;
  /** 原文中被命中的真实片段（可能含被跳过的空格 / 被折叠的全角字符） */
  text: string;
}

/**
 * 在原文中找出查询的全部**非重叠**出现位置。
 * 查询为空（或归一化后为空，例如只有空格）时返回空数组。
 */
export function findOccurrences(text: string, normalizedQuery: string): RawMatch[] {
  if (!normalizedQuery) return [];
  const { norm, map } = normalizeWithMap(text);
  const matches: RawMatch[] = [];
  let from = 0;
  let idx = norm.indexOf(normalizedQuery, from);
  while (idx !== -1) {
    const nEnd = idx + normalizedQuery.length;
    const start = map[idx];
    // 末个归一化字符对应的原文偏移 + 其 UTF-16 长度（语料均为 BMP 字符，长度 1）
    const lastOrigIndex = map[nEnd - 1];
    const lastCodePoint = text.codePointAt(lastOrigIndex) ?? 0;
    const end = lastOrigIndex + (lastCodePoint > 0xffff ? 2 : 1);
    matches.push({ nStart: idx, nEnd, start, end, text: text.slice(start, end) });
    from = nEnd; // 非重叠；继续找下一处
    idx = norm.indexOf(normalizedQuery, from);
  }
  return matches;
}

/** djb2 短指纹，用于链接里校验段落是否过期。 */
export function fingerprint(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
}
