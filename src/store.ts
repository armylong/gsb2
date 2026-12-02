import {
  ALLOWED_VALUES,
  DEFAULT_PAGE_SIZE,
  analyze,
  applyPastePlan,
  batchCode,
  clampPage,
  cloneCorrections,
  cloneRows,
  emptyFilter,
  locateRowPage,
  pageCount,
  validateEditableValue,
  valueOfField,
  visibleRows,
  type PastePlan,
} from './model';
import { getTemplate } from './data/templates';
import type {
  ColumnKey,
  Correction,
  CorrectionInput,
  EditableField,
  FilterState,
  Selection,
  SheetRow,
  SheetState,
  SheetTemplate,
  SortKey,
} from './types';
import { isEditable } from './model';
import { FIELD_LABELS, OVERRIDABLE_FIELDS } from './types';

export const HISTORY_LIMIT = 40;

const SORT_LABELS: Record<SortKey, string> = {
  sheet: '单据顺序',
  batch: '按批次',
  job: '按印件',
  qtyDesc: '数量降序',
  qtyAsc: '数量升序',
};
export const DRAFT_VERSION = 1;
export const DRAFT_KEY = 'pbh:draft:v1';

export interface ViewSnapshot {
  sort: SortKey;
  filter: FilterState;
  page: number;
  pageSize: number;
  selection: Selection | null;
}

export interface DataSnapshot {
  rows: SheetRow[];
  corrections: Correction[];
}

export interface HistoryEntry extends ViewSnapshot, DataSnapshot {
  label: string;
  at: number;
}

export interface AppState {
  template: SheetTemplate;
  sheet: SheetState;
  past: HistoryEntry[];
  future: HistoryEntry[];
  banner: { kind: 'draft' | 'info' | 'warn'; text: string } | null;
  lastAction: string | null;
}

export function makeInitialSheet(template: SheetTemplate): SheetState {
  return {
    templateId: template.id,
    rows: cloneRows(template.rows),
    corrections: [],
    sort: 'sheet',
    filter: emptyFilter(),
    page: 1,
    pageSize: DEFAULT_PAGE_SIZE,
    selection: template.rows.length > 0 ? { rowId: template.rows[0].id, column: 'paper' } : null,
  };
}

export function createState(templateId: string): AppState {
  const template = getTemplate(templateId);
  return {
    template,
    sheet: makeInitialSheet(template),
    past: [],
    future: [],
    banner: null,
    lastAction: null,
  };
}

export function snapshot(state: AppState, label: string): HistoryEntry {
  return {
    label,
    at: Date.now(),
    rows: cloneRows(state.sheet.rows),
    corrections: cloneCorrections(state.sheet.corrections),
    sort: state.sheet.sort,
    filter: { ...state.sheet.filter },
    page: state.sheet.page,
    pageSize: state.sheet.pageSize,
    selection: state.sheet.selection ? { ...state.sheet.selection } : null,
  };
}

export function withHistory(state: AppState, label: string, next: AppState): AppState {
  return {
    ...next,
    past: [...state.past, snapshot(state, label)].slice(-HISTORY_LIMIT),
    future: [],
    lastAction: label,
  };
}

export function normalizeView(state: AppState): AppState {
  const rows = visibleRows(state.sheet, state.template);
  const selection =
    state.sheet.selection && rows.some((row) => row.id === state.sheet.selection?.rowId)
      ? state.sheet.selection
      : rows.length > 0
        ? { rowId: rows[0].id, column: state.sheet.selection?.column ?? 'paper' }
        : null;
  // 选中行所在页优先：排序、筛选、撤销后视图跟着选中行复原。
  const location = selection ? locateRowPage(state.sheet, state.template, selection.rowId) : null;
  const page = location
    ? location.page
    : clampPage(state.sheet.page, rows.length, state.sheet.pageSize);
  return { ...state, sheet: { ...state.sheet, page, selection } };
}

export function ensureSelectionVisible(state: AppState, rowId: string): AppState {
  const location = locateRowPage(state.sheet, state.template, rowId);
  if (!location) return state;
  return { ...state, sheet: { ...state.sheet, page: location.page } };
}

/* ------------------------------- 操作 ------------------------------- */

export type Action =
  | { type: 'load-template'; templateId: string }
  | { type: 'set-sort'; sort: SortKey }
  | { type: 'set-filter'; patch: Partial<FilterState> }
  | { type: 'set-page'; page: number }
  | { type: 'go-page'; page: number }
  | { type: 'set-page-size'; pageSize: number }
  | { type: 'set-selection'; selection: Selection }
  | { type: 'locate-line'; lineNo: number; column?: ColumnKey }
  | { type: 'swap-batches'; lineA: number; lineB: number }
  | { type: 'edit-cell'; rowId: string; column: ColumnKey; raw: string }
  | { type: 'apply-paste'; plan: PastePlan }
  | { type: 'add-correction'; input: CorrectionInput }
  | { type: 'add-corrections'; inputs: CorrectionInput[] }
  | { type: 'remove-correction'; id: string }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'dismiss-banner' }
  | { type: 'draft-notice'; text: string; kind?: 'draft' | 'info' | 'warn' }
  | { type: 'restore-draft'; draft: DraftPayload }
  | { type: 'reset' };

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'load-template': {
      const next = createState(action.templateId);
      return next;
    }
    case 'set-sort': {
      if (state.sheet.sort === action.sort) return state;
      const sheet = { ...state.sheet, sort: action.sort };
      const next = withHistory(state, `排序：${SORT_LABELS[action.sort]}`, {
        ...state,
        sheet,
        banner: null,
      });
      return normalizeView(next);
    }
    case 'set-filter': {
      const filter = { ...state.sheet.filter, ...action.patch };
      const base: AppState = {
        ...state,
        sheet: { ...state.sheet, filter, page: 1 },
        banner: null,
      };
      // 搜索框逐字输入不占撤销历史，其余筛选变更可撤销。
      const textOnly = Object.keys(action.patch).every((key) => key === 'text');
      return normalizeView(textOnly ? base : withHistory(state, '调整筛选', base));
    }
    case 'set-page': {
      const rows = visibleRows(state.sheet, state.template);
      const page = clampPage(action.page, rows.length, state.sheet.pageSize);
      return { ...state, sheet: { ...state.sheet, page } };
    }
    case 'go-page': {
      const rows = visibleRows(state.sheet, state.template);
      const page = clampPage(action.page, rows.length, state.sheet.pageSize);
      const selection =
        state.sheet.selection &&
        rows.some((row) => row.id === state.sheet.selection?.rowId) &&
        Math.floor(
          rows.findIndex((row) => row.id === state.sheet.selection?.rowId) /
            state.sheet.pageSize,
        ) +
          1 ===
          page
          ? state.sheet.selection
          : rows.length > 0
            ? {
                rowId: rows[Math.min((page - 1) * state.sheet.pageSize, rows.length - 1)].id,
                column: state.sheet.selection?.column ?? 'paper',
              }
            : null;
      return { ...state, sheet: { ...state.sheet, page, selection } };
    }
    case 'set-page-size': {
      if (state.sheet.pageSize === action.pageSize) return state;
      const sheet = { ...state.sheet, pageSize: action.pageSize, page: 1 };
      return normalizeView(
        withHistory(state, `每页 ${action.pageSize} 行`, { ...state, sheet, banner: null }),
      );
    }
    case 'set-selection': {
      return ensureSelectionVisible(
        { ...state, sheet: { ...state.sheet, selection: action.selection } },
        action.selection.rowId,
      );
    }
    case 'locate-line': {
      const sheet: SheetState = {
        ...state.sheet,
        sort: 'sheet',
        filter: emptyFilter(),
        page: 1,
      };
      const rows = visibleRows(sheet, state.template);
      const row = rows.find((item) => item.lineNo === action.lineNo);
      if (!row) return state;
      const selection: Selection = {
        rowId: row.id,
        column: action.column ?? 'paper',
      };
      return normalizeView({ ...state, sheet: { ...sheet, selection } });
    }
    case 'swap-batches': {
      const rowA = state.sheet.rows.find((row) => row.lineNo === action.lineA);
      const rowB = state.sheet.rows.find((row) => row.lineNo === action.lineB);
      if (!rowA || !rowB || rowA.batchId === rowB.batchId) return state;
      const rows = state.sheet.rows.map((row) => {
        if (row.id === rowA.id) return { ...row, batchId: rowB.batchId };
        if (row.id === rowB.id) return { ...row, batchId: rowA.batchId };
        return row;
      });
      const next = withHistory(state, `模拟错行：行 ${action.lineA} / ${action.lineB} 批次互换`, {
        ...state,
        sheet: { ...state.sheet, rows },
        banner: {
          kind: 'warn',
          text: `已模拟批次错行：第 ${action.lineA} 行与第 ${action.lineB} 行批次互换，分组条会标出错行。可撤销。`,
        },
      });
      return normalizeView({ ...next, sheet: { ...next.sheet, sort: 'sheet' } });
    }
    case 'edit-cell': {
      const row = state.sheet.rows.find((item) => item.id === action.rowId);
      if (!row || !isEditable(action.column)) return state;
      const validation = validateEditableValue(action.column, action.raw);
      const current = valueOfField(row, action.column);
      if (!validation.ok || validation.value === current) return state;
      const rows = state.sheet.rows.map((item) =>
        item.id === action.rowId
          ? { ...item, [action.column]: validation.value }
          : item,
      );
      const next = withHistory(
        state,
        `修改第 ${row.lineNo} 行${columnLabel(action.column)}`,
        {
          ...state,
          sheet: { ...state.sheet, rows },
          banner: null,
        },
      );
      return ensureSelectionVisible(next, action.rowId);
    }
    case 'apply-paste': {
      if (!action.plan.ok) return state;
      const result = applyPastePlan(state.sheet, action.plan);
      let next: AppState = withHistory(
        state,
        `粘贴 ${result.appliedRows} 行 / ${result.changedCells} 格`,
        {
          ...state,
          sheet: result.state,
          banner: {
            kind: 'info',
            text: `已应用 ${result.appliedRows} 行，修改 ${result.changedCells} 格${
              result.skippedRows > 0 ? `，跳过 ${result.skippedRows} 行` : ''
            }。可一次撤销。`,
          },
        },
      );
      const target = result.firstChanged ?? action.plan.anchor;
      if (target) {
        next = {
          ...next,
          sheet: { ...next.sheet, selection: target },
        };
        next = ensureSelectionVisible(next, target.rowId);
      }
      return next;
    }
    case 'add-correction': {
      const validation = validateCorrectionInput(action.input, state.sheet.corrections);
      if (validation) {
        return { ...state, banner: { kind: 'warn', text: validation } };
      }
      const correction: Correction = {
        id: makeId('C'),
        batchId: action.input.batchId,
        source: action.input.source.trim(),
        qtyDelta: action.input.qtyDelta,
        overrides: cleanOverrides(action.input.overrides),
        createdAt: new Date().toISOString(),
      };
      const next = withHistory(state, `更正批次 ${batchCode(state.template, action.input.batchId)}`, {
        ...state,
        sheet: {
          ...state.sheet,
          corrections: [...state.sheet.corrections, correction],
        },
        banner: {
          kind: 'info',
          text: `已登记更正：${correction.source}（差额 ${
            correction.qtyDelta >= 0 ? '+' : ''
          }${correction.qtyDelta}）`,
        },
      });
      return normalizeView(next);
    }
    case 'add-corrections': {
      const messages: string[] = [];
      const nextCorrections = [...state.sheet.corrections];
      for (const input of action.inputs) {
        const message = validateCorrectionInput(input, nextCorrections);
        if (message) {
          messages.push(message);
          continue;
        }
        nextCorrections.push({
          id: makeId('C'),
          batchId: input.batchId,
          source: input.source.trim(),
          qtyDelta: input.qtyDelta,
          overrides: cleanOverrides(input.overrides),
          createdAt: new Date().toISOString(),
        });
      }
      if (nextCorrections.length === state.sheet.corrections.length) {
        return {
          ...state,
          banner: { kind: 'warn', text: messages.join('；') || '没有可登记的更正' },
        };
      }
      const added = nextCorrections.length - state.sheet.corrections.length;
      const next = withHistory(state, `批量更正 ${added} 个批次`, {
        ...state,
        sheet: { ...state.sheet, corrections: nextCorrections },
        banner: {
          kind: messages.length > 0 ? 'warn' : 'info',
          text:
            messages.length > 0
              ? `已登记 ${added} 条更正；${messages.join('；')}`
              : `已一次登记 ${added} 条批次更正，可一次撤销。`,
        },
      });
      return normalizeView(next);
    }
    case 'remove-correction': {
      const correction = state.sheet.corrections.find((item) => item.id === action.id);
      if (!correction) return state;
      const next = withHistory(state, `删除更正 ${correction.source}`, {
        ...state,
        sheet: {
          ...state.sheet,
          corrections: state.sheet.corrections.filter((item) => item.id !== action.id),
        },
        banner: { kind: 'info', text: `已删除更正「${correction.source}」` },
      });
      return normalizeView(next);
    }
    case 'undo': {
      const entry = state.past[state.past.length - 1];
      if (!entry) return state;
      const current: HistoryEntry = snapshot(state, entry.label);
      return {
        ...state,
        sheet: {
          ...state.sheet,
          rows: cloneRows(entry.rows),
          corrections: cloneCorrections(entry.corrections),
          sort: entry.sort,
          filter: { ...entry.filter },
          page: entry.page,
          pageSize: entry.pageSize,
          selection: entry.selection ? { ...entry.selection } : null,
        },
        past: state.past.slice(0, -1),
        future: [current, ...state.future].slice(0, HISTORY_LIMIT),
        banner: { kind: 'info', text: `已撤销：${entry.label}` },
        lastAction: `撤销：${entry.label}`,
      };
    }
    case 'redo': {
      const entry = state.future[0];
      if (!entry) return state;
      const current: HistoryEntry = snapshot(state, entry.label);
      return {
        ...state,
        sheet: {
          ...state.sheet,
          rows: cloneRows(entry.rows),
          corrections: cloneCorrections(entry.corrections),
          sort: entry.sort,
          filter: { ...entry.filter },
          page: entry.page,
          pageSize: entry.pageSize,
          selection: entry.selection ? { ...entry.selection } : null,
        },
        past: [...state.past, current].slice(-HISTORY_LIMIT),
        future: state.future.slice(1),
        banner: { kind: 'info', text: `已重做：${entry.label}` },
        lastAction: `重做：${entry.label}`,
      };
    }
    case 'dismiss-banner':
      return { ...state, banner: null };
    case 'draft-notice':
      return { ...state, banner: { kind: action.kind ?? 'draft', text: action.text } };
    case 'restore-draft': {
      const draft = action.draft;
      const template = getTemplate(draft.templateId);
      const sheet: SheetState = {
        templateId: draft.templateId,
        rows: cloneRows(draft.rows),
        corrections: cloneCorrections(draft.corrections),
        sort: draft.sort,
        filter: { ...emptyFilter(), ...draft.filter },
        page: draft.page,
        pageSize: draft.pageSize,
        selection: draft.selection ? { ...draft.selection } : null,
      };
      const restored: AppState = {
        template,
        sheet,
        past: [],
        future: [],
        banner: {
          kind: 'draft',
          text: `已恢复 ${formatDraftTime(draft.savedAt)} 的草稿。`,
        },
        lastAction: null,
      };
      return normalizeView(restored);
    }
    case 'reset':
      return createState(state.template.id);
    default:
      return state;
  }
}

function columnLabel(column: EditableField): string {
  switch (column) {
    case 'paper':
      return '纸张';
    case 'spec':
      return '规格';
    case 'color':
      return '色数';
    case 'qty':
      return '数量';
    case 'remark':
      return '备注';
  }
}

export function validateCorrectionInput(
  input: CorrectionInput,
  corrections: Correction[],
): string | null {
  if (!input.batchId) return '请选择要更正的批次';
  if (!input.source.trim()) return '请填写更正来源（工单号、口头通知等）';
  if (!Number.isSafeInteger(input.qtyDelta)) return '数量差额必须是整数';
  if (corrections.some((item) => item.batchId === input.batchId && item.source === input.source.trim())) {
    return `批次已有同来源更正「${input.source.trim()}」`;
  }
  const overrides = input.overrides;
  for (const field of OVERRIDABLE_FIELDS) {
    const value = overrides[field]?.trim();
    if (!value) continue;
    if (field === 'remark') {
      if (value.length > 80) return '更正备注超过 80 字';
      continue;
    }
    const allowed = ALLOWED_VALUES[field] ?? [];
    if (!allowed.includes(value)) {
      return `${FIELD_LABELS[field]}「${value}」不在可选范围：${allowed.join('、')}`;
    }
  }
  const hasOverride = Object.values(overrides).some(
    (value) => typeof value === 'string' && value.trim() !== '',
  );
  if (input.qtyDelta === 0 && !hasOverride) {
    return '更正至少需要一个字段或数量差额';
  }
  return null;
}

function cleanOverrides(overrides: CorrectionInput['overrides']) {
  const clean: CorrectionInput['overrides'] = {};
  if (overrides.paper?.trim()) clean.paper = overrides.paper.trim();
  if (overrides.spec?.trim()) clean.spec = overrides.spec.trim();
  if (overrides.color?.trim()) clean.color = overrides.color.trim();
  if (overrides.remark?.trim()) clean.remark = overrides.remark.trim();
  return clean;
}

let idCounter = 0;
export function makeId(prefix: string): string {
  idCounter += 1;
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${idCounter}-${random}`;
}

/* ------------------------------ 草稿 ------------------------------ */

export interface DraftPayload extends DataSnapshot {
  version: number;
  templateId: string;
  sort: SortKey;
  filter: FilterState;
  page: number;
  pageSize: number;
  selection: Selection | null;
  savedAt: string;
}

export function toDraft(state: AppState): DraftPayload {
  return {
    version: DRAFT_VERSION,
    templateId: state.template.id,
    rows: state.sheet.rows,
    corrections: state.sheet.corrections,
    sort: state.sheet.sort,
    filter: state.sheet.filter,
    page: state.sheet.page,
    pageSize: state.sheet.pageSize,
    selection: state.sheet.selection,
    savedAt: new Date().toISOString(),
  };
}

const SORTS: SortKey[] = ['sheet', 'batch', 'qtyDesc', 'qtyAsc', 'job'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSelection(value: unknown): value is Selection {
  return (
    isRecord(value) &&
    typeof value.rowId === 'string' &&
    typeof value.column === 'string'
  );
}

export function parseDraft(raw: string | null): DraftPayload | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(data) || data.version !== DRAFT_VERSION) return null;
  if (typeof data.templateId !== 'string') return null;
  if (!Array.isArray(data.rows) || !Array.isArray(data.corrections)) return null;
  const template = (() => {
    try {
      return getTemplate(data.templateId as string);
    } catch {
      return null;
    }
  })();
  if (!template) return null;
  const knownIds = new Set(template.rows.map((row) => row.id));
  const rows: SheetRow[] = [];
  for (const item of data.rows) {
    if (!isRecord(item) || typeof item.id !== 'string' || !knownIds.has(item.id)) return null;
    rows.push({
      id: item.id,
      lineNo: Number(item.lineNo),
      batchId: String(item.batchId),
      jobName: String(item.jobName),
      paper: String(item.paper),
      spec: String(item.spec),
      color: String(item.color),
      qty: Number(item.qty),
      remark: String(item.remark ?? ''),
    });
  }
  if (rows.length !== template.rows.length) return null;
  const corrections: Correction[] = [];
  for (const item of Array.isArray(data.corrections) ? data.corrections : []) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.batchId !== 'string') {
      return null;
    }
    corrections.push({
      id: item.id,
      batchId: item.batchId,
      source: String(item.source ?? ''),
      qtyDelta: Number(item.qtyDelta) || 0,
      overrides: isRecord(item.overrides)
        ? {
            paper: typeof item.overrides.paper === 'string' ? item.overrides.paper : undefined,
            spec: typeof item.overrides.spec === 'string' ? item.overrides.spec : undefined,
            color: typeof item.overrides.color === 'string' ? item.overrides.color : undefined,
            remark: typeof item.overrides.remark === 'string' ? item.overrides.remark : undefined,
          }
        : {},
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
    });
  }
  const sort = SORTS.includes(data.sort as SortKey) ? (data.sort as SortKey) : 'sheet';
  const filterData = isRecord(data.filter) ? data.filter : {};
  const filter: FilterState = {
    batchId: typeof filterData.batchId === 'string' ? filterData.batchId : 'all',
    text: typeof filterData.text === 'string' ? filterData.text : '',
    onlyCorrected: filterData.onlyCorrected === true,
    onlyNegative: filterData.onlyNegative === true,
  };
  return {
    version: DRAFT_VERSION,
    templateId: data.templateId,
    rows,
    corrections,
    sort,
    filter,
    page: Number.isFinite(data.page) ? Number(data.page) : 1,
    pageSize: Number.isFinite(data.pageSize) ? Number(data.pageSize) : DEFAULT_PAGE_SIZE,
    selection: isSelection(data.selection) ? data.selection : null,
    savedAt: typeof data.savedAt === 'string' ? data.savedAt : new Date().toISOString(),
  };
}

export function formatDraftTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function draftIsEmpty(draft: DraftPayload): boolean {
  const template = getTemplate(draft.templateId);
  return (
    draft.corrections.length === 0 &&
    draft.rows.every((row, index) => {
      const base = template.rows[index];
      return (
        base &&
        row.qty === base.qty &&
        row.paper === base.paper &&
        row.spec === base.spec &&
        row.color === base.color &&
        row.remark === base.remark
      );
    })
  );
}

export function summaryLine(state: AppState): string {
  const analysis = analyze(state.sheet, state.template);
  return `合计 ${analysis.grandNet}（原 ${analysis.grandBase}，差额 ${analysis.grandDelta}）`;
}

export function pageInfo(state: AppState): { page: number; total: number } {
  const rows = visibleRows(state.sheet, state.template);
  return { page: state.sheet.page, total: pageCount(rows.length, state.sheet.pageSize) };
}
