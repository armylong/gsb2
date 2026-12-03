import { parseDelimitedText } from './clipboard';
import { demoBlockPayload, demoTextPayload, destFixture, sourceFixture, DEMO_HALF_COVER_START } from './fixtures';
import {
  assertTiled,
  cellAt,
  cellsTouchedByRect,
  cloneGrid,
  extractBlock,
  nextCellId,
  rectFromSelection,
  sameRect,
  settleRectToMerges,
} from './gridOps';
import { buildPastePlan } from './paste';
import type {
  Cell,
  ClipboardPayload,
  Coord,
  Grid,
  PastePlan,
  PasteRequest,
  Rect,
  TableId,
  TableSelection,
} from './types';

export type NoticeTone = 'info' | 'warn' | 'ok';

export interface Notice {
  tone: NoticeTone;
  text: string;
}

export interface Snapshot {
  grid: Grid;
  selection: TableSelection;
  label: string;
}

export interface TableState {
  grid: Grid;
  selection: TableSelection;
  past: Snapshot[];
  future: Snapshot[];
}

export interface PreviewState {
  table: TableId;
  request: PasteRequest;
}

export interface SessionState {
  tables: Record<TableId, TableState>;
  clipboard: ClipboardPayload | null;
  preview: PreviewState | null;
  notice: Notice | null;
}

export type Action =
  | { type: 'SELECT'; table: TableId; anchor: Coord; focus: Coord }
  | { type: 'SET_CLIPBOARD'; payload: ClipboardPayload; notice?: Notice }
  | { type: 'PASTE_TEXT'; table: TableId; text: string; start?: Coord }
  | { type: 'OPEN_PREVIEW'; table: TableId; request?: Partial<PasteRequest> }
  | { type: 'UPDATE_PREVIEW'; patch: Partial<PasteRequest> }
  | { type: 'CANCEL_PREVIEW' }
  | { type: 'COMMIT_PREVIEW' }
  | { type: 'MERGE'; table: TableId }
  | { type: 'SPLIT'; table: TableId }
  | { type: 'UNDO'; table: TableId }
  | { type: 'REDO'; table: TableId }
  | { type: 'LOAD_DEMO'; demo: DemoKind }
  | { type: 'RESET' };

export type DemoKind = 'half-move' | 'half-split' | 'text-growth';

const HISTORY_LIMIT = 40;

function freshSelection(): TableSelection {
  return { anchor: { r: 1, c: 1 }, focus: { r: 1, c: 1 } };
}

function tableFrom(grid: Grid, selection: TableSelection): TableState {
  return { grid, selection, past: [], future: [] };
}

export function initialSession(): SessionState {
  return {
    tables: {
      source: tableFrom(sourceFixture(), { anchor: { r: 1, c: 0 }, focus: { r: 2, c: 2 } }),
      dest: tableFrom(destFixture(), freshSelection()),
    },
    clipboard: null,
    preview: null,
    notice: null,
  };
}

export function selectionRect(state: SessionState, table: TableId): Rect {
  const { grid, selection } = state.tables[table];
  return rectFromSelection(grid, selection.anchor, selection.focus);
}

export function previewPlan(state: SessionState): PastePlan | null {
  if (!state.preview || !state.clipboard) return null;
  const table = state.tables[state.preview.table];
  return buildPastePlan(table.grid, state.clipboard, state.preview.request);
}

export function topLeft(rect: Rect): Coord {
  return { r: rect.r, c: rect.c };
}

export function bottomRight(rect: Rect): Coord {
  return { r: rect.r + rect.rows - 1, c: rect.c + rect.cols - 1 };
}

function selectionForRect(rect: Rect): TableSelection {
  return { anchor: topLeft(rect), focus: bottomRight(rect) };
}

function copySelection(grid: Grid, selection: TableSelection): { payload: ClipboardPayload; rawRect: Rect; actual: Rect } {
  const rawRect = rectFromSelection(grid, selection.anchor, selection.focus);
  const extracted = extractBlock(grid, rawRect);
  return {
    payload: {
      kind: 'block',
      block: extracted.block,
      originRect: extracted.actual,
      rawText: undefined,
      label: `内置复制：${extracted.actual.rows}×${extracted.actual.cols}，含 ${extracted.block.cells.filter((c) => c.rows > 1 || c.cols > 1).length} 个合并块`,
    },
    rawRect,
    actual: extracted.actual,
  };
}

/** 拖选复制前先算好 payload，界面据此同步写系统剪贴板。 */
export function buildCopyPayload(grid: Grid, selection: TableSelection) {
  return copySelection(grid, selection);
}

function colLetter(c: number): string {
  let n = c;
  let label = '';
  do {
    label = String.fromCharCode(65 + (n % 26)) + label;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return label;
}

function rectLabel(rect: Rect): string {
  return `${colLetter(rect.c)}${rect.r + 1}:${colLetter(rect.c + rect.cols - 1)}${rect.r + rect.rows}`;
}

function pushPast(table: TableState, label: string): TableState {
  return {
    ...table,
    past: [...table.past, { grid: cloneGrid(table.grid), selection: copySelection2(table.selection), label }].slice(
      -HISTORY_LIMIT,
    ),
    future: [],
  };
}

function copySelection2(selection: TableSelection): TableSelection {
  return { anchor: { ...selection.anchor }, focus: { ...selection.focus } };
}

function cancelPreviewFor(state: SessionState, table: TableId): PreviewState | null {
  return state.preview && state.preview.table === table ? null : state.preview;
}

function withPreviewCancelled(state: SessionState, table: TableId): SessionState {
  const preview = cancelPreviewFor(state, table);
  if (preview === state.preview) return state;
  return { ...state, preview };
}

function mergeGrid(grid: Grid, cells: Cell[]): Grid {
  const next: Grid = { rows: grid.rows, cols: grid.cols, cells };
  assertTiled(next, 'merged grid');
  return next;
}

function startPreview(
  state: SessionState,
  table: TableId,
  request: PasteRequest,
): SessionState {
  if (!state.clipboard) {
    return { ...state, notice: { tone: 'warn', text: '还没有复制内容：先在来源表复制一个选区，或粘贴一段文本。' } };
  }
  return {
    ...state,
    preview: { table, request },
    notice: { tone: 'info', text: '已生成粘贴预览，确认前原表不会改变。' },
  };
}

export function reducer(state: SessionState, action: Action): SessionState {
  switch (action.type) {
    case 'SELECT': {
      const tableState = state.tables[action.table];
      const normalized = {
        r: Math.max(0, Math.min(tableState.grid.rows - 1, action.focus.r)),
        c: Math.max(0, Math.min(tableState.grid.cols - 1, action.focus.c)),
      };
      const focus = normalized;
      const anchor = {
        r: Math.max(0, Math.min(tableState.grid.rows - 1, action.anchor.r)),
        c: Math.max(0, Math.min(tableState.grid.cols - 1, action.anchor.c)),
      };
      const nextTables = {
        ...state.tables,
        [action.table]: { ...tableState, selection: { anchor, focus } },
      };
      if (state.preview && state.preview.table === action.table) {
        // 预览中改选起点，预览跟着走，模式与简化开关保留，候选序号重置。
        const rect = rectFromSelection(tableState.grid, anchor, focus);
        return {
          ...state,
          tables: nextTables,
          preview: {
            table: action.table,
            request: { ...state.preview.request, start: topLeft(rect), candidateIndex: 0 },
          },
        };
      }
      return { ...state, tables: nextTables };
    }

    case 'SET_CLIPBOARD': {
      return {
        ...state,
        clipboard: action.payload,
        preview: null,
        notice: action.notice ?? { tone: 'ok', text: `已复制：${action.payload.label}` },
      };
    }

    case 'PASTE_TEXT': {
      const block = parseDelimitedText(action.text);
      if (block.rows === 0 || block.cols === 0) {
        return { ...state, notice: { tone: 'warn', text: '剪贴板文本为空，没有可粘贴的格子。' } };
      }
      const tableState = state.tables[action.table];
      const start =
        action.start ?? topLeft(rectFromSelection(tableState.grid, tableState.selection.anchor, tableState.selection.focus));
      const payload: ClipboardPayload = {
        kind: 'text',
        block,
        label: `系统剪贴板文本：${block.rows} 行 × ${block.cols} 列`,
        rawText: action.text,
      };
      return startPreview({ ...state, clipboard: payload }, action.table, {
        start,
        mode: 'move',
        simplify: false,
        candidateIndex: 0,
      });
    }

    case 'OPEN_PREVIEW': {
      const tableState = state.tables[action.table];
      const start =
        action.request?.start ??
        topLeft(rectFromSelection(tableState.grid, tableState.selection.anchor, tableState.selection.focus));
      return startPreview(state, action.table, {
        start,
        mode: 'move',
        simplify: false,
        candidateIndex: 0,
        ...action.request,
      });
    }

    case 'UPDATE_PREVIEW': {
      if (!state.preview) return state;
      const nextRequest: PasteRequest = { ...state.preview.request, ...action.patch };
      if (action.patch.start && !action.patch.candidateIndex) nextRequest.candidateIndex = 0;
      const modeNotice: Notice | null = action.patch.mode
        ? {
            tone: 'info',
            text:
              action.patch.mode === 'split'
                ? '已切到拆开模式：预览里的红斜线是会被切开的合并块，紫色是保留原文字与值的碎片。'
                : '已切到移动模式：预览会把起点换到不切开任何合并块的位置。',
          }
        : null;
      return {
        ...state,
        preview: { ...state.preview, request: nextRequest },
        notice: modeNotice ?? state.notice,
      };
    }

    case 'CANCEL_PREVIEW': {
      if (!state.preview) return state;
      return {
        ...state,
        preview: null,
        notice: { tone: 'info', text: '已取消预览：原表和选区都保持原样，没有写入任何数据。' },
      };
    }

    case 'COMMIT_PREVIEW': {
      if (!state.preview || !state.clipboard) return state;
      const plan = previewPlan(state);
      if (!plan || !plan.ok || !plan.resultingGrid) {
        return {
          ...state,
          notice: { tone: 'warn', text: plan?.error ?? '预览不可用，请重新选择起点。' },
        };
      }
      const table = state.preview.table;
      const current = state.tables[table];
      const movedNote = plan.moved.dr !== 0 || plan.moved.dc !== 0 ? `（起点移动了 ${plan.moved.dr} 行 ${plan.moved.dc} 列）` : '';
      const splitNote = plan.splitCount > 0 ? `，拆开 ${plan.splitCount} 个合并块` : '';
      const withHistory = pushPast(current, `粘贴 ${plan.region.rows}×${plan.region.cols}${splitNote}${movedNote}`);
      return {
        ...state,
        tables: {
          ...state.tables,
          [table]: {
            ...withHistory,
            grid: cloneGrid(plan.resultingGrid),
            selection: selectionForRect(plan.region),
          },
        },
        preview: null,
        notice: {
          tone: 'ok',
          text: `已粘贴 ${plan.region.rows}×${plan.region.cols}，覆盖 ${plan.overwrittenCount} 个格子${splitNote}${movedNote}。`,
        },
      };
    }

    case 'MERGE': {
      const current = withPreviewCancelled(state, action.table).tables[action.table];
      const raw = rectFromSelection(current.grid, current.selection.anchor, current.selection.focus);
      const rect = settleRectToMerges(current.grid, raw);
      const involved = cellsTouchedByRect(current.grid, rect);
      if (involved.length <= 1 && involved[0] && sameRect(involved[0], rect)) {
        return {
          ...withPreviewCancelled(state, action.table),
          notice: { tone: 'warn', text: '选区已经是一个单元格，不需要合并。' },
        };
      }
      const texts = involved.map((cell) => cell.text).filter((text) => text !== '');
      const values = involved.map((cell) => cell.value).filter((value): value is number => value !== null);
      const merged: Cell = {
        id: nextCellId('m'),
        r: rect.r,
        c: rect.c,
        rows: rect.rows,
        cols: rect.cols,
        // 所有非空文字用 “ / ” 连接，保证任何一个格的文字都不会丢。
        text: texts.join(' / '),
        // 只要有任意数值就求和；全是 0 时结果仍是 0，不会被当成 null。
        value: values.length > 0 ? values.reduce((sum, value) => sum + value, 0) : null,
      };
      const kept = current.grid.cells.filter((cell) => !involved.some((hit) => hit.id === cell.id));
      const grid = mergeGrid(current.grid, [...kept, merged]);
      const label = `合并 ${rectLabel(rect)}`;
      return {
        ...withPreviewCancelled(state, action.table),
        tables: {
          ...state.tables,
          [action.table]: {
            ...pushPast(current, label),
            grid,
            selection: selectionForRect(rect),
          },
        },
        notice: {
          tone: 'ok',
          text: `已合并 ${involved.length} 个单元格，文字${texts.length > 0 ? `（${texts.join(' / ')}）` : '为空'}，数值${values.length > 0 ? `求和为 ${merged.value}` : '为空'}。`,
        },
      };
    }

    case 'SPLIT': {
      const cancelled = withPreviewCancelled(state, action.table);
      const current = cancelled.tables[action.table];
      const raw = rectFromSelection(current.grid, current.selection.anchor, current.selection.focus);
      const rect = settleRectToMerges(current.grid, raw);
      const mergedCells = cellsTouchedByRect(current.grid, rect).filter((cell) => cell.rows > 1 || cell.cols > 1);
      if (mergedCells.length === 0) {
        return { ...cancelled, notice: { tone: 'warn', text: '选区里没有合并单元格，无需拆分。' } };
      }
      const replaced = new Set(mergedCells.map((cell) => cell.id));
      const rebuilt: Cell[] = current.grid.cells.filter((cell) => !replaced.has(cell.id));
      for (const cell of mergedCells) {
        for (let r = cell.r; r < cell.r + cell.rows; r += 1) {
          for (let c = cell.c; c < cell.c + cell.cols; c += 1) {
            const isFirst = r === cell.r && c === cell.c;
            rebuilt.push({
              id: nextCellId('s'),
              r,
              c,
              rows: 1,
              cols: 1,
              // 文字和数值（包括 0）留在左上角第一格。
              text: isFirst ? cell.text : '',
              value: isFirst ? cell.value : null,
            });
          }
        }
      }
      const grid: Grid = { rows: current.grid.rows, cols: current.grid.cols, cells: rebuilt };
      assertTiled(grid, 'split grid');
      const label = `拆分 ${rectLabel(rect)}`;
      const valueNote = mergedCells
        .filter((cell) => cell.value !== null)
        .map((cell) => `『${cell.text || '空'}』=${cell.value}`)
        .join('，');
      return {
        ...cancelled,
        tables: {
          ...cancelled.tables,
          [action.table]: {
            ...pushPast(current, label),
            grid,
            selection: selectionForRect(rect),
          },
        },
        notice: {
          tone: 'ok',
          text: `已拆开 ${mergedCells.length} 个合并块，文字与数值${valueNote ? `（${valueNote}）` : ''}保留在左上角格。`,
        },
      };
    }

    case 'UNDO': {
      const current = state.tables[action.table];
      const last = current.past[current.past.length - 1];
      if (!last) return { ...state, notice: { tone: 'warn', text: '没有可撤销的操作。' } };
      const currentSnapshot: Snapshot = {
        grid: cloneGrid(current.grid),
        selection: copySelection2(current.selection),
        label: last.label,
      };
      return {
        ...state,
        preview: cancelPreviewFor(state, action.table),
        tables: {
          ...state.tables,
          [action.table]: {
            grid: cloneGrid(last.grid),
            selection: copySelection2(last.selection),
            past: current.past.slice(0, -1),
            future: [currentSnapshot, ...current.future].slice(0, HISTORY_LIMIT),
          },
        },
        notice: { tone: 'info', text: `已撤销：${last.label}` },
      };
    }

    case 'REDO': {
      const current = state.tables[action.table];
      const next = current.future[0];
      if (!next) return { ...state, notice: { tone: 'warn', text: '没有可恢复的操作。' } };
      const currentSnapshot: Snapshot = {
        grid: cloneGrid(current.grid),
        selection: copySelection2(current.selection),
        label: next.label,
      };
      return {
        ...state,
        preview: cancelPreviewFor(state, action.table),
        tables: {
          ...state.tables,
          [action.table]: {
            grid: cloneGrid(next.grid),
            selection: copySelection2(next.selection),
            past: [...current.past, currentSnapshot].slice(-HISTORY_LIMIT),
            future: current.future.slice(1),
          },
        },
        notice: { tone: 'info', text: `已恢复：${next.label}` },
      };
    }

    case 'LOAD_DEMO': {
      const source = tableFrom(sourceFixture(), { anchor: { r: 1, c: 0 }, focus: { r: 2, c: 2 } });
      if (action.demo === 'text-growth') {
        const destGrid = destFixture();
        const tailStart = { r: destGrid.rows, c: 0 };
        const dest = tableFrom(destGrid, { anchor: { r: destGrid.rows - 1, c: 0 }, focus: { r: destGrid.rows - 1, c: 0 } });
        return {
          ...initialSession(),
          tables: { source, dest: { ...dest, past: dest.past, future: dest.future } },
          clipboard: demoTextPayload(),
          preview: { table: 'dest', request: { start: tailStart, mode: 'move', simplify: false, candidateIndex: 0 } },
          notice: {
            tone: 'info',
            text: '内置文本用例：从系统剪贴板读入 2 行 × 4 列纯文本，起点在表尾之后，预览会显示需要新增的行列。',
          },
        };
      }
      const dest = tableFrom(destFixture(), {
        anchor: { r: DEMO_HALF_COVER_START.r, c: DEMO_HALF_COVER_START.c },
        focus: { r: DEMO_HALF_COVER_START.r + 1, c: DEMO_HALF_COVER_START.c + 2 },
      });
      return {
        ...initialSession(),
        tables: { source, dest },
        clipboard: demoBlockPayload(),
        preview: {
          table: 'dest',
          request: {
            start: { ...DEMO_HALF_COVER_START },
            mode: action.demo === 'half-split' ? 'split' : 'move',
            simplify: false,
            candidateIndex: 0,
          },
        },
        notice: {
          tone: 'info',
          text:
            action.demo === 'half-split'
              ? '内置半块覆盖用例（拆开模式）：目标 2×2“合计”合并块只被盖住右半，左半会拆成碎片并保留文字与数值 0。'
              : '内置半块覆盖用例（移动模式）：目标 2×2“合计”合并块会被切到，预览给出了可用的移动起点。',
        },
      };
    }

    case 'RESET': {
      return {
        ...initialSession(),
        notice: { tone: 'info', text: '已重置：两张表、剪贴板和撤销历史都回到初始状态。' },
      };
    }

    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}

/** 便于测试：直接看某格的文字与数值，且不会把 0 当空值。 */
export function inspectCell(grid: Grid, r: number, c: number): { text: string; value: number | null } {
  const cell = cellAt(grid, r, c);
  return { text: cell.text, value: cell.value };
}
