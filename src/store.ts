import { computed, reactive, ref, watch } from 'vue';
import type {
  Board,
  BoardId,
  BoardView,
  EngineState,
  HistoryPlan,
  Item,
  Operation,
  Selection,
  FlashState,
} from './types';
import {
  addItem,
  alignSelection,
  commitItemEdit,
  commitMove,
  commitRotate,
  copySelectionToBoard,
  createGroupFromSelection,
  deleteSelection,
  executeRedo,
  executeUndo,
  expandSelection,
  moveSelectionToBoard,
  planUndo,
  reorderSelection,
  selectionBounds,
  ungroupSelection,
  type AlignMode,
  type OrderMode,
} from './core/engine';
import { buildScenario, DEFAULT_SCENARIO_ID } from './core/scenarios';
import { loadState, saveState } from './core/persist';
import { boardItemsBounds, itemBounds, type Rect } from './core/geometry';

export type PanelTab = 'history' | 'routes';

const loaded = loadState();
const initialScenario = loaded?.scenarioId ?? DEFAULT_SCENARIO_ID;
const initial = loaded?.state ?? buildScenario(initialScenario);

export const engine = reactive<EngineState>(initial);
export const selection = reactive<Selection>({ boardId: 'east', ids: [], drill: false });
export const flash = ref<FlashState>({});
export const historyPanelOpen = ref(true);
export const activeTab = ref<PanelTab>('history');
export const scenarioId = ref<string>(initialScenario);
export const notice = ref<{ text: string; tone: 'info' | 'warn' } | null>(null);
export const pendingUndo = ref<{ targetId: string | null; plan: HistoryPlan } | null>(null);
export const savedAt = ref<number | null>(null);

let flashNonce = 0;

export const boards = computed(() => engine.boards);
export const activeBoard = computed(
  () => engine.boards.find((b) => b.id === engine.activeBoardId) ?? engine.boards[0],
);

export function boardById(id: BoardId | null): Board | undefined {
  return engine.boards.find((b) => b.id === id);
}

export function effectiveSelectionIds(): string[] {
  const board = boardById(selection.boardId);
  if (!board) return [];
  return selection.drill ? selection.ids : expandSelection(engine, board.id, selection.ids);
}

/** Selected ids on the active board, as the keyboard shortcuts see them. */
export function currentSelectionIds(): string[] {
  return effectiveSelectionIds();
}

export function selectBoard(boardId: BoardId): void {
  if (engine.activeBoardId === boardId) return;
  engine.activeBoardId = boardId;
  selection.boardId = boardId;
  selection.ids = [];
  selection.drill = false;
}

export function setSelection(boardId: BoardId, ids: string[], drill = false): void {
  selection.boardId = boardId;
  selection.ids = ids;
  selection.drill = drill;
}

export function toggleSelection(boardId: BoardId, id: string, additive: boolean, drill = false): void {
  const expand = (ids: string[]) => (drill ? ids : expandSelection(engine, boardId, ids));
  if (selection.boardId !== boardId) {
    selection.boardId = boardId;
    selection.ids = expand([id]);
    selection.drill = drill;
    return;
  }
  const addIds = expand([id]);
  if (!additive) {
    selection.ids = addIds;
    selection.drill = drill;
    return;
  }
  const current = new Set(
    selection.drill ? selection.ids : expandSelection(engine, boardId, selection.ids),
  );
  for (const x of addIds) {
    if (current.has(x)) current.delete(x);
    else current.add(x);
  }
  selection.ids = [...current];
  selection.drill = selection.drill && drill;
}

export function clearSelection(): void {
  selection.ids = [];
  selection.drill = false;
}

export function selectedItems(): Item[] {
  const board = boardById(selection.boardId);
  if (!board) return [];
  const ids = new Set(effectiveSelectionIds());
  return board.items.filter((i) => ids.has(i.id));
}

export const selectionRect = computed<Rect | null>(() => {
  const board = boardById(selection.boardId);
  if (!board) return null;
  return selectionBounds(board, effectiveSelectionIds());
});

export function persistNow(): void {
  saveState(engine, scenarioId.value);
  savedAt.value = Date.now();
}

watch(
  engine,
  () => {
    persistNow();
  },
  { deep: true },
);

watch(scenarioId, () => persistNow());

function afterChange(label: string): void {
  persistNow();
  notice.value = { text: label, tone: 'info' };
}

export function createTextBlock(at?: { x: number; y: number }): void {
  const board = activeBoard.value;
  const center = at ?? { x: board.width / 2, y: board.height / 2 };
  const op = addItem(engine, board.id, 'text', center);
  selection.boardId = board.id;
  const added = op.patches.find((p) => p.t === 'add');
  selection.ids = added && added.t === 'add' ? [added.item.id] : [];
  afterChange(`已放置文字块（${board.name}）`);
}

export function createArrow(at?: { x: number; y: number }): void {
  const board = activeBoard.value;
  const center = at ?? { x: board.width / 2, y: board.height / 2 };
  const op = addItem(engine, board.id, 'arrow', center);
  selection.boardId = board.id;
  const added = op.patches.find((p) => p.t === 'add');
  selection.ids = added && added.t === 'add' ? [added.item.id] : [];
  afterChange(`已放置箭头（${board.name}）`);
}

export function applyMove(
  boardId: BoardId,
  moves: { id: string; before: { x: number; y: number }; after: { x: number; y: number } }[],
): void {
  const op = commitMove(engine, boardId, moves);
  if (op) afterChange(`移动完成 · ${boardById(boardId)?.name}`);
}

export function applyRotate(
  boardId: BoardId,
  rotations: {
    id: string;
    before: number;
    after: number;
    beforePos?: { x: number; y: number };
    afterPos?: { x: number; y: number };
  }[],
): void {
  const op = commitRotate(engine, boardId, rotations);
  if (op) afterChange(`旋转完成 · ${boardById(boardId)?.name}`);
}

export function applyEdit(
  boardId: BoardId,
  itemId: string,
  patch: Record<string, unknown>,
  label?: string,
): void {
  const op = commitItemEdit(engine, boardId, itemId, patch as never, 'style', label);
  if (op) afterChange(`${label ?? '属性已更新'} · ${boardById(boardId)?.name}`);
}

export function applyAlign(mode: AlignMode): void {
  if (!selection.boardId || !selection.ids.length) return;
  const op = alignSelection(engine, selection.boardId, effectiveSelectionIds(), mode);
  if (op) afterChange(`${op.label} · ${boardById(selection.boardId)?.name}`);
}

export function applyOrder(mode: OrderMode): void {
  if (!selection.boardId || !selection.ids.length) return;
  const op = reorderSelection(engine, selection.boardId, effectiveSelectionIds(), mode);
  if (op) afterChange(`${op.label} · ${boardById(selection.boardId)?.name}`);
}

export function deleteSelected(): void {
  if (!selection.boardId || !selection.ids.length) return;
  const op = deleteSelection(engine, selection.boardId, effectiveSelectionIds());
  if (op) {
    selection.ids = [];
    afterChange(`${op.label} · ${boardById(selection.boardId)?.name}`);
  }
}

export function groupSelected(): void {
  if (!selection.boardId || selection.ids.length < 2) return;
  const op = createGroupFromSelection(engine, selection.boardId, selection.ids);
  if (op) {
    selection.ids = expandSelection(engine, selection.boardId, selection.ids);
    afterChange(`已编组 · ${boardById(selection.boardId)?.name}`);
  }
}

export function ungroupSelected(): void {
  if (!selection.boardId || !selection.ids.length) return;
  const op = ungroupSelection(engine, selection.boardId, selection.ids);
  if (op) afterChange(`已解散字组 · ${boardById(selection.boardId)?.name}`);
}

export function copyToOtherBoard(targetBoardId?: BoardId, targetPoint?: { x: number; y: number }): void {
  const source = selection.boardId;
  if (!source || !selection.ids.length) return;
  const target = targetBoardId ?? engine.boards.find((b) => b.id !== source)?.id;
  if (!target) return;
  const op = copySelectionToBoard(engine, source, target, selection.ids, { target: targetPoint });
  if (op) {
    const isAdd = (p: (typeof op.patches)[number]): p is Extract<typeof p, { t: 'add' }> => p.t === 'add';
    const added = op.patches.filter(isAdd).map((p) => p.item.id);
    selectBoard(target);
    setSelection(target, added, false);
    afterChange(`${op.label}`);
  }
}

export function moveToOtherBoard(targetBoardId?: BoardId, targetPoint?: { x: number; y: number }): void {
  const source = selection.boardId;
  if (!source || !selection.ids.length) return;
  const target = targetBoardId ?? engine.boards.find((b) => b.id !== source)?.id;
  if (!target) return;
  const op = moveSelectionToBoard(engine, source, target, selection.ids, { target: targetPoint });
  if (op) {
    const isAdd = (p: (typeof op.patches)[number]): p is Extract<typeof p, { t: 'add' }> => p.t === 'add';
    const movedIds = op.patches.filter(isAdd).map((p) => p.item.id);
    // Follow the group to its new wall so the result is visible immediately.
    selectBoard(target);
    setSelection(target, movedIds, false);
    afterChange(`${op.label} · 跨板整体可撤销`);
  }
}

export function findItemInBoard(boardId: BoardId, itemId: string): Item | undefined {
  return boardById(boardId)?.items.find((i) => i.id === itemId);
}

export function requestUndo(targetId?: string): void {
  const plan = planUndo(engine, targetId);
  if (!plan) {
    notice.value = { text: '当前板没有可撤销的操作', tone: 'warn' };
    return;
  }
  // Plain undo of the newest op on this board runs immediately: its scope is
  // just this board, and the toast plus the history banner state that. Any
  // wider scope (cross-board, bundled, or jumping back to an older op) opens
  // the impact preview first.
  const simple = !targetId && plan.ops.length === 1 && !plan.ops[0].spansBoards;
  if (simple) {
    runUndo(null);
    return;
  }
  pendingUndo.value = { targetId: targetId ?? null, plan };
  activeTab.value = 'history';
}

function runUndo(targetId: string | null): void {
  const result = executeUndo(engine, targetId ?? undefined);
  if (!result) return;
  const refs = result.changes;
  const boardNames = refs.map((c) => boardById(c.boardId)?.name ?? c.boardId).join(' + ');
  afterChange(
    `已撤销：${result.batch.label} · 影响范围 ${boardNames}（当前板 ${boardById(engine.activeBoardId)?.name ?? ''}）`,
  );
  autoLocateChanges(refs);
  // Follow content: switch to the first affected board if the current one
  // had nothing reverted.
  if (!refs.some((r) => r.boardId === engine.activeBoardId) && refs[0]) {
    selectBoard(refs[0].boardId);
  }
}

export function confirmUndo(): void {
  const pending = pendingUndo.value;
  if (!pending) return;
  pendingUndo.value = null;
  runUndo(pending.targetId);
}

export function cancelUndo(): void {
  pendingUndo.value = null;
}

export function undoNow(): void {
  requestUndo();
}

export function redoNow(): void {
  const batch = executeRedo(engine);
  if (!batch) {
    notice.value = { text: '没有可重做的操作', tone: 'warn' };
    return;
  }
  afterChange(`已重做：${batch.label}`);
  autoLocateChanges(batch.changes);
}

export const canRedo = computed(() => engine.redoStack.length > 0);

export function activeBoardOps(): Operation[] {
  return engine.ops.filter((o) => o.boardIds.includes(engine.activeBoardId));
}

export function visibleOps(): Operation[] {
  return engine.ops;
}

export interface RouteView {
  routeId: number;
  /** Applied ops on this route, ascending. */
  ops: Operation[];
  /** Undone ops archived from this route, ascending. */
  archivedOps: Operation[];
  current: boolean;
  branchStart: boolean;
}

export function routeList(): RouteView[] {
  const appliedByRoute = new Map<number, Operation[]>();
  for (const op of engine.ops) {
    const list = appliedByRoute.get(op.routeId) ?? [];
    list.push(op);
    appliedByRoute.set(op.routeId, list);
  }
  const archivedByRoute = new Map<number, Operation[]>();
  for (const op of engine.archive) {
    const list = archivedByRoute.get(op.routeId) ?? [];
    list.push(op);
    archivedByRoute.set(op.routeId, list);
  }
  const ids = [...new Set([...appliedByRoute.keys(), ...archivedByRoute.keys()])].sort((a, b) => a - b);
  return ids.map((routeId) => {
    const ops = (appliedByRoute.get(routeId) ?? []).sort((a, b) => a.seq - b.seq);
    const archivedOps = (archivedByRoute.get(routeId) ?? []).sort((a, b) => a.seq - b.seq);
    return {
      routeId,
      ops,
      archivedOps,
      current: routeId === engine.currentRouteId,
      branchStart: ops.some((o) => o.branchStart),
    };
  });
}

export const currentRouteId = computed(() => engine.currentRouteId);
export const archiveCount = computed(() => engine.archive.length);

export function itemVisible(board: Board, item: Item): boolean {
  return rectFullyVisible(board, itemBounds(item));
}

export function boardContentVisible(board: Board): boolean {
  const bounds = boardItemsBounds(board);
  return bounds ? rectFullyVisible(board, bounds) : true;
}

export function centerViewOnRect(board: Board, rect: Rect, minScale = 0, maxScale = 0.5): void {
  const vw = board.view.viewportW || rootViewport(board.id).w;
  const vh = board.view.viewportH || rootViewport(board.id).h;
  const scale = clamp(
    Math.min((vw * 0.72) / Math.max(rect.w, 1), (vh * 0.72) / Math.max(rect.h, 1)),
    Math.max(0.02, minScale || board.view.scale * 0.5),
    Math.max(maxScale, board.view.scale),
  );
  board.view.scale = Math.round(scale * 1000) / 1000;
  board.view.panX = vw / 2 - (rect.x + rect.w / 2) * board.view.scale;
  board.view.panY = vh / 2 - (rect.y + rect.h / 2) * board.view.scale;
  board.view.panX = Math.round(board.view.panX);
  board.view.panY = Math.round(board.view.panY);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function bumpFlash(boardId: BoardId, ids: string[]): void {
  flashNonce += 1;
  flash.value = { ...flash.value, [boardId]: { ids, nonce: flashNonce } };
}

export function clearFlash(): void {
  flash.value = {};
}

export function autoLocateChanges(changes: { boardId: BoardId; snapshots: Item[] }[]): void {
  for (const ref of changes) {
    const board = boardById(ref.boardId);
    if (!board) continue;
    const items = ref.snapshots
      .map((snap) => board.items.find((i) => i.id === snap.id) ?? snap)
      .filter(Boolean);
    const bounds = items.length ? boundsOf(items) : null;
    if (!bounds) continue;
    // Only intervene when the change actually landed outside the viewport; the
    // user's own zoom and scroll stay untouched otherwise.
    if (!rectFullyVisible(board, bounds)) centerViewOnRect(board, bounds);
    bumpFlash(ref.boardId, items.map((i) => i.id));
  }
}

function boundsOf(items: Item[]): Rect | null {
  if (!items.length) return null;
  const x = Math.min(...items.map((i) => itemBounds(i).x));
  const y = Math.min(...items.map((i) => itemBounds(i).y));
  const right = Math.max(...items.map((i) => itemBounds(i).x + itemBounds(i).w));
  const bottom = Math.max(...items.map((i) => itemBounds(i).y + itemBounds(i).h));
  return { x, y, w: right - x, h: bottom - y };
}

function rectFullyVisible(board: Board, rect: Rect): boolean {
  const v = board.view;
  const vx = -v.panX / v.scale;
  const vy = -v.panY / v.scale;
  const vw = v.viewportW / v.scale;
  const vh = v.viewportH / v.scale;
  const pad = 24 / v.scale;
  return (
    rect.x >= vx + pad &&
    rect.y >= vy + pad &&
    rect.x + rect.w <= vx + vw - pad &&
    rect.y + rect.h <= vy + vh - pad
  );
}

export interface LocatableTarget {
  boardId: BoardId;
  ids: string[];
  bounds: Rect;
}

export function undoLocatableTargets(): LocatableTarget[] {
  const batch = engine.lastUndo;
  if (!batch) return [];
  const result: LocatableTarget[] = [];
  for (const ref of batch.changes) {
    const board = boardById(ref.boardId);
    if (!board) continue;
    const items = ref.snapshots.map((snap) => board.items.find((i) => i.id === snap.id) ?? snap);
    const bounds = boundsOf(items);
    if (bounds) result.push({ boardId: ref.boardId, ids: items.map((i) => i.id), bounds });
  }
  return result;
}

export function locateLastUndo(target: LocatableTarget): void {
  const board = boardById(target.boardId);
  if (!board) return;
  centerViewOnRect(board, target.bounds);
  bumpFlash(target.boardId, target.ids);
  selectBoard(target.boardId);
  setSelection(target.boardId, target.ids);
  afterChange(`已定位到「${board.name}」的变更对象`);
}

export function locateItem(boardId: BoardId, itemId: string): void {
  // Items can have moved to the other wall since the operation was recorded,
  // so fall back to whichever board currently holds them.
  let board = boardById(boardId);
  let item = findItemInBoard(boardId, itemId);
  if (!item) {
    board = engine.boards.find((b) => b.items.some((i) => i.id === itemId));
    item = board?.items.find((i) => i.id === itemId);
  }
  if (!board || !item) {
    notice.value = { text: '该对象已不存在（可能已被撤销删除）', tone: 'warn' };
    return;
  }
  const bounds = itemBounds(item);
  centerViewOnRect(board, bounds);
  bumpFlash(board.id, [itemId]);
  selectBoard(board.id);
  setSelection(board.id, [itemId], true);
}

export function loadScenario(id: string): void {
  const state = buildScenario(id);
  Object.assign(engine, state);
  scenarioId.value = id;
  selection.boardId = state.activeBoardId;
  selection.ids = [];
  selection.drill = false;
  pendingUndo.value = null;
  afterChange(`已载入「${id === 'cross-board' ? '跨板参考例' : '标准两墙'}」`);
}

export function resetToScenario(): void {
  loadScenario(scenarioId.value);
}

const viewportSizes = new Map<BoardId, { w: number; h: number }>();

export function registerViewport(boardId: BoardId, w: number, h: number): void {
  viewportSizes.set(boardId, { w, h });
  const board = boardById(boardId);
  if (!board) return;
  if (Math.abs(board.view.viewportW - Math.round(w)) > 1 || Math.abs(board.view.viewportH - Math.round(h)) > 1) {
    board.view.viewportW = Math.round(w);
    board.view.viewportH = Math.round(h);
  }
}

export function rootViewport(boardId: BoardId): { w: number; h: number } {
  return viewportSizes.get(boardId) ?? { w: 800, h: 480 };
}

export function setView(boardId: BoardId, view: Partial<BoardView>): void {
  const board = boardById(boardId);
  if (!board) return;
  Object.assign(board.view, view);
  persistNow();
}
