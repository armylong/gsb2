import { MANUAL, type ManualNode } from '../data/manual';
import { findOccurrences, fingerprint, normalizeQuery } from './text';

/** 一条具体命中位置（文档顺序）。 */
export interface Hit {
  /** 全局唯一命中 id：`<ruleId>__p<段序号>__m<段内命中序号>` */
  id: string;
  nodeId: string;
  /** 模拟章节标记，如 1.2.1 */
  nodeCode: string;
  /** 从卷到条的三层路径 */
  path: ManualNode[];
  /** 完整折页路径文案，如「卷一 · 木作与量具 / 第一节 · 借用登记 / 第3条 · …」 */
  pathText: string;
  /** 短路径标记，如 `1.1.3` */
  codeText: string;
  paragraphIndex: number;
  /** 该命中在所在段落、针对当前查询的第几个出现（从 0 开始），链接用 */
  matchOrdinal: number;
  paragraphText: string;
  /** 命中在段落原文中的 UTF-16 区间 */
  start: number;
  end: number;
  matchedText: string;
  /** 附近原句摘录（已把换行压成空格） */
  snippet: string;
  /** 命中区间在 snippet 字符串中的起止 */
  snippetStart: number;
  snippetEnd: number;
  /** 段落指纹，链接校验过期用 */
  fp: string;
}

/** 链接里携带的模拟章节标记定位信息。 */
export interface MarkerRef {
  c: string;
  q: string;
  p: number;
  m: number;
  fp: string;
}

export type MarkerResolution =
  | { kind: 'hit'; hit: Hit; path: ManualNode[] }
  | { kind: 'chapter'; chapter: ManualNode; path: ManualNode[]; reason: 'missing' | 'not-rule' | 'expired-hit' };

const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];

export function cnOrdinal(n: number): string {
  if (n <= 0) return String(n);
  if (n <= 10) return CN_DIGITS[n];
  if (n < 20) return `十${n % 10 === 0 ? '' : CN_DIGITS[n % 10]}`;
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return `${CN_DIGITS[tens]}十${ones === 0 ? '' : CN_DIGITS[ones]}`;
}

/** 节点的层级序号称谓，例如 code '1.2.1' 的第 2 段 → 第一节。 */
export function nodeOrdinalLabel(node: ManualNode): string {
  const seg = Number(node.code.split('.')[node.level - 1] ?? '1');
  if (node.level === 1) return `卷${cnOrdinal(seg)}`;
  if (node.level === 2) return `第${cnOrdinal(seg)}节`;
  return `第${cnOrdinal(seg)}条`;
}

export function nodeFullLabel(node: ManualNode): string {
  return `${nodeOrdinalLabel(node)} · ${node.title}`;
}

export function pathTextOf(path: ManualNode[]): string {
  return path.map(nodeFullLabel).join(' / ');
}

export function hitId(nodeId: string, paragraphIndex: number, matchOrdinal: number): string {
  return `${nodeId}__p${paragraphIndex}__m${matchOrdinal}`;
}

export interface RuleEntry {
  node: ManualNode;
  path: ManualNode[];
}

/** 按文档顺序展开所有第 3 层「条」及其三层路径。 */
export function walkRules(nodes: ManualNode[], trail: ManualNode[] = []): RuleEntry[] {
  const out: RuleEntry[] = [];
  for (const node of nodes) {
    const path = [...trail, node];
    if (node.level === 3) out.push({ node, path });
    if (node.children?.length) out.push(...walkRules(node.children, path));
  }
  return out;
}

const SNIPPET_BEFORE = 20;
const SNIPPET_AFTER = 46;

function makeSnippet(paragraph: string, start: number, end: number): {
  snippet: string;
  snippetStart: number;
  snippetEnd: number;
} {
  const lo = Math.max(0, start - SNIPPET_BEFORE);
  const hi = Math.min(paragraph.length, end + SNIPPET_AFTER);
  // 不做任何会改变长度的空白折叠：摘录区间下标必须与原文字符串一致，
  // 视觉上的空白折叠交给 CSS；这样结果卡片里的高亮仍精确对得上原文。
  const excerpt = paragraph.slice(lo, hi);
  const leadingEllipsis = lo > 0 ? '…' : '';
  const trailingEllipsis = hi < paragraph.length ? '…' : '';
  const snippet = `${leadingEllipsis}${excerpt}${trailingEllipsis}`;
  const localStart = start - lo;
  const snippetStart = leadingEllipsis.length + localStart;
  return {
    snippet,
    snippetStart,
    snippetEnd: snippetStart + (end - start),
  };
}

/** 对整份文档执行页内搜索，返回按文档顺序排列的全部具体出现位置。 */
export function buildHits(doc: ManualNode[], rawQuery: string): Hit[] {
  const q = normalizeQuery(rawQuery);
  if (!q) return [];
  const hits: Hit[] = [];
  for (const { node, path } of walkRules(doc)) {
    const paragraphs = node.paragraphs ?? [];
    paragraphs.forEach((paragraphText, paragraphIndex) => {
      const occurrences = findOccurrences(paragraphText, q);
      occurrences.forEach((m, matchOrdinal) => {
        const snippetInfo = makeSnippet(paragraphText, m.start, m.end);
        hits.push({
          id: hitId(node.id, paragraphIndex, matchOrdinal),
          nodeId: node.id,
          nodeCode: node.code,
          path,
          pathText: pathTextOf(path),
          codeText: node.code,
          paragraphIndex,
          matchOrdinal,
          paragraphText,
          start: m.start,
          end: m.end,
          matchedText: m.text,
          ...snippetInfo,
          fp: fingerprint(paragraphText),
        });
      });
    });
  }
  return hits;
}

/** 按模拟章节标记（数字路径）查找节点及其路径。 */
export function findPathByCode(
  doc: ManualNode[],
  code: string,
  trail: ManualNode[] = [],
): { node: ManualNode; path: ManualNode[] } | null {
  for (const node of doc) {
    const path = [...trail, node];
    if (node.code === code.trim()) return { node, path };
    if (node.children?.length) {
      const found = findPathByCode(node.children, code, path);
      if (found) return found;
    }
  }
  return null;
}

export function firstRuleEntry(doc: ManualNode[] = MANUAL): RuleEntry {
  const rules = walkRules(doc);
  return rules[0];
}

/** 解析复制链接里的 hash 部分，例如 `#/hit?c=1.2.1&q=...&p=0&m=1&fp=xxxx`。 */
export function parseMarkerLink(hash: string): MarkerRef | null {
  const queryIndex = hash.indexOf('?');
  if (queryIndex === -1) return null;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(hash.slice(queryIndex + 1));
  } catch {
    return null;
  }
  const c = params.get('c');
  const q = params.get('q');
  if (!c || q == null) return null;
  const num = (key: string) => {
    const v = Number(params.get(key));
    return Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
  };
  return {
    c: c.trim(),
    q,
    p: num('p'),
    m: num('m'),
    fp: params.get('fp') ?? '',
  };
}

/** 由一条命中生成可复制的、含模拟章节标记的完整链接。 */
export function buildMarkerUrl(hit: Hit, rawQuery: string): string {
  const params = new URLSearchParams();
  params.set('c', hit.nodeCode);
  params.set('q', rawQuery);
  params.set('p', String(hit.paragraphIndex));
  params.set('m', String(hit.matchOrdinal));
  params.set('fp', hit.fp);
  const base =
    typeof window !== 'undefined' ? window.location.href.split('#')[0] : 'http://localhost/';
  return `${base}#/hit?${params.toString()}`;
}

/**
 * 还原标记。三种结果：
 *  - hit：章节与出现位置都有效，可精确还原；
 *  - chapter/missing：章节标记不存在（如 9.9.9），退回第一条可读条款；
 *  - chapter/not-rule：标记只指向卷/节，退回该章节本身；
 *  - chapter/expired-hit：章节还在，但段落指纹或序号对不上（内容过期/改动），
 *    退回展开该可读章节。
 */
export function resolveMarker(ref: MarkerRef, doc: ManualNode[], hits: Hit[]): MarkerResolution {
  const located = findPathByCode(doc, ref.c);
  if (!located) {
    const fallback = firstRuleEntry(doc);
    return { kind: 'chapter', chapter: fallback.node, path: fallback.path, reason: 'missing' };
  }
  const { node, path } = located;
  if (node.level !== 3 || !node.paragraphs) {
    return { kind: 'chapter', chapter: node, path, reason: 'not-rule' };
  }
  const target = hits.find(
    (h) =>
      h.nodeId === node.id &&
      h.paragraphIndex === ref.p &&
      h.matchOrdinal === ref.m,
  );
  if (target && (!ref.fp || target.fp === ref.fp)) {
    return { kind: 'hit', hit: target, path };
  }
  return { kind: 'chapter', chapter: node, path, reason: 'expired-hit' };
}

/** 生成结果列表里用的序号文案。 */
export function ordinalLabel(index: number): string {
  return `#${index + 1}`;
}
