/**
 * 纯函数搜索：分词（空格 / 标点切分，支持多词 AND）、
 * 在 名称 / 别称 / 关键词 / 描述 / 出处 各字段里找匹配区间并打分。
 * 不依赖 React，可被 selftest 直接验证。
 */

export type FieldKey = 'title' | 'alias' | 'keywords' | 'description' | 'source';

export interface Searchable {
  title: string;
  aliases?: string[];
  keywords?: string[];
  description?: string;
  sourceLabel?: string;
}

export interface FieldHit {
  field: FieldKey;
  /** 面向用户的字段名 */
  label: string;
  /** 原始文本（区间下标基于它；中英文混排下 toLowerCase 不改变长度） */
  text: string;
  ranges: Array<[number, number]>;
}

export interface MatchResult {
  score: number;
  tokens: string[];
  hits: FieldHit[];
}

const FIELD_WEIGHT: Record<FieldKey, number> = {
  title: 12,
  alias: 10,
  keywords: 7,
  description: 3,
  source: 1,
};

export const FIELD_LABEL: Record<FieldKey, string> = {
  title: '名称',
  alias: '别称',
  keywords: '关键词',
  description: '描述',
  source: '出处',
};

export function tokenize(raw: string): string[] {
  return raw
    .toLowerCase()
    .replace(/[，。、；：！？·/\\|,.;:!?<>()（）\[\]【】"'"'`~@#$%^&*=+]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

function findRanges(haystack: string, token: string, cap = 6): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let from = 0;
  while (ranges.length < cap) {
    const idx = haystack.indexOf(token, from);
    if (idx === -1) break;
    ranges.push([idx, idx + token.length]);
    from = idx + token.length;
  }
  return ranges;
}

function mergeRanges(ranges: Array<[number, number]>, incoming: Array<[number, number]>): void {
  for (const [s, e] of incoming) {
    const overlap = ranges.findIndex(([rs, re]) => s <= re && e >= rs);
    if (overlap === -1) {
      ranges.push([s, e]);
    } else {
      const [rs, re] = ranges[overlap];
      ranges[overlap] = [Math.min(rs, s), Math.max(re, e)];
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
}

interface FieldDef {
  field: FieldKey;
  text: string;
  lower: string;
}

/**
 * 返回匹配结果；任何一个词在所有字段中都找不到则返回 null（多词为 AND）。
 * 空查询返回 score 0、无 hits（调用方按「不过滤」处理）。
 */
export function matchQuery(rawQuery: string, item: Searchable): MatchResult | null {
  const tokens = tokenize(rawQuery);
  if (tokens.length === 0) return { score: 0, tokens: [], hits: [] };

  const fieldDefs: FieldDef[] = [
    { field: 'title', text: item.title, lower: item.title.toLowerCase() },
    ...(item.aliases ?? []).map((a) => ({ field: 'alias' as const, text: a, lower: a.toLowerCase() })),
    ...(item.keywords ?? []).map((k) => ({ field: 'keywords' as const, text: k, lower: k.toLowerCase() })),
    { field: 'description', text: item.description ?? '', lower: (item.description ?? '').toLowerCase() },
    { field: 'source', text: item.sourceLabel ?? '', lower: (item.sourceLabel ?? '').toLowerCase() },
  ];

  const hitMap = new Map<string, FieldHit>();
  const tokenScores: number[] = [];

  for (const token of tokens) {
    let best = 0;
    for (const def of fieldDefs) {
      const ranges = findRanges(def.lower, token);
      if (ranges.length === 0) continue;

      const key = `${def.field}::${def.text}`;
      let hit = hitMap.get(key);
      if (!hit) {
        hit = { field: def.field, label: FIELD_LABEL[def.field], text: def.text, ranges: [] };
        hitMap.set(key, hit);
      }
      mergeRanges(hit.ranges, ranges);

      let score = FIELD_WEIGHT[def.field] * 10;
      if (def.lower === token) score += 120;
      else if (def.lower.startsWith(token)) score += 50;
      best = Math.max(best, score);
    }
    if (best === 0) return null;
    tokenScores.push(best);
  }

  const hits = [...hitMap.values()].sort(
    (a, b) => FIELD_WEIGHT[b.field] - FIELD_WEIGHT[a.field] || a.text.localeCompare(b.text),
  );
  const score =
    tokenScores.reduce((sum, s) => sum + s, 0) + hits.reduce((sum, h) => sum + h.ranges.length, 0);

  return { score, tokens, hits };
}

/** 按相关度排序匹配项；未匹配的项被过滤。 */
export function rankMatches<T extends Searchable>(query: string, items: T[]): Array<T & { match: MatchResult }> {
  const out: Array<T & { match: MatchResult }> = [];
  for (const item of items) {
    const match = matchQuery(query, item);
    if (match) out.push({ ...item, match });
  }
  return out.sort((a, b) => b.match.score - a.match.score);
}

export interface TextPart {
  text: string;
  hit: boolean;
}

/** 把文本按命中区间切成片段，供 <mark> 高亮渲染。 */
export function highlightParts(text: string, ranges: Array<[number, number]> | undefined): TextPart[] {
  if (!ranges || ranges.length === 0) return [{ text, hit: false }];
  const parts: TextPart[] = [];
  let cursor = 0;
  for (const [s, e] of ranges) {
    if (s > cursor) parts.push({ text: text.slice(cursor, s), hit: false });
    parts.push({ text: text.slice(s, e), hit: true });
    cursor = e;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), hit: false });
  return parts;
}

/** 取一段文本围绕首个命中区间的摘要（用于匹配描述 / 别称时的副行）。 */
export function snippetAround(text: string, ranges: Array<[number, number]> | undefined, radius = 26): string {
  if (!ranges || ranges.length === 0) return text.length > 60 ? `${text.slice(0, 60)}…` : text;
  const [s] = ranges[0];
  const start = Math.max(0, s - radius);
  const end = Math.min(text.length, s + radius);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}
