import {
  COLUMNS,
  EDITABLE_FIELDS,
  OVERRIDABLE_FIELDS,
  FIELD_LABELS,
  INK_COLORS,
  PAPERS,
  SPECS,
  type ColumnKey,
  type Correction,
  type EditableField,
  type OverridableField,
  type FilterState,
  type Selection,
  type SheetRow,
  type SheetState,
  type SheetTemplate,
} from './types';

export const PAGE_SIZES = [8, 12, 20, 50] as const;
export const DEFAULT_PAGE_SIZE = 12;
export const MAX_REMARK_LENGTH = 80;

export const ALLOWED_VALUES: Partial<Record<ColumnKey, readonly string[]>> = {
  paper: PAPERS,
  spec: SPECS,
  color: INK_COLORS,
};

export const COLUMN_INDEX: Record<ColumnKey, number> = COLUMNS.reduce(
  (acc, column, index) => {
    acc[column.key] = index;
    return acc;
  },
  {} as Record<ColumnKey, number>,
);

export function isEditable(column: ColumnKey): column is EditableField {
  return (EDITABLE_FIELDS as string[]).includes(column);
}

export function emptyFilter(): FilterState {
  return { batchId: 'all', text: '', onlyCorrected: false, onlyNegative: false };
}

export function batchCode(template: SheetTemplate, batchId: string): string {
  return template.batches.find((batch) => batch.id === batchId)?.code ?? batchId;
}


export function formatQty(value: number): string {
  return new Intl.NumberFormat('zh-CN').format(value);
}



export function cloneRows(rows: SheetRow[]): SheetRow[] {
  return rows.map((row) => ({ ...row }));
}

export function cloneCorrections(corrections: Correction[]): Correction[] {
  return corrections.map((correction) => ({
    ...correction,
    overrides: { ...correction.overrides },
  }));
}

/** 更正按批次生效：同一批次后面的更正覆盖前面的同名字段。 */
export function effectiveRow(row: SheetRow, corrections: Correction[]): SheetRow {
  let next = row;
  for (const correction of corrections) {
    if (correction.batchId !== row.batchId) continue;
    const overrides = correction.overrides;
    if (
      overrides.paper !== undefined ||
      overrides.spec !== undefined ||
      overrides.color !== undefined ||
      overrides.remark !== undefined
    ) {
      next = {
        ...next,
        paper: overrides.paper ?? next.paper,
        spec: overrides.spec ?? next.spec,
        color: overrides.color ?? next.color,
        remark: overrides.remark ?? next.remark,
      };
    }
  }
  return next;
}

export function correctionsForBatch(corrections: Correction[], batchId: string): Correction[] {
  return corrections.filter((correction) => correction.batchId === batchId);
}

export function batchHasCorrection(corrections: Correction[], batchId: string): boolean {
  return corrections.some((correction) => correction.batchId === batchId);
}

export interface BatchSummary {
  batchId: string;
  code: string;
  customer: string;
  rowCount: number;
  baseQty: number;
  deltaQty: number;
  netQty: number;
  corrections: Correction[];
}

export interface NegativeIssue {
  kind: 'row' | 'batch';
  batchId: string;
  batchCode: string;
  rowId?: string;
  lineNo?: number;
  value: number;
  source: string;
  input: string;
  message: string;
}

export interface Analysis {
  effectiveRows: SheetRow[];
  effectiveById: Map<string, SheetRow>;
  summaries: BatchSummary[];
  summaryByBatch: Map<string, BatchSummary>;
  grandBase: number;
  grandDelta: number;
  grandNet: number;
  negatives: NegativeIssue[];
  correctedRowIds: Set<string>;
}

export function analyze(state: SheetState, template: SheetTemplate): Analysis {
  const effectiveRows = state.rows.map((row) => effectiveRow(row, state.corrections));
  const effectiveById = new Map(effectiveRows.map((row) => [row.id, row]));
  const correctedRowIds = new Set<string>();
  for (const row of state.rows) {
    if (batchHasCorrection(state.corrections, row.batchId)) correctedRowIds.add(row.id);
  }

  const summaries: BatchSummary[] = template.batches.map((batch) => {
    const rows = state.rows.filter((row) => row.batchId === batch.id);
    const corrections = correctionsForBatch(state.corrections, batch.id);
    const baseQty = rows.reduce((sum, row) => sum + row.qty, 0);
    const deltaQty = corrections.reduce((sum, correction) => sum + correction.qtyDelta, 0);
    return {
      batchId: batch.id,
      code: batch.code,
      customer: batch.customer,
      rowCount: rows.length,
      baseQty,
      deltaQty,
      netQty: baseQty + deltaQty,
      corrections,
    };
  });

  const grandBase = summaries.reduce((sum, summary) => sum + summary.baseQty, 0);
  const grandDelta = summaries.reduce((sum, summary) => sum + summary.deltaQty, 0);

  const negatives: NegativeIssue[] = [];
  for (const row of state.rows) {
    if (row.qty < 0) {
      negatives.push({
        kind: 'row',
        batchId: row.batchId,
        batchCode: batchCode(template, row.batchId),
        rowId: row.id,
        lineNo: row.lineNo,
        value: row.qty,
        source: `第 ${row.lineNo} 行 手工录入`,
        input: `数量 = ${row.qty}`,
        message: `第 ${row.lineNo} 行数量为负数。`,
      });
    }
  }
  for (const summary of summaries) {
    if (summary.netQty >= 0) continue;
    const negativesCorrections = summary.corrections.filter((correction) => correction.qtyDelta < 0);
    if (negativesCorrections.length === 0) {
      negatives.push({
        kind: 'batch',
        batchId: summary.batchId,
        batchCode: summary.code,
        value: summary.netQty,
        source: `${summary.code} 原单数量`,
        input: `原数量 = ${summary.baseQty}`,
        message: `批次 ${summary.code} 原单数量本身为负或合计为负。`,
      });
      continue;
    }
    for (const correction of negativesCorrections) {
      negatives.push({
        kind: 'batch',
        batchId: summary.batchId,
        batchCode: summary.code,
        value: summary.netQty,
        source: `${summary.code} 更正「${correction.source}」`,
        input: `差额 = ${correction.qtyDelta}`,
        message: `批次 ${summary.code} 合计 ${summary.netQty} 为负数，来源：更正「${correction.source}」，当前输入差额 ${correction.qtyDelta}。`,
      });
    }
  }

  return {
    effectiveRows,
    effectiveById,
    summaries,
    summaryByBatch: new Map(summaries.map((summary) => [summary.batchId, summary])),
    grandBase,
    grandDelta,
    grandNet: grandBase + grandDelta,
    negatives,
    correctedRowIds,
  };
}

export function rowMatchesText(
  row: SheetRow,
  effective: SheetRow,
  template: SheetTemplate,
  text: string,
): boolean {
  const needle = text.trim().toLowerCase();
  if (!needle) return true;
  const code = batchCode(template, row.batchId).toLowerCase();
  return [row.jobName, effective.paper, effective.spec, effective.color, effective.remark, code]
    .join(' ')
    .toLowerCase()
    .includes(needle);
}

export function isRowNegative(
  row: SheetRow,
  _effective: SheetRow,
  analysis: Analysis,
): boolean {
  if (row.qty < 0) return true;
  const summary = analysis.summaryByBatch.get(row.batchId);
  return Boolean(summary && summary.netQty < 0);
}

export function visibleRows(state: SheetState, template: SheetTemplate): SheetRow[] {
  const analysis = analyze(state, template);
  let rows = state.rows.filter((row) => {
    const effective = analysis.effectiveById.get(row.id) ?? row;
    if (state.filter.batchId !== 'all' && row.batchId !== state.filter.batchId) return false;
    if (state.filter.onlyCorrected && !analysis.correctedRowIds.has(row.id)) return false;
    if (state.filter.onlyNegative && !isRowNegative(row, effective, analysis)) return false;
    return rowMatchesText(row, effective, template, state.filter.text);
  });

  rows = [...rows];
  const compareLine = (a: SheetRow, b: SheetRow) => a.lineNo - b.lineNo;
  switch (state.sort) {
    case 'sheet':
      rows.sort(compareLine);
      break;
    case 'batch':
      rows.sort((a, b) => {
        const codeA = batchCode(template, a.batchId);
        const codeB = batchCode(template, b.batchId);
        return codeA.localeCompare(codeB, 'zh-CN') || compareLine(a, b);
      });
      break;
    case 'job':
      rows.sort(
        (a, b) => a.jobName.localeCompare(b.jobName, 'zh-CN') || compareLine(a, b),
      );
      break;
    case 'qtyDesc':
      rows.sort((a, b) => b.qty - a.qty || compareLine(a, b));
      break;
    case 'qtyAsc':
      rows.sort((a, b) => a.qty - b.qty || compareLine(a, b));
      break;
  }
  return rows;
}

export function pageCount(visibleLength: number, pageSize: number): number {
  return Math.max(1, Math.ceil(visibleLength / pageSize));
}

export function pageOfIndex(index: number, pageSize: number): number {
  return Math.floor(index / pageSize) + 1;
}

export function clampPage(page: number, visibleLength: number, pageSize: number): number {
  return Math.min(Math.max(1, page), pageCount(visibleLength, pageSize));
}

/** 让页码跟随某一行；行不在当前视图时返回原页码。 */

export function firstVisibleSelection(
  state: SheetState,
  template: SheetTemplate,
  column: ColumnKey = 'paper',
): Selection | null {
  const rows = visibleRows(state, template);
  if (rows.length === 0) return null;
  return { rowId: rows[0].id, column };
}

export function resolveSelection(
  state: SheetState,
  template: SheetTemplate,
): Selection | null {
  if (!state.selection) return firstVisibleSelection(state, template);
  const rows = visibleRows(state, template);
  if (rows.some((row) => row.id === state.selection?.rowId)) return state.selection;
  return firstVisibleSelection(state, template, state.selection.column);
}



export function displayValue(row: SheetRow, column: ColumnKey, template: SheetTemplate): string {
  if (column === 'batch') return batchCode(template, row.batchId);
  const value = row[column];
  return value === undefined ? '' : String(value);
}

export function valueOfField(effective: SheetRow, column: ColumnKey): string | number {
  if (column === 'batch') return effective.batchId;
  return effective[column];
}

export type FieldValidation =
  | { ok: true; value: string | number }
  | { ok: false; reason: string };

export function validateEditableValue(column: EditableField, raw: string): FieldValidation {
  const text = raw.trim();
  if (column === 'qty') {
    if (text === '') return { ok: false, reason: '数量不能为空' };
    if (!/^-?\d+$/.test(text)) return { ok: false, reason: `数量「${raw}」不是整数` };
    const value = Number(text);
    if (!Number.isSafeInteger(value)) return { ok: false, reason: '数量超出可处理范围' };
    return { ok: true, value };
  }
  if (column === 'remark') {
    if (text.length > MAX_REMARK_LENGTH) {
      return { ok: false, reason: `备注超过 ${MAX_REMARK_LENGTH} 字` };
    }
    return { ok: true, value: text };
  }
  const allowed = ALLOWED_VALUES[column] ?? [];
  if (!allowed.includes(text)) {
    return { ok: false, reason: `${FIELD_LABELS[column]}「${raw}」不在可选范围` };
  }
  return { ok: true, value: text };
}

export function nextEditableColumn(column: ColumnKey, direction: 1 | -1): ColumnKey {
  const start = COLUMN_INDEX[column];
  for (let step = 1; step <= COLUMNS.length; step += 1) {
    const index = (start + direction * step + COLUMNS.length * 2) % COLUMNS.length;
    const candidate = COLUMNS[index].key;
    if (isEditable(candidate)) return candidate;
  }
  return column;
}

export function firstEditableColumn(): ColumnKey {
  return 'paper';
}

export function stepColumn(column: ColumnKey, direction: 1 | -1): ColumnKey {
  const index = (COLUMN_INDEX[column] + direction + COLUMNS.length) % COLUMNS.length;
  return COLUMNS[index].key;
}

export interface GroupBoundary {
  index: number;
  batchId: string;
  code: string;
}

export function groupBoundaries(rows: SheetRow[], template: SheetTemplate): GroupBoundary[] {
  const result: GroupBoundary[] = [];
  rows.forEach((row, index) => {
    if (index === 0 || rows[index - 1].batchId !== row.batchId) {
      result.push({ index, batchId: row.batchId, code: batchCode(template, row.batchId) });
    }
  });
  return result;
}

export function jumpGroup(
  state: SheetState,
  template: SheetTemplate,
  selection: Selection,
  direction: 1 | -1,
): Selection {
  const rows = visibleRows(state, template);
  const current = rows.findIndex((row) => row.id === selection.rowId);
  if (current < 0) return selection;
  const boundaries = groupBoundaries(rows, template);
  const candidates =
    direction === 1
      ? boundaries.filter((boundary) => boundary.index > current)
      : boundaries.filter((boundary) => boundary.index < current).reverse();
  if (candidates.length === 0) return selection;
  return { rowId: rows[candidates[0].index].id, column: selection.column };
}

export function locateRowPage(
  state: SheetState,
  template: SheetTemplate,
  rowId: string,
): { index: number; page: number } | null {
  const rows = visibleRows(state, template);
  const index = rows.findIndex((row) => row.id === rowId);
  if (index < 0) return null;
  return { index, page: pageOfIndex(index, state.pageSize) };
}

export function moveSelection(
  state: SheetState,
  template: SheetTemplate,
  direction: 'up' | 'down' | 'left' | 'right' | 'home' | 'end' | 'sheetStart' | 'sheetEnd',
): Selection | null {
  const rows = visibleRows(state, template);
  if (rows.length === 0) return null;
  const selection = resolveSelection(state, template);
  if (!selection) return null;
  let index = rows.findIndex((row) => row.id === selection.rowId);
  if (index < 0) index = 0;
  let column = selection.column;

  switch (direction) {
    case 'up':
      index = Math.max(0, index - 1);
      break;
    case 'down':
      index = Math.min(rows.length - 1, index + 1);
      break;
    case 'left':
      column = stepColumn(column, -1);
      break;
    case 'right':
      column = stepColumn(column, 1);
      break;
    case 'home':
      column = COLUMNS[0].key;
      break;
    case 'end':
      column = COLUMNS[COLUMNS.length - 1].key;
      break;
    case 'sheetStart':
      index = 0;
      column = COLUMNS[0].key;
      break;
    case 'sheetEnd':
      index = rows.length - 1;
      column = COLUMNS[COLUMNS.length - 1].key;
      break;
  }
  return { rowId: rows[index].id, column };
}

export function nextEditableSelection(
  state: SheetState,
  template: SheetTemplate,
  selection: Selection,
  direction: 1 | -1,
): Selection | null {
  const rows = visibleRows(state, template);
  if (rows.length === 0) return null;
  const startRow = Math.max(
    0,
    rows.findIndex((row) => row.id === selection.rowId),
  );
  const startColumn = COLUMN_INDEX[selection.column];
  const total = rows.length * COLUMNS.length;
  const start = startRow * COLUMNS.length + startColumn;
  for (let step = 1; step <= total; step += 1) {
    const position = (start + direction * step + total * 2) % total;
    const column = COLUMNS[position % COLUMNS.length].key;
    if (isEditable(column)) {
      return { rowId: rows[Math.floor(position / COLUMNS.length)].id, column };
    }
  }
  return null;
}

export interface Contiguity {
  /** 同一批次在整张单里出现多段。 */
  fragmented: Set<string>;
  /** 不在该批次最大连续段里的行。 */
  misplacedRows: Set<string>;
  /** 批次连续段数。 */
  runCount: Map<string, number>;
  /** 每个错行段的分组标识（`批次@段首行号`），用于让每段提示各自的行号区间。 */
  runLabels: Map<string, string>;
}

export function batchContiguity(rows: SheetRow[]): Contiguity {
  const sorted = [...rows].sort((a, b) => a.lineNo - b.lineNo);
  const runs = new Map<string, SheetRow[][]>();
  let current: { batchId: string; rows: SheetRow[] } | null = null;
  for (const row of sorted) {
    if (!current || current.batchId !== row.batchId) {
      current = { batchId: row.batchId, rows: [] };
      const list = runs.get(row.batchId) ?? [];
      list.push(current.rows);
      runs.set(row.batchId, list);
    }
    current.rows.push(row);
  }
  const fragmented = new Set<string>();
  const misplacedRows = new Set<string>();
  const runCount = new Map<string, number>();
  const runLabels = new Map<string, string>();
  for (const [batchId, batchRuns] of runs) {
    runCount.set(batchId, batchRuns.length);
    if (batchRuns.length <= 1) continue;
    fragmented.add(batchId);
    let largest = batchRuns[0];
    for (const run of batchRuns) {
      if (run.length > largest.length) largest = run;
    }
    batchRuns.forEach((run) => {
      const first = run[0].lineNo;
      const last = run[run.length - 1].lineNo;
      runLabels.set(`${batchId}@${run[0].id}`, first === last ? `行 ${first}` : `行 ${first}–${last}`);
      if (run === largest) return;
      for (const row of run) misplacedRows.add(row.id);
    });
  }
  return { fragmented, misplacedRows, runCount, runLabels };
}

/* ------------------------------ 粘贴预览 ------------------------------ */

const HEADER_ALIASES: Record<string, ColumnKey> = {
  行号: 'lineNo',
  序号: 'lineNo',
  批次: 'batch',
  批次号: 'batch',
  印件: 'jobName',
  印件名称: 'jobName',
  纸张: 'paper',
  用纸: 'paper',
  规格: 'spec',
  纸张规格: 'spec',
  色数: 'color',
  印色: 'color',
  数量: 'qty',
  印张数: 'qty',
  备注: 'remark',
  说明: 'remark',
};

export interface ParsedGrid {
  rows: string[][];
  hasHeader: boolean;
  header: string[];
  errors: string[];
}

export function parseDelimited(text: string): string[][] {
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  const cleaned = lines.filter((line) => line.trim() !== '');
  if (cleaned.length === 0) return [];
  const useTab = cleaned.some((line) => line.includes('\t'));
  if (useTab) {
    return cleaned.map((line) => splitTrailingEmpty(line.split('\t')));
  }
  return cleaned.map((line) => splitTrailingEmpty(parseCsvLine(line)));
}

function splitTrailingEmpty(cells: string[]): string[] {
  const next = [...cells];
  while (next.length > 0 && next[next.length - 1].trim() === '') next.pop();
  return next;
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        current += char;
      }
    } else if (char === '"' && current === '') {
      quoted = true;
    } else if (char === ',') {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells;
}

export function parseGrid(text: string): ParsedGrid {
  const rows = parseDelimited(text);
  const errors: string[] = [];
  if (rows.length === 0) {
    return { rows: [], hasHeader: false, header: [], errors: ['粘贴内容为空'] };
  }
  const first = rows[0].map((cell) => cell.trim());
  const headerKeys = first.map((cell) => HEADER_ALIASES[cell]);
  const hasHeader = first.every((cell) => cell !== '') && headerKeys.every(Boolean);
  const bodyRows = hasHeader ? rows.slice(1) : rows;
  const header = hasHeader ? first : [];
  if (hasHeader && headerKeys.some((key) => !key)) {
    errors.push('表头含无法识别的列');
  }
  const seen = new Set<ColumnKey>();
  for (const key of headerKeys) {
    if (!key) continue;
    if (seen.has(key)) errors.push(`表头「${key}」重复`);
    seen.add(key);
  }
  return { rows: bodyRows, hasHeader, header, errors };
}

export interface PasteCellPreview {
  column: ColumnKey;
  label: string;
  raw: string;
  before: string;
  after: string;
  status: 'change' | 'same' | 'ignored' | 'error';
  reason?: string;
}

export interface PasteRowPreview {
  sourceLine: number;
  targetRowId: string | null;
  targetLineNo: number | null;
  batchCode: string | null;
  page: number | null;
  cells: PasteCellPreview[];
  status: 'valid' | 'invalid';
  reasons: string[];
  hasChange: boolean;
}

export interface PastePlan {
  ok: boolean;
  errors: string[];
  warnings: string[];
  anchor: Selection | null;
  headerUsed: boolean;
  headerLabels: string[];
  startLineNo: number | null;
  startBatchCode: string | null;
  startPage: number | null;
  rows: PasteRowPreview[];
  validCount: number;
  invalidCount: number;
  changeCount: number;
  parsedRowCount: number;
  columnCount: number;
}

function emptyPlan(errors: string[], anchor: Selection | null): PastePlan {
  return {
    ok: false,
    errors,
    warnings: [],
    anchor,
    headerUsed: false,
    headerLabels: [],
    startLineNo: null,
    startBatchCode: null,
    startPage: null,
    rows: [],
    validCount: 0,
    invalidCount: 0,
    changeCount: 0,
    parsedRowCount: 0,
    columnCount: 0,
  };
}

export function planPaste(
  state: SheetState,
  template: SheetTemplate,
  text: string,
  anchor: Selection | null,
): PastePlan {
  const parsed = parseGrid(text);
  if (parsed.rows.length === 0) {
    return emptyPlan(parsed.errors.length ? parsed.errors : ['没有可粘贴的数据行'], anchor);
  }
  if (!anchor) {
    return emptyPlan(['请先在表格中选中粘贴的起始单元格'], null);
  }
  const rows = visibleRows(state, template);
  const anchorIndex = rows.findIndex((row) => row.id === anchor.rowId);
  if (anchorIndex < 0) {
    return emptyPlan(['起始单元格所在行被筛选隐藏，请选中可见行后再粘贴'], anchor);
  }

  const errors = [...parsed.errors];
  const warnings: string[] = [];
  let columnKeys: (ColumnKey | null)[] = [];
  let headerLabels: string[] = [];

  if (parsed.hasHeader) {
    columnKeys = parsed.header.map((label) => HEADER_ALIASES[label] ?? null);
    headerLabels = parsed.header;
    const unrecognized = parsed.header.filter((label) => !HEADER_ALIASES[label]);
    if (unrecognized.length > 0) {
      errors.push(`无法识别的表头：${unrecognized.join('、')}`);
    }
  } else {
    const startIndex = COLUMN_INDEX[anchor.column];
    const width = Math.max(...parsed.rows.map((row) => row.length));
    columnKeys = Array.from({ length: width }, (_, offset) => {
      const column = COLUMNS[startIndex + offset];
      return column ? column.key : null;
    });
    if (startIndex + width > COLUMNS.length) {
      warnings.push(
        `粘贴有 ${startIndex + width - COLUMNS.length} 列超出最右侧「备注」列，超出部分将跳过`,
      );
    }
  }

  const previewRows: PasteRowPreview[] = [];
  let validCount = 0;
  let invalidCount = 0;
  let changeCount = 0;

  parsed.rows.forEach((sourceRow, rowOffset) => {
    const target = rows[anchorIndex + rowOffset];
    const cells: PasteCellPreview[] = [];
    const reasons: string[] = [];
    const sourceLine = rowOffset + 1;

    if (!target) {
      previewRows.push({
        sourceLine,
        targetRowId: null,
        targetLineNo: null,
        batchCode: null,
        page: null,
        cells: [],
        status: 'invalid',
        reasons: ['超出当前可见行范围，没有可落的行'],
        hasChange: false,
      });
      invalidCount += 1;
      return;
    }

    const page = pageOfIndex(anchorIndex + rowOffset, state.pageSize);
    let hasChange = false;

    columnKeys.forEach((column, columnOffset) => {
      const raw = sourceRow[columnOffset] ?? '';
      if (!column) {
        cells.push({
          column: 'remark',
          label: `第 ${columnOffset + 1} 列`,
          raw,
          before: '',
          after: '',
          status: 'error',
          reason: '表格之外的多余列',
        });
        reasons.push(`第 ${columnOffset + 1} 列超出表格列范围`);
        return;
      }
      const label = COLUMNS[COLUMN_INDEX[column]].label;
      const effective = effectiveRow(target, state.corrections);
      const before = displayValue(effective, column, template);
      const text = raw.trim();

      if (text === '') {
        cells.push({ column, label, raw, before, after: before, status: 'ignored', reason: '空值，保留原值' });
        return;
      }

      if (!isEditable(column)) {
        const matches =
          column === 'batch'
            ? text === batchCode(template, target.batchId)
            : column === 'lineNo'
              ? /^\d+$/.test(text) && Number(text) === target.lineNo
              : text === String(target[column]);
        if (matches) {
          cells.push({ column, label, raw, before, after: before, status: 'same', reason: '只读列，值与目标行一致' });
        } else {
          cells.push({
            column,
            label,
            raw,
            before,
            after: before,
            status: 'error',
            reason: `只读列「${label}」为 ${text}，与目标行 ${before} 不一致`,
          });
          reasons.push(`第 ${columnOffset + 1} 列「${label}」与目标行不一致`);
        }
        return;
      }

      const override = OVERRIDABLE_FIELDS.includes(column as never)
        ? overrideSource(state.corrections, target.batchId, column as OverridableField)
        : null;
      if (override) {
        cells.push({
          column,
          label,
          raw,
          before,
          after: before,
          status: 'ignored',
          reason: `本批该字段已被更正「${override.source}」覆盖为「${override.value}」，粘贴不会改变显示值`,
        });
        warnings.push(
          `来源第 ${rowOffset + 1} 行「${label}」被批次更正覆盖，已跳过该格`,
        );
        return;
      }

      const validation = validateEditableValue(column, raw);
      if (!validation.ok) {
        cells.push({
          column,
          label,
          raw,
          before,
          after: before,
          status: 'error',
          reason: validation.reason,
        });
        reasons.push(`第 ${columnOffset + 1} 列「${label}」：${validation.reason}`);
        return;
      }
      if (validation.value === effective[column]) {
        cells.push({ column, label, raw, before, after: before, status: 'same', reason: '与原值相同' });
      } else {
        cells.push({
          column,
          label,
          raw,
          before,
          after: String(validation.value),
          status: 'change',
        });
        hasChange = true;
      }
    });

    const status = reasons.length === 0 ? 'valid' : 'invalid';
    if (status === 'valid') {
      validCount += 1;
      if (hasChange) changeCount += 1;
    } else {
      invalidCount += 1;
    }
    previewRows.push({
      sourceLine,
      targetRowId: target.id,
      targetLineNo: target.lineNo,
      batchCode: batchCode(template, target.batchId),
      page,
      cells,
      status,
      reasons,
      hasChange,
    });
  });

  const firstTarget = rows[anchorIndex];
  return {
    ok: errors.length === 0 && validCount > 0,
    errors,
    warnings,
    anchor,
    headerUsed: parsed.hasHeader,
    headerLabels,
    startLineNo: firstTarget.lineNo,
    startBatchCode: batchCode(template, firstTarget.batchId),
    startPage: pageOfIndex(anchorIndex, state.pageSize),
    rows: previewRows,
    validCount,
    invalidCount,
    changeCount,
    parsedRowCount: parsed.rows.length,
    columnCount: columnKeys.length,
  };
}

export interface PasteApplyResult {
  state: SheetState;
  appliedRows: number;
  changedCells: number;
  skippedRows: number;
  firstChanged: Selection | null;
}

export function applyPastePlan(state: SheetState, plan: PastePlan): PasteApplyResult {
  if (!plan.ok) {
    return {
      state,
      appliedRows: 0,
      changedCells: 0,
      skippedRows: plan.invalidCount,
      firstChanged: null,
    };
  }
  const updates = new Map<string, Partial<SheetRow>>();
  let appliedRows = 0;
  let changedCells = 0;
  let firstChanged: { rowId: string; column: ColumnKey } | null = null;

  for (const row of plan.rows) {
    if (row.status !== 'valid' || !row.targetRowId) continue;
    const patch: Record<string, string | number> = {};
    let rowChanged = false;
    for (const cell of row.cells) {
      if (cell.status !== 'change') continue;
      const validation = isEditable(cell.column)
        ? validateEditableValue(cell.column, cell.raw)
        : { ok: false as const, reason: 'not editable' };
      if (!validation.ok) continue;
      patch[cell.column] = validation.value;
      rowChanged = true;
      changedCells += 1;
      if (!firstChanged) firstChanged = { rowId: row.targetRowId, column: cell.column };
    }
    if (Object.keys(patch).length > 0) {
      updates.set(row.targetRowId, patch as Partial<SheetRow>);
    }
    if (rowChanged) appliedRows += 1;
  }

  const rows = state.rows.map((row) => {
    const patch = updates.get(row.id);
    return patch ? { ...row, ...patch } : row;
  });

  return {
    state: { ...state, rows, corrections: cloneCorrections(state.corrections) },
    appliedRows,
    changedCells,
    skippedRows: plan.invalidCount,
    firstChanged,
  };
}

/** 某批次当前生效的字段覆盖（后登记的更正覆盖前者）。 */
export function overrideFields(
  corrections: Correction[],
  batchId: string,
): Set<OverridableField> {
  const fields = new Set<OverridableField>();
  for (const correction of corrections) {
    if (correction.batchId !== batchId) continue;
    for (const field of OVERRIDABLE_FIELDS) {
      if (correction.overrides[field] !== undefined) fields.add(field);
    }
  }
  return fields;
}

/** 字段当前由哪条更正覆盖，用于单元格提示。 */
export function overrideSource(
  corrections: Correction[],
  batchId: string,
  field: OverridableField,
): { source: string; createdAt: string; value: string } | null {
  let found: { source: string; createdAt: string; value: string } | null = null;
  for (const correction of corrections) {
    if (correction.batchId !== batchId) continue;
    const value = correction.overrides[field];
    if (value !== undefined) {
      found = { source: correction.source, createdAt: correction.createdAt, value };
    }
  }
  return found;
}
