// 身份一致性的唯一事实来源：
// 选择、路由、状态持久化、跨视图跳转全部只使用 canonical id 字符串。
// 严禁用展示名、行号、过滤后的下标或 fuzzy 匹配结果定位记录。

import type { CalibrationRecord } from './types';

/** 规范化搜索词：去首尾空白、合并内部空白、小写（中文不受影响） */
export function normalizeQuery(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** 把查询拆成 AND 令牌；每个令牌都必须命中检索字段 */
export function queryTokens(raw: string): string[] {
  const q = normalizeQuery(raw);
  return q ? q.split(' ').filter(Boolean) : [];
}

/** 记录的可检索文本（id 与 legacyCode 也在其中，保证稳定标识可直达搜索） */
export function searchHaystack(r: CalibrationRecord): string {
  return [
    r.id,
    r.legacyCode,
    r.name,
    r.item,
    r.unit,
    r.instrumentId,
    r.instrumentSerial,
    r.instrumentModel,
    r.batchId,
    r.organization,
    r.operator,
    r.certificateNo,
    r.calibratedAt,
  ]
    .join(' \u0001 ')
    .toLowerCase();
}

/** 严格的记录身份比较：仅比较 canonical id（区分大小写、不去前缀、不做近似） */
export function isSameRecord(a: string | null | undefined, b: string | null | undefined): boolean {
  return typeof a === 'string' && typeof b === 'string' && a.length > 0 && a === b;
}

/** 用 id 列表构建索引；重复 id 在固定数据中不应出现，出现时保留第一条并上报 */
export class RecordIndex {
  readonly byId: ReadonlyMap<string, CalibrationRecord>;
  readonly nameToIds: ReadonlyMap<string, string[]>;
  readonly instrumentToIds: ReadonlyMap<string, string[]>;
  readonly batchIds: string[];
  readonly duplicateIds: string[] = [];

  constructor(records: readonly CalibrationRecord[]) {
    const byId = new Map<string, CalibrationRecord>();
    const nameToIds = new Map<string, string[]>();
    const instrumentToIds = new Map<string, string[]>();
    const batches = new Set<string>();
    for (const r of records) {
      if (byId.has(r.id)) {
        this.duplicateIds.push(r.id);
        continue;
      }
      byId.set(r.id, r);
      const list = nameToIds.get(r.name);
      if (list) list.push(r.id);
      else nameToIds.set(r.name, [r.id]);
      const instList = instrumentToIds.get(r.instrumentId);
      if (instList) instList.push(r.id);
      else instrumentToIds.set(r.instrumentId, [r.id]);
      batches.add(r.batchId);
    }
    this.byId = byId;
    this.nameToIds = nameToIds;
    this.instrumentToIds = instrumentToIds;
    this.batchIds = [...batches].sort();
  }

  has(id: string | null | undefined): id is string {
    return typeof id === 'string' && id.length > 0 && this.byId.has(id);
  }

  get(id: string): CalibrationRecord | undefined {
    return this.byId.get(id);
  }

  /** 同名记录的全部稳定 id（用于详情面板的“同名记录”跳转，绝不自动择一） */
  sameNameIds(id: string): string[] {
    const r = this.byId.get(id);
    if (!r) return [];
    return this.nameToIds.get(r.name) ?? [id];
  }

  /** 同一台仪器的周期校准记录（展示名必然相同） */
  sameInstrumentIds(id: string): string[] {
    const r = this.byId.get(id);
    if (!r) return [];
    return this.instrumentToIds.get(r.instrumentId) ?? [id];
  }
}

/**
 * 近似标识区分：仅用于 UI 提示，不参与身份判定。
 * 返回两个 id 的编辑距离/前缀关系描述，帮助用户确认自己选的是哪一条。
 */
export function idRelation(a: string, b: string): 'equal' | 'prefix' | 'near' | 'distinct' {
  if (a === b) return 'equal';
  if (a.startsWith(b) || b.startsWith(a)) return 'prefix';
  const dist = levenshtein(a, b);
  return dist <= Math.max(2, Math.floor(Math.min(a.length, b.length) / 4)) ? 'near' : 'distinct';
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = new Array<number>(b.length + 1);
  let cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}
