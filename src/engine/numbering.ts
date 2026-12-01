// 编号校对核心引擎：全部为纯函数，主稿预览与节选导出共用同一套计算。

import type {
  CiteGroup,
  CiteItem,
  DocState,
  MergeRecord,
  RefEntry,
  RefId,
  Section,
} from '../types';

/** 合并别名：mergedId -> 最终 canonical id（支持链式合并的闭包解析）。 */
export function buildAliasMap(merges: MergeRecord[]): Map<RefId, RefId> {
  const direct = new Map<RefId, RefId>();
  for (const m of merges) direct.set(m.mergedId, m.survivorId);

  const resolve = (id: RefId): RefId => {
    let cur = id;
    const seen = new Set<RefId>();
    while (direct.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = direct.get(cur)!;
    }
    return cur;
  };

  const aliases = new Map<RefId, RefId>();
  for (const mergedId of direct.keys()) aliases.set(mergedId, resolve(mergedId));
  return aliases;
}

/** 一组连续号码的游程，例如 [1,2,3,5] -> [{start:1,end:3}, {start:5,end:5}]。 */
export interface NumberRun {
  start: number;
  end: number;
  numbers: number[];
}

export function toRuns(numbers: number[]): NumberRun[] {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const runs: NumberRun[] = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j += 1;
    runs.push({ start: sorted[i], end: sorted[j], numbers: sorted.slice(i, j + 1) });
    i = j + 1;
  }
  return runs;
}

/** 把号码列表格式化为校对页/导出文本使用的标记：[3,4] -> “3-4”，[1,4] -> “1,4”。 */
export function formatNumberList(numbers: number[]): string {
  return toRuns(numbers)
    .map((run) => (run.start === run.end ? String(run.start) : `${run.start}-${run.end}`))
    .join(',');
}

export interface Occurrence {
  itemId: string;
  groupId: string;
  sectionId: string;
  paragraphId: string;
  sectionTitle: string;
  paragraphIndex: number;
  /** 该引用实例在遍历中的序号。 */
  ordinal: number;
}

export interface NumberedRef {
  /** canonical 书目 id（合并后为保留条目 id）。 */
  refId: RefId;
  number: number;
  entry: RefEntry;
  first: Occurrence;
  occurrences: Occurrence[];
}

export interface GroupItemState {
  item: CiteItem;
  rawRefId: RefId;
  canonicalRefId?: RefId;
  /** 解析成功时的当前编号；断链时为 undefined。 */
  number?: number;
  missing: boolean;
  /** 解析到的书目（活跃条目或墓碑），用于提示。 */
  entry?: RefEntry;
  isMergedAlias: boolean;
}

export interface GroupView {
  group: CiteGroup;
  sectionId: string;
  paragraphId: string;
  items: GroupItemState[];
  /** 组内可解析号码（升序去重前的原始顺序保留在 items 里）。 */
  numbers: number[];
  /** 可直接用于渲染的游程。 */
  runs: NumberRun[];
  /** 组标记的文本，如 “3-4” 或 “1,4”；纯断链时为空串。 */
  label: string;
}

export interface MissingCitation {
  item: CiteItem;
  rawRefId: RefId;
  /** 墓碑里保留的被删资料信息（种子样例有；用户场景可能没有）。 */
  tombstone?: RefEntry;
  occurrence: Occurrence;
}

export interface NumberingResult {
  /** 按首次出现顺序排列的已编号资料。 */
  numbered: NumberedRef[];
  numberByRef: Map<RefId, number>;
  firstByRef: Map<RefId, Occurrence>;
  occurrencesByItem: Map<string, Occurrence>;
  groups: Map<string, GroupView>;
  missing: MissingCitation[];
  /** 所有引用实例总数（含断链）。 */
  totalItems: number;
  /** 成功解析并编号的引用实例数。 */
  resolvedItems: number;
}

export interface ComputeOptions {
  /** 要参与编号的章节（调用方负责顺序与隐藏过滤；导出时传选中章节）。 */
  sections: Section[];
  refs: RefEntry[];
  deletedRefs?: RefEntry[];
  merges?: MergeRecord[];
}

/**
 * 核心计算：按传入章节的当前顺序遍历，
 * 每条 canonical 资料在第一次被引用时获得递增编号；
 * 同一条资料的后续引用复用同一编号；同组多引按号码游程决定范围显示。
 */
export function computeNumbering({
  sections,
  refs,
  deletedRefs = [],
  merges = [],
}: ComputeOptions): NumberingResult {
  const aliases = buildAliasMap(merges);
  const activeById = new Map<RefId, RefEntry>(refs.map((r) => [r.id, r]));
  const tombstoneById = new Map<RefId, RefEntry>(deletedRefs.map((r) => [r.id, r]));

  const numberByRef = new Map<RefId, number>();
  const firstByRef = new Map<RefId, Occurrence>();
  const occurrencesByItem = new Map<string, Occurrence>();
  const occurrencesByCanonical = new Map<RefId, Occurrence[]>();
  const groups = new Map<string, GroupView>();
  const missing: MissingCitation[] = [];

  const numbered: NumberedRef[] = [];
  let totalItems = 0;
  let resolvedItems = 0;
  let ordinal = 0;

  for (const section of sections) {
    section.paragraphs.forEach((paragraph, paragraphIndex) => {
      for (const segment of paragraph.segments) {
        if (segment.kind !== 'cite') continue;
        const group = segment;
        const itemStates: GroupItemState[] = [];
        const groupNumbers: number[] = [];

        for (const item of group.items) {
          totalItems += 1;
          const occurrence: Occurrence = {
            itemId: item.id,
            groupId: group.id,
            sectionId: section.id,
            paragraphId: paragraph.id,
            sectionTitle: section.title,
            paragraphIndex,
            ordinal: ordinal++,
          };
          occurrencesByItem.set(item.id, occurrence);

          const rawRefId = item.refId;
          const canonicalRefId = aliases.get(rawRefId) ?? rawRefId;
          const entry = activeById.get(canonicalRefId) ?? activeById.get(rawRefId);

          if (entry) {
            resolvedItems += 1;
            let number = numberByRef.get(canonicalRefId);
            if (number === undefined) {
              number = numbered.length + 1;
              numberByRef.set(canonicalRefId, number);
              firstByRef.set(canonicalRefId, occurrence);
              const nr: NumberedRef = {
                refId: canonicalRefId,
                number,
                entry,
                first: occurrence,
                occurrences: [],
              };
              numbered.push(nr);
              occurrencesByCanonical.set(canonicalRefId, nr.occurrences);
            }
            const occList = occurrencesByCanonical.get(canonicalRefId)!;
            occList.push(occurrence);
            groupNumbers.push(number);
            itemStates.push({
              item,
              rawRefId,
              canonicalRefId,
              number,
              missing: false,
              entry,
              isMergedAlias: canonicalRefId !== rawRefId,
            });
          } else {
            const tombstone = tombstoneById.get(rawRefId) ?? tombstoneById.get(canonicalRefId);
            missing.push({ item, rawRefId, tombstone, occurrence });
            itemStates.push({
              item,
              rawRefId,
              canonicalRefId,
              missing: true,
              entry: tombstone,
              isMergedAlias: false,
            });
          }
        }

        const runs = toRuns(groupNumbers);
        groups.set(group.id, {
          group,
          sectionId: section.id,
          paragraphId: paragraph.id,
          items: itemStates,
          numbers: [...groupNumbers],
          runs,
          label: formatNumberList(groupNumbers),
        });
      }
    });
  }

  return {
    numbered,
    numberByRef,
    firstByRef,
    occurrencesByItem,
    groups,
    missing,
    totalItems,
    resolvedItems,
  };
}

/** 两条书目是否“书名、作者、版次、年份、出版社”一致（用于疑似重复判定）。 */
export function isSameEdition(a: RefEntry, b: RefEntry): boolean {
  const norm = (s: string) => s.trim().replace(/\s+/g, '');
  return (
    norm(a.title) === norm(b.title) &&
    norm(a.author) === norm(b.author) &&
    norm(a.edition) === norm(b.edition) &&
    norm(a.year) === norm(b.year) &&
    norm(a.publisher) === norm(b.publisher)
  );
}

/** 找出同名但版次不同的书目分组（需求 3 的区分提示）。 */
export function findSameTitleDifferentEdition(refs: RefEntry[]): RefEntry[][] {
  const byTitle = new Map<string, RefEntry[]>();
  for (const r of refs) {
    const key = r.title.trim().replace(/\s+/g, '');
    const list = byTitle.get(key) ?? [];
    list.push(r);
    byTitle.set(key, list);
  }
  const groups: RefEntry[][] = [];
  for (const list of byTitle.values()) {
    const editions = new Set(list.map((r) => r.edition.trim()));
    if (list.length > 1 && editions.size > 1) groups.push(list);
  }
  return groups;
}

/** 找出字段完全一致的疑似重复对（需求 4 的默认合并对象）。 */
export function findDuplicatePairs(refs: RefEntry[]): Array<[RefEntry, RefEntry]> {
  const pairs: Array<[RefEntry, RefEntry]> = [];
  for (let i = 0; i < refs.length; i += 1) {
    for (let j = i + 1; j < refs.length; j += 1) {
      if (isSameEdition(refs[i], refs[j])) pairs.push([refs[i], refs[j]]);
    }
  }
  return pairs;
}

/** 列出引用了指定书目 id（含合并别名指向）的全部引用实例，供合并预览使用。 */
export function findAffectedCitations(
  doc: DocState,
  ids: RefId[],
): Array<{ item: CiteItem; occurrence: Occurrence; currentNumber?: number }> {
  const target = new Set(ids);
  const result = computeNumbering({
    sections: doc.sections.filter((s) => !s.hidden),
    refs: doc.refs,
    deletedRefs: doc.deletedRefs,
    merges: doc.merges,
  });
  const out: Array<{ item: CiteItem; occurrence: Occurrence; currentNumber?: number }> = [];
  for (const section of doc.sections) {
    for (const paragraph of section.paragraphs) {
      for (const seg of paragraph.segments) {
        if (seg.kind !== 'cite') continue;
        for (const item of seg.items) {
          const canonical = result.numberByRef.has(item.refId)
            ? item.refId
            : (buildAliasMap(doc.merges).get(item.refId) ?? item.refId);
          if (target.has(item.refId) || target.has(canonical)) {
            const occ = result.occurrencesByItem.get(item.id) ?? {
              itemId: item.id,
              groupId: seg.id,
              sectionId: section.id,
              paragraphId: paragraph.id,
              sectionTitle: section.title,
              paragraphIndex: section.paragraphs.indexOf(paragraph),
              ordinal: -1,
            };
            const groupView = result.groups.get(seg.id);
            const state = groupView?.items.find((x) => x.item.id === item.id);
            out.push({ item, occurrence: occ, currentNumber: state?.number });
          }
        }
      }
    }
  }
  return out;
}

/** 生成书目条目文本（导出 Markdown 用）。 */
export function formatRefEntry(entry: RefEntry, number: number): string {
  const edition = entry.edition ? `，${entry.edition}` : '';
  const isbn = entry.isbn && entry.isbn !== '—' ? ` ISBN ${entry.isbn}` : '';
  return `[${number}] ${entry.author}：《${entry.title}》${edition}。${entry.publisher}，${entry.year}。${isbn}`;
}
