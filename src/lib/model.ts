/**
 * 领域逻辑：列对应、日期/读数读法、行分类、两稿合并与冲突、导出构建与回对自检。
 * 全部为纯函数，React 用 useMemo 派生；scripts/verify-roundtrip.ts 也直接复用本文件。
 */
import { parseCSV, stringifyCSV, type CsvParseResult, type CsvRecord } from './csv';

export type SourceId = 'A' | 'B';
export const SOURCE_IDS: SourceId[] = ['A', 'B'];

export type RoleKey = 'date' | 'sample' | 'reading';
export const ROLE_KEYS: RoleKey[] = ['date', 'sample', 'reading'];
export const ROLE_LABEL: Record<RoleKey, string> = {
  date: '日期',
  sample: '样品号',
  reading: '读数',
};

export type RoleMapping = Record<RoleKey, number | null>;

export type DateMode = 'auto' | 'ymd' | 'mdy' | 'raw';
export type ReadingMode = 'auto' | 'strict' | 'integer';

export interface DateModeOption {
  value: DateMode;
  label: string;
  desc: string;
  example: string;
}

export const DATE_MODES: DateModeOption[] = [
  { value: 'auto', label: '自动识别（推荐）', desc: '年-月-日、年/月/日、年月日、月/日/年 都试', example: '2026-05-08 / 2026/5/8 / 2026年5月8日' },
  { value: 'ymd', label: '年仅在前（年-月-日）', desc: '只接受 2026-05-08、2026/5/8、2026年5月8日 这类', example: '2026年5月8日' },
  { value: 'mdy', label: '月/日/年', desc: '按美式顺序解析，如 5/8/2026 = 2026-05-08', example: '5/8/2026' },
  { value: 'raw', label: '保留原文当日期键', desc: '不做日期校验，原文去空格后直接作为合并键', example: '2026.05.08（原样）' },
];

export interface ReadingModeOption {
  value: ReadingMode;
  label: string;
  desc: string;
  example: string;
}

export const READING_MODES: ReadingModeOption[] = [
  { value: 'auto', label: '自动取数（推荐）', desc: '去空格/千分位后取数值；带单位或中文后缀时提取开头数字', example: '12.4、0.0、15.2mg/L、1,234.5' },
  { value: 'strict', label: '严格数值', desc: '整格必须是数字（可小数/负号），任何文字都算看不懂', example: '12.4 / -0.5' },
  { value: 'integer', label: '仅整数', desc: '整格必须是整数，小数读数会被判为看不懂', example: '12 / 0' },
];

export interface SourceConfig {
  id: SourceId;
  label: string;
  rawText: string;
  fileName: string | null;
  encoding: 'utf-8' | 'gbk';
  /** null 表示使用自动猜测的分隔符；否则为用户手动指定的实际字符 */
  delimiterOverride: string | null;
  mapping: RoleMapping;
  dateMode: DateMode;
  readingMode: ReadingMode;
}

export function createSource(id: SourceId): SourceConfig {
  return {
    id,
    label: id === 'A' ? '稿 A（样稿甲）' : '稿 B（样稿乙）',
    rawText: '',
    fileName: null,
    encoding: 'utf-8',
    delimiterOverride: null,
    mapping: { date: null, sample: null, reading: null },
    dateMode: 'auto',
    readingMode: 'auto',
  };
}

export function effectiveDelimiter(source: SourceConfig, parsed: CsvParseResult | null, guessed: string): string {
  if (source.delimiterOverride !== null) return source.delimiterOverride;
  return parsed?.delimiter ?? guessed;
}

/* ---------------- 读法解释 ---------------- */

export interface DateInterpretation {
  status: 'ok' | 'empty' | 'bad';
  /** 规范化后的 ISO 日期 YYYY-MM-DD；raw 模式下为原文 */
  key: string | null;
  display: string;
}

function pad2(v: number): string {
  return String(v).padStart(2, '0');
}

function validYmd(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

export function interpretDate(raw: string, mode: DateMode): DateInterpretation {
  const s = raw.trim();
  if (s === '') return { status: 'empty', key: null, display: '' };
  if (mode === 'raw') return { status: 'ok', key: s, display: s };

  const tryYmd = (y: number, m: number, d: number): DateInterpretation => {
    const iso = validYmd(y, m, d);
    return iso
      ? { status: 'ok', key: iso, display: iso }
      : { status: 'bad', key: null, display: s };
  };

  const cn = /^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?$/.exec(s);
  if (cn) return tryYmd(Number(cn[1]), Number(cn[2]), Number(cn[3]));

  const ymdSep = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (ymdSep && (mode === 'auto' || mode === 'ymd')) {
    return tryYmd(Number(ymdSep[1]), Number(ymdSep[2]), Number(ymdSep[3]));
  }

  const mdySep = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (mdySep && (mode === 'auto' || mode === 'mdy')) {
    return tryYmd(Number(mdySep[3]), Number(mdySep[1]), Number(mdySep[2]));
  }

  // auto 下若数字顺序像 ymd 但日期非法（如 2026-02-30），明确判错而不是换一种解释
  if (mode === 'auto' && ymdSep) return tryYmd(Number(ymdSep[1]), Number(ymdSep[2]), Number(ymdSep[3]));

  return { status: 'bad', key: null, display: s };
}

export interface ReadingInterpretation {
  status: 'ok' | 'zero' | 'empty' | 'bad';
  value: number | null;
  display: string;
  note?: string;
}

export function interpretReading(raw: string, mode: ReadingMode): ReadingInterpretation {
  const s = raw.trim();
  if (s === '') return { status: 'empty', value: null, display: '' };

  const numericOnly = (t: string): number | null => {
    if (/^[+-]?\d+(\.\d+)?$/.test(t) || /^[+-]?\.\d+$/.test(t)) {
      const v = Number(t);
      return Number.isFinite(v) ? v : null;
    }
    return null;
  };

  if (mode === 'strict') {
    const v = numericOnly(s.replace(/\s+/g, ''));
    if (v === null) return { status: 'bad', value: null, display: s };
    return v === 0 ? { status: 'zero', value: 0, display: s } : { status: 'ok', value: v, display: s };
  }

  if (mode === 'integer') {
    if (/^[+-]?\d+$/.test(s.replace(/\s+/g, ''))) {
      const v = Number(s.replace(/\s+/g, ''));
      return v === 0 ? { status: 'zero', value: 0, display: s } : { status: 'ok', value: v, display: s };
    }
    return { status: 'bad', value: null, display: s };
  }

  // auto：去空白与千分位后先整格试数值，再尝试提取开头数字（带单位/后缀）
  const compact = s.replace(/[\s　]/g, '').replace(/,/g, '');
  const exact = numericOnly(compact);
  if (exact !== null) {
    return exact === 0
      ? { status: 'zero', value: 0, display: s }
      : { status: 'ok', value: exact, display: s };
  }
  const leading = /^[+-]?\d+(?:\.\d+)?/.exec(compact);
  if (leading) {
    const v = Number(leading[0]);
    if (Number.isFinite(v)) {
      return v === 0
        ? { status: 'zero', value: 0, display: s, note: '含文字后缀，已提取开头数值' }
        : { status: 'ok', value: v, display: s, note: '含单位/文字，已提取开头数值' };
    }
  }
  return { status: 'bad', value: null, display: s };
}

/* ---------------- 表头与列对应 ---------------- */

/** 第一个非空白记录即表头（兼容文件开头有空行的情况）。 */
export function headerRecord(parsed: CsvParseResult): CsvRecord | null {
  return parsed.records.find((r) => !r.isBlankLine) ?? null;
}

export function headerFields(parsed: CsvParseResult): string[] {
  return headerRecord(parsed)?.fields ?? [];
}

function normalizeHeader(name: string): string {
  return name.replace(/^﻿/, '').trim().replace(/\s+/g, '').toLowerCase();
}

const HEADER_PATTERNS: Record<RoleKey, RegExp[]> = {
  date: [/日期/, /^date$/, /day/, /时间/, /采集日/],
  sample: [/样品/, /样本/, /样号/, /样品号/, /样本号/, /编号/, /^sample/, /^id$/, /序号?/],
  reading: [/读数/, /测量值/, /测定值/, /检测值/, /数值/, /结果/, /^value$/, /reading/, /measure/, /result/],
};

/** 按列名自动建议对应；重名列取第一个匹配的列位（用户可按实际列位改选）。 */
export function suggestMapping(header: string[]): RoleMapping {
  const mapping: RoleMapping = { date: null, sample: null, reading: null };
  const used = new Set<number>();
  (Object.keys(HEADER_PATTERNS) as RoleKey[]).forEach((role) => {
    for (const pattern of HEADER_PATTERNS[role]) {
      const idx = header.findIndex((name, i) => !used.has(i) && pattern.test(normalizeHeader(name)));
      if (idx >= 0) {
        mapping[role] = idx;
        used.add(idx);
        break;
      }
    }
  });
  return mapping;
}

export interface ColumnOption {
  index: number; // 0-based 列位
  positionLabel: string; // 第 1 列
  name: string; // 表头原名（可能为空）
  duplicateOrdinal: number | null; // 同名第几个（1-based）
  example: string; // 第一条数据行的示例值
}

export function buildColumnOptions(parsed: CsvParseResult): ColumnOption[] {
  const header = headerFields(parsed);
  const firstData = parsed.records.find((r) => !r.isBlankLine && r.index !== headerRecord(parsed)?.index);
  const nameCounts = new Map<string, number>();
  header.forEach((name) => nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1));
  const seenName = new Map<string, number>();
  return header.map((name, index) => {
    const dup = (nameCounts.get(name) ?? 0) > 1 ? (seenName.get(name) ?? 0) + 1 : null;
    seenName.set(name, (seenName.get(name) ?? 0) + 1);
    return {
      index,
      positionLabel: `第 ${index + 1} 列`,
      name,
      duplicateOrdinal: dup,
      example: firstData?.fields[index] ?? '',
    };
  });
}

export interface CarryInfo {
  role: RoleKey;
  oldIndex: number | null;
  oldHeader: string | null;
  oldHeaderNormalized: string;
  positionExists: boolean;
  headerAtOldPosition: string | null;
  identical: boolean;
  nameMatchIndex: number | null;
  status: 'old-unmapped' | 'identical' | 'position-name-mismatch' | 'position-missing';
}

/** 切换样稿时，把旧稿的对应放到当前稿的列结构上逐一核对。 */
export function carryMapping(fromMapping: RoleMapping, fromHeader: string[], toHeader: string[]): CarryInfo[] {
  return ROLE_KEYS.map((role) => {
    const oldIndex = fromMapping[role];
    const oldHeader = oldIndex !== null ? fromHeader[oldIndex] ?? null : null;
    const oldHeaderNormalized = oldHeader ? normalizeHeader(oldHeader) : '';
    const positionExists = oldIndex !== null && oldIndex < toHeader.length;
    const headerAtOldPosition = positionExists && oldIndex !== null ? toHeader[oldIndex] ?? '' : null;
    const identical =
      oldIndex !== null && positionExists && normalizeHeader(headerAtOldPosition ?? '') === oldHeaderNormalized &&
      oldHeaderNormalized !== '';
    let nameMatchIndex: number | null = null;
    if (oldHeaderNormalized) {
      nameMatchIndex = toHeader.findIndex((h) => normalizeHeader(h) === oldHeaderNormalized);
      if (nameMatchIndex < 0) nameMatchIndex = null;
    }
    const status: CarryInfo['status'] =
      oldIndex === null
        ? 'old-unmapped'
        : !positionExists
          ? 'position-missing'
          : identical
            ? 'identical'
            : 'position-name-mismatch';
    return {
      role,
      oldIndex,
      oldHeader,
      oldHeaderNormalized,
      positionExists,
      headerAtOldPosition,
      identical,
      nameMatchIndex,
      status,
    };
  });
}

/** 按列名在当前稿中重新对应（找不到的角色保留 null）。 */
export function mappingByHeaderName(fromMapping: RoleMapping, fromHeader: string[], toHeader: string[]): RoleMapping {
  const carry = carryMapping(fromMapping, fromHeader, toHeader);
  const next: RoleMapping = { date: null, sample: null, reading: null };
  for (const info of carry) {
    next[info.role] = info.nameMatchIndex ?? null;
  }
  return next;
}

/* ---------------- 行评估与分类 ---------------- */

export type RowCategory =
  | 'blank-line'
  | 'not-mapped'
  | 'bad-date'
  | 'empty-sample'
  | 'empty-reading'
  | 'bad-reading'
  | 'zero'
  | 'valid';

export const CATEGORY_LABEL: Record<RowCategory, string> = {
  'blank-line': '空白行',
  'not-mapped': '列未对应',
  'bad-date': '日期异常/为空',
  'empty-sample': '样品号为空',
  'empty-reading': '读数为空',
  'bad-reading': '读数看不懂',
  zero: '真的零',
  valid: '有效行',
};

export interface RowAssessment {
  key: string;
  sourceId: SourceId;
  record: CsvRecord;
  dateRaw: string;
  sampleRaw: string;
  readingRaw: string;
  date: DateInterpretation;
  reading: ReadingInterpretation;
  sampleValue: string;
  mappingComplete: boolean;
  /** 对应列位超出本行字段数（分隔符/列结构变化导致） */
  columnOutOfRange: boolean;
  category: RowCategory;
  reasons: string[];
  incomeable: boolean;
}

export interface SourceBundle {
  source: SourceConfig;
  parsed: CsvParseResult | null;
  guessedDelimiter: string;
}

export function assessSource(bundle: SourceBundle): RowAssessment[] {
  const { source, parsed } = bundle;
  if (!parsed || source.rawText === '') return [];
  const header = headerFields(parsed);
  const headerRec = headerRecord(parsed);
  const mapping = source.mapping;

  const mappingComplete = ROLE_KEYS.every((r) => mapping[r] !== null);
  const maxHeaderIndex = header.length - 1;

  return parsed.records
    .filter((r) => r.index !== headerRec?.index) // 表头不参与数据评估
    .map((record) => {
      const getCell = (role: RoleKey): string => {
        const idx = mapping[role];
        if (idx === null) return '';
        return record.fields[idx] ?? '';
      };
      const dateRaw = getCell('date');
      const sampleRaw = getCell('sample');
      const readingRaw = getCell('reading');
      const date = interpretDate(dateRaw, source.dateMode);
      const reading = interpretReading(readingRaw, source.readingMode);
      const sampleValue = sampleRaw.trim();

      const columnOutOfRange = ROLE_KEYS.some((r) => {
        const idx = mapping[r];
        // 只有对应列位超出表头宽度才是配置错误；短行/空白行字段少属于数据本身
        return idx !== null && idx > maxHeaderIndex;
      });

      const reasons: string[] = [];
      if (record.isBlankLine) {
        reasons.push(
          `空白行（物理第 ${record.startLine}${record.endLine !== record.startLine ? `–${record.endLine}` : ''} 行）：空行不是数据记录，不参与导入`,
        );
      } else {
        if (!mappingComplete) {
          const missing = ROLE_KEYS.filter((r) => mapping[r] === null).map((r) => ROLE_LABEL[r]);
          reasons.push(`尚未对应：${missing.join('、')}`);
        }
        if (columnOutOfRange) reasons.push('所选列位超出当前分隔结果的表头列数（分隔符可能猜错）');
        if (date.status === 'empty') reasons.push('日期为空');
        if (date.status === 'bad') reasons.push(`日期无法识别：「${dateRaw.trim()}」`);
        if (sampleValue === '') reasons.push('样品号为空');
        if (reading.status === 'empty') reasons.push('读数为空');
        if (reading.status === 'bad') reasons.push(`读数无法识别：「${readingRaw.trim()}」`);
        if (reading.status === 'zero') reasons.push('读数为真零（0）');
        if (reading.note) reasons.push(reading.note);
      }

      let category: RowCategory;
      if (record.isBlankLine) {
        category = 'blank-line';
      } else if (!mappingComplete || columnOutOfRange) {
        category = 'not-mapped';
      } else if (date.status !== 'ok') {
        category = 'bad-date';
      } else if (sampleValue === '') {
        category = 'empty-sample';
      } else if (reading.status === 'empty') {
        category = 'empty-reading';
      } else if (reading.status === 'bad') {
        category = 'bad-reading';
      } else if (reading.status === 'zero') {
        category = 'zero';
      } else {
        category = 'valid';
      }

      const incomeable =
        mappingComplete &&
        !columnOutOfRange &&
        date.status === 'ok' &&
        sampleValue !== '' &&
        (reading.status === 'ok' || reading.status === 'zero');

      return {
        key: `${source.id}:${record.index}`,
        sourceId: source.id,
        record,
        dateRaw,
        sampleRaw,
        readingRaw,
        date,
        reading,
        sampleValue,
        mappingComplete,
        columnOutOfRange,
        category,
        reasons,
        incomeable,
      };
    });
}

export interface AssessmentSummary {
  dataRecords: number;
  blankLines: number;
  incomeable: number;
  zero: number;
  emptyReading: number;
  badReading: number;
  badDate: number;
  emptySample: number;
  notMapped: number;
  byCategory: Record<RowCategory, number>;
}

export function summarize(assessments: RowAssessment[]): AssessmentSummary {
  const byCategory = {
    'blank-line': 0,
    'not-mapped': 0,
    'bad-date': 0,
    'empty-sample': 0,
    'empty-reading': 0,
    'bad-reading': 0,
    zero: 0,
    valid: 0,
  } as Record<RowCategory, number>;
  for (const a of assessments) byCategory[a.category] += 1;
  return {
    dataRecords: assessments.length,
    blankLines: byCategory['blank-line'],
    incomeable: byCategory.valid + byCategory.zero,
    zero: byCategory.zero,
    emptyReading: byCategory['empty-reading'],
    badReading: byCategory['bad-reading'],
    badDate: byCategory['bad-date'],
    emptySample: byCategory['empty-sample'],
    notMapped: byCategory['not-mapped'],
    byCategory,
  };
}

/* ---------------- 合并与冲突 ---------------- */

export interface MergedEntry {
  id: string; // 与 RowAssessment.key 相同
  sourceId: SourceId;
  sourceLabel: string;
  fileName: string | null;
  recordIndex: number;
  startLine: number;
  endLine: number;
  rawRecord: string;
  dateKey: string;
  dateDisplay: string;
  sampleKey: string;
  sampleDisplay: string;
  readingValue: number;
  readingRaw: string;
  groupId: string;
}

export interface ConflictGroup {
  groupId: string;
  dateDisplay: string;
  sampleDisplay: string;
  entries: MergedEntry[];
  distinctValues: number[];
}

export type ExcludedKind = 'parse-issue' | 'conflict-loser' | 'conflict-pending';

export interface ExcludedItem {
  id: string;
  sourceId: SourceId;
  sourceLabel: string;
  fileName: string | null;
  kind: ExcludedKind;
  category: RowCategory | 'conflict';
  reason: string;
  recordIndex: number | null;
  startLine: number | null;
  endLine: number | null;
  dateRaw: string;
  sampleRaw: string;
  readingRaw: string;
  rawRecord: string;
}

export interface MergeModel {
  entries: MergedEntry[];
  groups: ConflictGroup[];
  conflicts: ConflictGroup[];
  duplicateConsistentGroups: number;
  accepted: MergedEntry[];
  excluded: ExcludedItem[];
  resolvedCount: number;
}

function sampleKeyOf(s: string): string {
  return s.trim().replace(/\s+/g, ' ').normalize('NFKC').toUpperCase();
}

export function buildMerge(
  bundles: SourceBundle[],
  assessmentsBySource: Record<SourceId, RowAssessment[]>,
  decisions: Record<string, string>,
): MergeModel {
  const entries: MergedEntry[] = [];
  for (const bundle of bundles) {
    const list = assessmentsBySource[bundle.source.id] ?? [];
    for (const a of list) {
      if (!a.incomeable) continue;
      const dateKey = a.date.key ?? a.date.display;
      const sampleKey = sampleKeyOf(a.sampleValue);
      entries.push({
        id: a.key,
        sourceId: bundle.source.id,
        sourceLabel: bundle.source.label,
        fileName: bundle.source.fileName,
        recordIndex: a.record.index,
        startLine: a.record.startLine,
        endLine: a.record.endLine,
        rawRecord: a.record.raw,
        dateKey,
        dateDisplay: a.date.display,
        sampleKey,
        sampleDisplay: a.sampleValue,
        readingValue: a.reading.value ?? Number.NaN,
        readingRaw: a.readingRaw.trim(),
        groupId: `${dateKey}||${sampleKey}`,
      });
    }
  }

  const groupMap = new Map<string, MergedEntry[]>();
  for (const e of entries) {
    const arr = groupMap.get(e.groupId) ?? [];
    arr.push(e);
    groupMap.set(e.groupId, arr);
  }

  const groups: ConflictGroup[] = [];
  const conflicts: ConflictGroup[] = [];
  let duplicateConsistentGroups = 0;

  for (const [groupId, groupEntries] of groupMap) {
    const values = Array.from(new Set(groupEntries.map((e) => e.readingValue))).sort((x, y) => x - y);
    const group: ConflictGroup = {
      groupId,
      dateDisplay: groupEntries[0]!.dateDisplay,
      sampleDisplay: groupEntries[0]!.sampleDisplay,
      entries: groupEntries,
      distinctValues: values,
    };
    groups.push(group);
    if (values.length > 1) conflicts.push(group);
    else if (groupEntries.length > 1) duplicateConsistentGroups += 1;
  }

  conflicts.sort((a, b) => {
    if (a.dateDisplay !== b.dateDisplay) return a.dateDisplay < b.dateDisplay ? -1 : 1;
    return a.sampleDisplay < b.sampleDisplay ? -1 : a.sampleDisplay > b.sampleDisplay ? 1 : 0;
  });

  const accepted: MergedEntry[] = [];
  const excluded: ExcludedItem[] = [];

  // 1) 所有未收入的行评估项（空值 / 零以外的异常 / 空白行 / 未对应）
  for (const bundle of bundles) {
    const list = assessmentsBySource[bundle.source.id] ?? [];
    for (const a of list) {
      if (a.incomeable) continue;
      excluded.push({
        id: `ex:${a.key}`,
        sourceId: bundle.source.id,
        sourceLabel: bundle.source.label,
        fileName: bundle.source.fileName,
        kind: 'parse-issue',
        category: a.category,
        reason: a.reasons.join('；') || CATEGORY_LABEL[a.category],
        recordIndex: a.record.index,
        startLine: a.record.startLine,
        endLine: a.record.endLine,
        dateRaw: a.dateRaw,
        sampleRaw: a.sampleRaw,
        readingRaw: a.readingRaw,
        rawRecord: a.record.raw,
      });
    }
  }

  // 2) 冲突组按决定取舍；未决定的组整体暂不收入并进入清单
  let resolvedCount = 0;
  for (const g of conflicts) {
    const decidedId = decisions[g.groupId] ?? null;
    const winner = decidedId ? g.entries.find((e) => e.id === decidedId) ?? null : null;
    if (winner) {
      resolvedCount += 1;
      accepted.push(winner);
      for (const e of g.entries) {
        if (e.id === winner.id) continue;
        excluded.push({
          id: `ex:${e.id}:loser`,
          sourceId: e.sourceId,
          sourceLabel: e.sourceLabel,
          fileName: e.fileName,
          kind: 'conflict-loser',
          category: 'conflict',
          reason: `冲突未保留：本组（${g.sampleDisplay} · ${g.dateDisplay}）选择保留 ${winner.sourceLabel} 第 ${winner.startLine} 行读数「${winner.readingRaw}」；本条读数为「${e.readingRaw}」`,
          recordIndex: e.recordIndex,
          startLine: e.startLine,
          endLine: e.endLine,
          dateRaw: e.dateDisplay,
          sampleRaw: e.sampleDisplay,
          readingRaw: e.readingRaw,
          rawRecord: e.rawRecord,
        });
      }
    } else {
      for (const e of g.entries) {
        excluded.push({
          id: `ex:${e.id}:pending`,
          sourceId: e.sourceId,
          sourceLabel: e.sourceLabel,
          fileName: e.fileName,
          kind: 'conflict-pending',
          category: 'conflict',
          reason: `冲突待决定：${g.sampleDisplay} · ${g.dateDisplay} 在两稿中读数不同（${g.distinctValues.join(' / ')}），请在第 4 步逐组选择保留哪一边`,
          recordIndex: e.recordIndex,
          startLine: e.startLine,
          endLine: e.endLine,
          dateRaw: e.dateDisplay,
          sampleRaw: e.sampleDisplay,
          readingRaw: e.readingRaw,
          rawRecord: e.rawRecord,
        });
      }
    }
  }

  // 3) 非冲突组：全部追加（同键同值的重复行保留各自来源，便于追溯）
  const conflictGroupIds = new Set(conflicts.map((g) => g.groupId));
  for (const g of groups) {
    if (conflictGroupIds.has(g.groupId)) continue;
    accepted.push(...g.entries);
  }

  // 按来源 + 原始记录顺序排列，符合「追加」的直觉
  const sourceOrder: Record<SourceId, number> = { A: 0, B: 1 };
  accepted.sort((a, b) => {
    if (sourceOrder[a.sourceId] !== sourceOrder[b.sourceId]) return sourceOrder[a.sourceId] - sourceOrder[b.sourceId];
    return a.recordIndex - b.recordIndex;
  });

  excluded.sort((a, b) => {
    if (sourceOrder[a.sourceId] !== sourceOrder[b.sourceId]) return sourceOrder[a.sourceId] - sourceOrder[b.sourceId];
    return (a.startLine ?? 0) - (b.startLine ?? 0);
  });

  return { entries, groups, conflicts, duplicateConsistentGroups, accepted, excluded, resolvedCount };
}

/* ---------------- 导出 ---------------- */

export const ACCEPTED_COLUMNS = [
  { key: 'date', header: '日期' },
  { key: 'sample', header: '样品号' },
  { key: 'reading', header: '读数' },
  { key: 'readingRaw', header: '读数原值' },
  { key: 'dateRaw', header: '日期原值' },
  { key: 'sourceLabel', header: '来源稿' },
  { key: 'fileName', header: '来源文件' },
  { key: 'recordIndex', header: '记录序号' },
  { key: 'startLine', header: '原始起始行' },
  { key: 'endLine', header: '原始结束行' },
  { key: 'anchor', header: '回溯锚点' },
  { key: 'rawRecord', header: '原始记录文本' },
] as const;

export const EXCLUDED_COLUMNS = [
  { key: 'sourceLabel', header: '来源稿' },
  { key: 'fileName', header: '来源文件' },
  { key: 'reason', header: '未收入原因' },
  { key: 'categoryLabel', header: '分类' },
  { key: 'dateRaw', header: '日期原值' },
  { key: 'sampleRaw', header: '样品号原值' },
  { key: 'readingRaw', header: '读数原值' },
  { key: 'recordIndex', header: '记录序号' },
  { key: 'startLine', header: '原始起始行' },
  { key: 'endLine', header: '原始结束行' },
  { key: 'rawRecord', header: '原始记录文本' },
] as const;

export function buildAcceptedRows(merge: MergeModel): Array<Record<string, string | number>> {
  return merge.accepted.map((e) => ({
    date: e.dateDisplay,
    sample: e.sampleDisplay,
    reading: e.readingValue,
    readingRaw: e.readingRaw,
    dateRaw: e.dateDisplay,
    sourceLabel: e.sourceLabel,
    fileName: e.fileName ?? '',
    recordIndex: e.recordIndex + 1,
    startLine: e.startLine,
    endLine: e.endLine,
    anchor: `${e.sourceLabel}！第 ${e.startLine}${e.endLine !== e.startLine ? `–${e.endLine}` : ''} 行`,
    rawRecord: e.rawRecord,
  }));
}

export function buildExcludedRows(merge: MergeModel): Array<Record<string, string | number>> {
  return merge.excluded.map((x) => ({
    sourceLabel: x.sourceLabel,
    fileName: x.fileName ?? '',
    reason: x.reason,
    categoryLabel: x.category === 'conflict' ? '冲突取舍' : CATEGORY_LABEL[x.category],
    dateRaw: x.dateRaw,
    sampleRaw: x.sampleRaw,
    readingRaw: x.readingRaw,
    recordIndex: x.recordIndex === null ? '' : x.recordIndex + 1,
    startLine: x.startLine ?? '',
    endLine: x.endLine ?? '',
    rawRecord: x.rawRecord,
  }));
}

export function buildAcceptedCsv(merge: MergeModel): string {
  return stringifyCSV(buildAcceptedRows(merge) as Array<Record<string, string | number | null | undefined>>, [...ACCEPTED_COLUMNS]);
}

export function buildExcludedCsv(merge: MergeModel): string {
  return stringifyCSV(buildExcludedRows(merge) as Array<Record<string, string | number | null | undefined>>, [...EXCLUDED_COLUMNS]);
}

export interface SelfCheckResult {
  ok: boolean;
  checked: number;
  problems: string[];
}

/**
 * 回对自检：把即将下载的有效行 CSV 重新解析，逐条用「来源稿 + 原始行范围 + 原始记录文本」
 * 找回原稿记录，确认导出条目（含多行引号、重复列名场景）能对得回原稿。
 */
export function selfCheckExport(acceptedCsv: string, bundles: SourceBundle[]): SelfCheckResult {
  const problems: string[] = [];
  const reparse = parseCSV(acceptedCsv, ',');
  const header = reparse.records[0]?.fields ?? [];
  const dataRecords = reparse.records.slice(1).filter((r) => !r.isBlankLine);

  const bundleByLabel = new Map<string, SourceBundle>();
  for (const b of bundles) bundleByLabel.set(b.source.label, b);

  let checked = 0;
  for (const row of dataRecords) {
    const get = (name: string): string => row.fields[header.indexOf(name)] ?? '';
    const sourceLabel = get('来源稿');
    const startLine = Number(get('原始起始行'));
    const endLine = Number(get('原始结束行'));
    const rawRecord = get('原始记录文本');
    const anchor = get('回溯锚点');
    const bundle = bundleByLabel.get(sourceLabel);
    checked += 1;
    if (!bundle?.parsed) {
      problems.push(`第 ${checked} 条：找不到来源稿「${sourceLabel}」`);
      continue;
    }
    const origin = bundle.parsed.records.find((r) => r.startLine === startLine && r.endLine === endLine);
    if (!origin) {
      problems.push(`第 ${checked} 条：${anchor} 在原稿中找不到对应行范围`);
      continue;
    }
    if (origin.raw !== rawRecord) {
      problems.push(`第 ${checked} 条：${anchor} 的原始记录文本与原稿不一致（引号转义/多行可能损坏）`);
    }
  }
  return { ok: problems.length === 0, checked, problems };
}
