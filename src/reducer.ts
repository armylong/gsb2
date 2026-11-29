import type {
  BoxState,
  Cell,
  Hinge,
  Item,
  ListOrder,
  PersistedState,
  Side,
  TransferEntry,
  TransferReport,
} from './types';
import {
  cellKey,
  getGrid,
  inBounds,
  occupiedCells,
  sameCell,
  validatePlacement,
} from './geometry';
import { createInitialState } from './seed';

export type Action =
  | { type: 'SELECT_GRID'; gridId: string }
  | { type: 'SET_HINGE'; hinge: Hinge }
  | { type: 'SELECT_CELL'; cell: Cell | null }
  | { type: 'SET_NARROW_SIDE'; side: Side }
  | { type: 'SET_LIST_ORDER'; order: ListOrder }
  | { type: 'PLACE_ITEM'; itemId: string; anchor: Cell; orientation: Item['orientation'] }
  | { type: 'REMOVE_PLACEMENT'; itemId: string }
  | { type: 'TOGGLE_BLOCKED'; side: Side; cell: Cell }
  | { type: 'TRANSFER'; targetGridId: string }
  | { type: 'DISMISS_TRANSFER' }
  | { type: 'RESET_ALL' };

function updateCurrentBox(state: PersistedState, fn: (box: BoxState) => BoxState): PersistedState {
  const box = state.boxes[state.currentGridId];
  return { ...state, boxes: { ...state.boxes, [state.currentGridId]: fn(box) } };
}

/** 摆放/改动后重新校验: 合法的转正, 不合法的留草案并写明原因 */
function revalidate(gridId: string, hinge: Hinge, items: Item[], blocked: BoxState['blocked']): Item[] {
  const grid = getGrid(gridId);
  return items.map((item) => {
    if (!item.anchor) return { ...item, draft: false, reason: undefined };
    const violation = validatePlacement(grid, hinge, items, blocked, item);
    return violation.ok
      ? { ...item, draft: false, reason: undefined }
      : { ...item, draft: true, reason: violation.reason };
  });
}

function toggleBlockedCell(cells: Cell[], cell: Cell): Cell[] {
  return cells.some((c) => sameCell(c, cell))
    ? cells.filter((c) => !sameCell(c, cell))
    : [...cells, cell];
}

/**
 * 盒型迁移: 原盒标记原样保留; 新盒只套用能对上(不越界/不撞封格/不撞已正式摆放)的位置,
 * 其余器材摘为未摆放并逐件给出原因.
 */
function transferTo(state: PersistedState, targetGridId: string): PersistedState {
  if (targetGridId === state.currentGridId) return state;
  const from = state.boxes[state.currentGridId];
  const targetGrid = getGrid(targetGridId);
  const existing = state.boxes[targetGridId];
  // 不同格数下, 新盒里超出边界的历史封格坐标先剔除
  const safeBlocked: BoxState['blocked'] = {
    A: existing.blocked.A.filter((c) => inBounds(targetGrid, c)),
    B: existing.blocked.B.filter((c) => inBounds(targetGrid, c)),
  };

  const placed: Item[] = [];
  const entries: TransferEntry[] = [];
  const occA = new Map<string, string>();
  const occB = new Map<string, string>();
  const blockA = new Set(safeBlocked.A.map(cellKey));
  const blockB = new Set(safeBlocked.B.map(cellKey));

  // 新盒里原有器材继续保留并参与占位判断
  for (const old of existing.items) {
    if (old.anchor && !old.draft) {
      const sides: Side[] = old.side === 'AB' ? ['A', 'B'] : [old.side];
      for (const side of sides) {
        const map = side === 'A' ? occA : occB;
        for (const cell of occupiedCells(old)) map.set(cellKey(cell), old.id);
      }
    }
  }

  for (const src of from.items) {
    const entry: TransferEntry = {
      itemId: src.id,
      code: src.code,
      name: src.name,
      applied: false,
      reason: '',
    };
    if (!src.anchor) {
      entry.reason = '原盒中未摆放, 保持未摆放';
      entries.push(entry);
      placed.push({ ...src, anchor: null, draft: false, reason: undefined });
      continue;
    }
    const cells = occupiedCells(src);
    if (cells.some((c) => !inBounds(targetGrid, c))) {
      entry.reason = `新盒格数不同, 原位置(首格 ${src.anchor.r + 1} 行 ${src.anchor.c + 1} 列)越界`;
      entries.push(entry);
      placed.push({ ...src, anchor: null, draft: false, reason: undefined });
      continue;
    }
    const sides: Side[] = src.side === 'AB' ? ['A', 'B'] : [src.side];
    let conflict = '';
    for (const side of sides) {
      const block = side === 'A' ? blockA : blockB;
      const occ = side === 'A' ? occA : occB;
      for (const cell of cells) {
        const key = cellKey(cell);
        if (block.has(key)) {
          conflict = `对应位置在新盒 ${side} 面是封格`;
          break;
        }
        const owner = occ.get(key);
        if (owner && owner !== src.id) {
          conflict = `对应位置在新盒 ${side} 面已被占用`;
          break;
        }
      }
      if (conflict) break;
    }
    if (conflict) {
      entry.reason = conflict;
      entries.push(entry);
      placed.push({ ...src, anchor: null, draft: false, reason: undefined });
      continue;
    }
    entry.applied = true;
    entry.reason = src.draft ? '原盒中为冲突草案, 新盒位置可用, 已转为正式摆放' : '位置可对上, 已套用';
    entries.push(entry);
    const moved: Item = { ...src, anchor: { ...src.anchor }, draft: false, reason: undefined };
    placed.push(moved);
    for (const side of sides) {
      const map = side === 'A' ? occA : occB;
      for (const cell of cells) map.set(cellKey(cell), moved.id);
    }
  }

  // 新盒原有器材 + 迁入器材合并(同 id 以迁入为准)
  const incomingIds = new Set(placed.map((i) => i.id));
  const merged = [...existing.items.filter((i) => !incomingIds.has(i.id)), ...placed];
  const report: TransferReport = {
    fromGrid: state.currentGridId,
    toGrid: targetGridId,
    at: Date.now(),
    entries,
  };
  return {
    ...state,
    currentGridId: targetGridId,
    boxes: {
      ...state.boxes,
      [targetGridId]: {
        ...existing,
        blocked: safeBlocked,
        items: revalidate(targetGridId, existing.hinge, merged, safeBlocked),
        transfer: report,
      },
    },
  };
}

export function reducer(state: PersistedState, action: Action): PersistedState {
  switch (action.type) {
    case 'SELECT_GRID':
      return { ...state, currentGridId: action.gridId, selected: null };
    case 'SET_HINGE':
      return updateCurrentBox(state, (box) => ({
        ...box,
        hinge: action.hinge,
        items: revalidate(box.gridId, action.hinge, box.items, box.blocked),
      }));
    case 'SELECT_CELL':
      return { ...state, selected: action.cell };
    case 'SET_NARROW_SIDE':
      return { ...state, narrowSide: action.side };
    case 'SET_LIST_ORDER':
      return { ...state, listOrder: action.order };
    case 'PLACE_ITEM': {
      return updateCurrentBox(state, (box) => {
        const items = box.items.map((item) =>
          item.id === action.itemId
            ? { ...item, anchor: { ...action.anchor }, orientation: action.orientation }
            : item,
        );
        return { ...box, items: revalidate(box.gridId, box.hinge, items, box.blocked) };
      });
    }
    case 'REMOVE_PLACEMENT':
      return updateCurrentBox(state, (box) => {
        const items = box.items.map((item) =>
          item.id === action.itemId
            ? { ...item, anchor: null, draft: false, reason: undefined }
            : item,
        );
        return { ...box, items: revalidate(box.gridId, box.hinge, items, box.blocked) };
      });
    case 'TOGGLE_BLOCKED':
      return updateCurrentBox(state, (box) => {
        const blocked: BoxState['blocked'] = {
          ...box.blocked,
          [action.side]: toggleBlockedCell(box.blocked[action.side], action.cell),
        };
        return { ...box, blocked, items: revalidate(box.gridId, box.hinge, box.items, blocked) };
      });
    case 'TRANSFER':
      return transferTo(state, action.targetGridId);
    case 'DISMISS_TRANSFER':
      return updateCurrentBox(state, (box) => ({ ...box, transfer: null }));
    case 'RESET_ALL':
      return createInitialState();
    default:
      return state;
  }
}
