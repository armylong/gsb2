import type {
  Board,
  BoardId,
  BoardChangeRef,
  EngineState,
  Group,
  GroupPatch,
  HistoryPlan,
  Item,
  ItemPatch,
  OpKind,
  Operation,
  PartialItem,
  UndoBatch,
} from '../types';
import { applyGroupPatches, applyItemPatches, findBoard } from './patches';
import { itemBounds, unionBounds, type Rect } from './geometry';
import { clone } from './clone';

export interface OpDraft {
  kind: OpKind;
  label: string;
  patches: ItemPatch[];
  groupPatches?: GroupPatch[];
  crossNote?: string;
  /** Extra lineage (e.g. source ids of a copy) that later edits derive from. */
  lineage?: string[];
}

const now = () => Date.now();

export function blankState(boards: Board[], groups: Group[]): EngineState {
  return {
    boards,
    groups,
    ops: [],
    archive: [],
    redoStack: [],
    nextSeq: 1,
    nextRouteId: 2,
    currentRouteId: 1,
    nextItemId: 1,
    nextGroupId: 1,
    branchPending: false,
    activeBoardId: boards[0]?.id ?? '',
    lastUndo: null,
  };
}

export function newItemId(state: EngineState, prefix = 'it'): string {
  while (true) {
    const id = `${prefix}-${state.nextItemId++}`;
    const taken = state.boards.some((b) => b.items.some((i) => i.id === id));
    if (!taken) return id;
  }
}

export function newGroupId(state: EngineState): string {
  while (true) {
    const id = `g-${state.nextGroupId++}`;
    if (!state.groups.some((g) => g.id === id)) return id;
  }
}

function opBoardIds(patches: ItemPatch[]): BoardId[] {
  const ids = new Set<BoardId>();
  for (const p of patches) ids.add(p.boardId);
  return [...ids];
}

export function commitOperation(state: EngineState, draft: OpDraft): Operation {
  const patches = clone(draft.patches);
  const groupPatches = clone(draft.groupPatches ?? []);
  applyItemPatches(state.boards, patches, 'forward');
  applyGroupPatches(state.groups, groupPatches, 'forward');

  let branchStart = false;
  if (state.branchPending) {
    state.currentRouteId = state.nextRouteId++;
    state.branchPending = false;
    branchStart = true;
    state.redoStack = [];
  }
  const boardIds = opBoardIds(patches);
  const lineage = new Set<string>(draft.lineage ?? []);
  for (const patch of patches) {
    switch (patch.t) {
      case 'add':
      case 'remove':
        lineage.add(patch.item.id);
        if (patch.item.groupId) lineage.add(patch.item.groupId);
        break;
      case 'update':
        lineage.add(patch.itemId);
        break;
      case 'reorder':
        lineage.add(patch.itemId);
        break;
      case 'reorder-all':
        for (const id of patch.after) lineage.add(id);
        break;
    }
  }
  for (const patch of groupPatches) {
    if (patch.t === 'addGroup' || patch.t === 'removeGroup') lineage.add(patch.group.id);
    else lineage.add(patch.groupId);
  }
  const op: Operation = {
    id: `op-${state.nextSeq}`,
    seq: state.nextSeq++,
    routeId: state.currentRouteId,
    branchStart,
    kind: draft.kind,
    label: draft.label,
    boardIds,
    spansBoards: boardIds.length > 1,
    crossNote: draft.crossNote,
    patches,
    groupPatches,
    lineage: [...lineage],
    applied: true,
    ts: now(),
  };
  state.ops.push(op);
  state.lastUndo = null;
  return op;
}

export function touchSetOfOp(op: Operation): { items: Set<string>; groups: Set<string> } {
  const items = new Set<string>();
  const groups = new Set<string>();
  for (const line of op.lineage) {
    // Ids are namespaced: item ids contain '-t-' / '-a-' style prefixes, groups start with g-.
    if (line.startsWith('g-')) groups.add(line);
    else items.add(line);
  }
  return { items, groups };
}

function intersects(a: Set<string>, b: Set<string>): boolean {
  for (const x of a) if (b.has(x)) return true;
  return false;
}

/**
 * Plan an undo. Without a target it picks the newest operation touching the
 * active board (normal, board-scoped undo). With a target it plans a jump back
 * to just before that operation, pulling in every later operation that shares
 * items or groups with it so the result is always coherent.
 */
export function planUndo(state: EngineState, targetId?: string): HistoryPlan | null {
  const applied = state.ops;
  let target: Operation | undefined;
  if (targetId) {
    target = applied.find((o) => o.id === targetId);
    if (!target) return null;
  } else {
    target = [...applied].reverse().find((o) => o.boardIds.includes(state.activeBoardId));
    if (!target) return null;
  }

  const scopeBoardId = target.boardIds.includes(state.activeBoardId)
    ? state.activeBoardId
    : target.boardIds[0];

  // Timeline rewind: every later op on the scope board is reverted, so the
  // board returns to the state it had just before the target op.
  let base: Operation[];
  if (targetId) {
    base = applied.filter(
      (o) => o.id === target.id || (o.seq > target!.seq && o.boardIds.includes(scopeBoardId)),
    );
  } else {
    base = [target];
  }

  // Dependency closure: later ops anywhere (including the other wall) that
  // touch the same items or groups must be reverted with them, otherwise a
  // cross-wall move would leave edits pointing at objects on the wrong wall.
  const items = new Set<string>();
  const groups = new Set<string>();
  for (const op of base) {
    const t = touchSetOfOp(op);
    t.items.forEach((x) => items.add(x));
    t.groups.forEach((x) => groups.add(x));
  }

  const dependents: Operation[] = [];
  const appliedAfter = applied
    .filter((o) => o.seq > target!.seq && !base.some((b) => b.id === o.id))
    .sort((a, b) => a.seq - b.seq);
  for (const op of appliedAfter) {
    const s = touchSetOfOp(op);
    if (intersects(s.items, items) || intersects(s.groups, groups)) {
      dependents.push(op);
      s.items.forEach((x) => items.add(x));
      s.groups.forEach((x) => groups.add(x));
    }
  }

  const timelineOps = targetId
    ? base.filter((o) => o.id !== target.id && o.seq > target.seq)
    : [];
  const ops = [...base, ...dependents].sort((a, b) => b.seq - a.seq);
  const crossBoardOps = ops.filter((o) => o.spansBoards);
  const otherBoardIds = [...new Set(ops.flatMap((o) => o.boardIds))].filter(
    (id) => id !== scopeBoardId,
  );
  return {
    target,
    scopeBoardId,
    ops,
    dependentOps: dependents,
    timelineOps,
    crossBoardOps,
    otherBoardIds,
    changes: collectChanges(state, ops),
  };
}

function collectChanges(state: EngineState, ops: Operation[]): BoardChangeRef[] {
  const byBoard = new Map<BoardId, { ids: Set<string>; snapshots: Map<string, Item> }>();
  for (const op of ops) {
    for (const p of op.patches) {
      let map = byBoard.get(p.boardId);
      if (!map) {
        map = { ids: new Set(), snapshots: new Map() };
        byBoard.set(p.boardId, map);
      }
      switch (p.t) {
        case 'add':
        case 'remove':
          map.ids.add(p.item.id);
          map.snapshots.set(p.item.id, clone(p.item));
          break;
        case 'update':
          map.ids.add(p.itemId);
          break;
        case 'reorder':
          map.ids.add(p.itemId);
          break;
        case 'reorder-all':
          for (const id of p.after) map.ids.add(id);
          break;
      }
    }
  }
  return [...byBoard.entries()].map(([boardId, m]) => {
    const snapshots: Item[] = [];
    for (const id of m.ids) {
      const current = findBoard(state.boards, boardId)?.items.find((i) => i.id === id);
      const snap = current ?? m.snapshots.get(id);
      if (snap) snapshots.push(clone(snap));
    }
    return { boardId, itemIds: [...m.ids], snapshots };
  });
}

export interface UndoResult {
  batch: UndoBatch;
  changes: BoardChangeRef[];
}

export function executePlan(state: EngineState, plan: HistoryPlan): UndoResult {
  const before = collectChanges(state, plan.ops);
  for (const op of plan.ops) {
    applyItemPatches(state.boards, op.patches, 'reverse');
    applyGroupPatches(state.groups, op.groupPatches, 'reverse');
    op.applied = false;
  }
  state.ops = state.ops.filter((o) => o.applied);
  for (const op of plan.ops) if (!state.archive.some((a) => a.id === op.id)) state.archive.push(op);

  const forwardOrder = [...plan.ops].sort((a, b) => a.seq - b.seq);
  const changes = collectChanges(state, forwardOrder);
  const batch: UndoBatch = {
    id: `undo-${now()}-${forwardOrder[0]?.seq ?? 0}`,
    opIds: forwardOrder.map((o) => o.id),
    label: plan.ops.length === 1 ? plan.ops[0].label : `${plan.ops.length} 条操作（至「${plan.ops[0].label}」）`,
    changes,
    boardIds: [...new Set(forwardOrder.flatMap((o) => o.boardIds))],
    ts: now(),
  };
  state.redoStack.push(batch);
  if (state.redoStack.length > 40) state.redoStack.shift();
  state.branchPending = true;
  state.lastUndo = batch;
  // Keep snapshots from before the undo so locating still works when items were removed.
  for (const ref of batch.changes) {
    const beforeRef = before.find((b) => b.boardId === ref.boardId);
    if (!beforeRef) continue;
    const known = new Set(ref.snapshots.map((s) => s.id));
    for (const snap of beforeRef.snapshots) if (!known.has(snap.id)) ref.snapshots.push(snap);
  }
  return { batch, changes: batch.changes };
}

export function executeUndo(state: EngineState, targetId?: string): UndoResult | null {
  const plan = planUndo(state, targetId);
  if (!plan) return null;
  return executePlan(state, plan);
}

export function executeRedo(state: EngineState): UndoBatch | null {
  const batch = state.redoStack.pop();
  if (!batch) return null;
  const ops = [...state.archive]
    .filter((o) => batch.opIds.includes(o.id))
    .sort((a, b) => a.seq - b.seq);
  for (const op of ops) {
    applyItemPatches(state.boards, op.patches, 'forward');
    applyGroupPatches(state.groups, op.groupPatches, 'forward');
    op.applied = true;
    state.ops.push(op);
  }
  state.archive = state.archive.filter((o) => !batch.opIds.includes(o.id));
  state.ops.sort((a, b) => a.seq - b.seq);
  state.branchPending = false;
  if (ops.length) state.currentRouteId = ops[ops.length - 1].routeId;
  state.lastUndo = null;
  return batch;
}

// ---------------------------------------------------------------------------
// Editing helpers
// -------------------------------------------------------------------------

export function expandSelection(state: EngineState, boardId: BoardId, ids: string[]): string[] {
  const board = findBoard(state.boards, boardId);
  if (!board) return ids;
  const groupIds = new Set<string>();
  for (const id of ids) {
    const item = board.items.find((i) => i.id === id);
    if (item?.groupId) groupIds.add(item.groupId);
  }
  if (!groupIds.size) return ids;
  const result = new Set(ids);
  for (const item of board.items) if (item.groupId && groupIds.has(item.groupId)) result.add(item.id);
  return [...result];
}

export function commitMove(
  state: EngineState,
  boardId: BoardId,
  moves: { id: string; before: { x: number; y: number }; after: { x: number; y: number } }[],
): Operation | null {
  if (!moves.length) return null;
  const patches: ItemPatch[] = moves.map((m) => ({
    t: 'update',
    boardId,
    itemId: m.id,
    before: { x: m.before.x, y: m.before.y },
    after: { x: m.after.x, y: m.after.y },
  }));
  return commitOperation(state, {
    kind: 'move',
    label: moves.length > 1 ? `移动 ${moves.length} 件` : '移动字块',
    patches,
  });
}

export interface RotateEntry {
  id: string;
  before: number;
  after: number;
  /** When rotating around a group pivot, item centres also move. */
  beforePos?: { x: number; y: number };
  afterPos?: { x: number; y: number };
}

export function commitRotate(
  state: EngineState,
  boardId: BoardId,
  items: RotateEntry[],
): Operation | null {
  if (!items.length) return null;
  const patches: ItemPatch[] = items.map((i) => {
    const before: PartialItem = { rotation: normalizeAngle(i.before) };
    const after: PartialItem = { rotation: normalizeAngle(i.after) };
    if (i.beforePos && i.afterPos) {
      before.x = i.beforePos.x;
      before.y = i.beforePos.y;
      after.x = i.afterPos.x;
      after.y = i.afterPos.y;
    }
    return { t: 'update', boardId, itemId: i.id, before, after };
  });
  return commitOperation(state, {
    kind: 'rotate',
    label: items.length > 1 ? `旋转 ${items.length} 件` : '旋转字块',
    patches,
  });
}

export function normalizeAngle(deg: number): number {
  let d = Math.round(deg * 10) / 10;
  d = ((d % 360) + 360) % 360;
  return d;
}

const EDITABLE_FIELDS = new Set<keyof PartialItem>([
  'text',
  'fontSize',
  'w',
  'h',
  'rotation',
  'color',
  'direction',
  'x',
  'y',
  'note',
]);

export function commitItemEdit(
  state: EngineState,
  boardId: BoardId,
  itemId: string,
  after: PartialItem,
  kind: OpKind = 'style',
  label?: string,
): Operation | null {
  const board = findBoard(state.boards, boardId);
  const item = board?.items.find((i) => i.id === itemId);
  if (!board || !item) return null;
  const before: PartialItem = {};
  const clean: PartialItem = {};
  for (const key of Object.keys(after) as (keyof PartialItem)[]) {
    if (!EDITABLE_FIELDS.has(key)) continue;
    const value = after[key];
    if (value === undefined) continue;
    (before as Record<string, unknown>)[key] = item[key];
    (clean as Record<string, unknown>)[key] = value;
  }
  if (!Object.keys(clean).length) return null;
  return commitOperation(state, {
    kind,
    label: label ?? '修改字块属性',
    patches: [{ t: 'update', boardId, itemId, before, after: clean }],
  });
}

export type AlignMode = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom';

export function alignSelection(
  state: EngineState,
  boardId: BoardId,
  ids: string[],
  mode: AlignMode,
): Operation | null {
  const board = findBoard(state.boards, boardId);
  if (!board) return null;
  const selected = board.items.filter((i) => ids.includes(i.id));
  if (!selected.length) return null;

  // Align units, not raw items: an selected group moves as one body so its
  // internal relative layout is preserved. Ungrouped items are one unit each.
  const units = new Map<string, Item[]>();
  for (const item of selected) {
    const key = item.groupId ? `g:${item.groupId}` : `i:${item.id}`;
    const list = units.get(key) ?? [];
    list.push(item);
    units.set(key, list);
  }
  const unitBounds = [...units.values()]
    .map((list) => unionBounds(list.map(itemBounds)))
    .filter((b): b is Rect => !!b);
  if (!unitBounds.length) return null;
  const unitUnion = unionBounds(unitBounds)!;

  // One unit (single item or one whole group) aligns to the board edges; several
  // units align to the shared selection box.
  const toBoard = units.size === 1;
  let targetX = unitUnion.x;
  let targetY = unitUnion.y;
  let targetW = unitUnion.w;
  let targetH = unitUnion.h;
  if (toBoard) {
    targetX = 0;
    targetY = 0;
    targetW = board.width;
    targetH = board.height;
  }

  let dx = 0;
  let dy = 0;
  if (mode === 'left') dx = targetX;
  else if (mode === 'hcenter') dx = targetX + targetW / 2;
  else if (mode === 'right') dx = targetX + targetW;
  else if (mode === 'top') dy = targetY;
  else if (mode === 'vcenter') dy = targetY + targetH / 2;
  else dy = targetY + targetH;

  const patches: ItemPatch[] = [];
  for (const list of units.values()) {
    const b = unionBounds(list.map(itemBounds));
    if (!b) continue;
    let mx = 0;
    let my = 0;
    if (mode === 'left') mx = dx - b.x;
    else if (mode === 'hcenter') mx = dx - (b.x + b.w / 2);
    else if (mode === 'right') mx = dx - (b.x + b.w);
    else if (mode === 'top') my = dy - b.y;
    else if (mode === 'vcenter') my = dy - (b.y + b.h / 2);
    else my = dy - (b.y + b.h);
    const roundedX = Math.round(mx);
    const roundedY = Math.round(my);
    if (!roundedX && !roundedY) continue;
    for (const item of list) {
      patches.push({
        t: 'update',
        boardId,
        itemId: item.id,
        before: { x: item.x, y: item.y },
        after: { x: item.x + roundedX, y: item.y + roundedY },
      });
    }
  }
  if (!patches.length) return null;
  const labels: Record<AlignMode, string> = {
    left: '左对齐',
    hcenter: '水平居中对齐',
    right: '右对齐',
    top: '顶对齐',
    vcenter: '垂直居中对齐',
    bottom: '底对齐',
  };
  const groupCount = [...units.entries()].filter(([k]) => k.startsWith('g:')).length;
  const scope = toBoard ? '板面' : '选区';
  return commitOperation(state, {
    kind: 'align',
    label: `${labels[mode]}${scope}${groupCount ? `（${groupCount} 个组整体）` : ''}`,
    patches,
  });
}

export type OrderMode = 'front' | 'back' | 'forward' | 'backward';

export function reorderSelection(
  state: EngineState,
  boardId: BoardId,
  ids: string[],
  mode: OrderMode,
): Operation | null {
  const board = findBoard(state.boards, boardId);
  if (!board) return null;
  const selected = board.items.filter((i) => ids.includes(i.id));
  if (!selected.length) return null;
  const before = board.items.map((i) => i.id);
  const rest = board.items.filter((i) => !ids.includes(i.id));
  let after: string[];
  const selIds = selected.map((i) => i.id);
  if (mode === 'front') after = [...rest.map((i) => i.id), ...selIds];
  else if (mode === 'back') after = [...selIds, ...rest.map((i) => i.id)];
  else {
    // Shift the whole selection one layer, leaving unselected neighbours alone.
    after = [...before];
    const sel = new Set(selIds);
    if (mode === 'forward') {
      for (let i = after.length - 1; i >= 0; i -= 1) {
        if (sel.has(after[i]) && i < after.length - 1 && !sel.has(after[i + 1])) {
          [after[i], after[i + 1]] = [after[i + 1], after[i]];
        }
      }
    } else {
      for (let i = 0; i < after.length; i += 1) {
        if (sel.has(after[i]) && i > 0 && !sel.has(after[i - 1])) {
          [after[i], after[i - 1]] = [after[i - 1], after[i]];
        }
      }
    }
  }
  const labels: Record<OrderMode, string> = {
    front: '置于最上层',
    back: '置于最下层',
    forward: '上移一层',
    backward: '下移一层',
  };
  if (after.join('|') === before.join('|')) return null;
  return commitOperation(state, {
    kind: 'reorder',
    label: labels[mode],
    patches: [{ t: 'reorder-all', boardId, before, after }],
  });
}

export function addItem(
  state: EngineState,
  boardId: BoardId,
  kind: Item['kind'],
  center: { x: number; y: number },
  extra?: Partial<Item>,
): Operation {
  const board = findBoard(state.boards, boardId);
  if (!board) throw new Error('board not found');
  const id = newItemId(state, kind === 'text' ? 't' : 'a');
  const item: Item = {
    id,
    kind,
    groupId: null,
    x: Math.round(center.x),
    y: Math.round(center.y),
    w: kind === 'text' ? 260 : 220,
    h: kind === 'text' ? 260 : 160,
    rotation: 0,
    text: kind === 'text' ? '新' : '',
    fontSize: 220,
    direction: 'right',
    color: kind === 'text' ? '#1f3b57' : '#c47a2c',
    ...extra,
  };
  return commitOperation(state, {
    kind: 'create',
    label: kind === 'text' ? `放置文字块「${item.text}」` : '放置方向箭头',
    patches: [{ t: 'add', boardId, item, index: board.items.length }],
  });
}

export function deleteSelection(
  state: EngineState,
  boardId: BoardId,
  ids: string[],
): Operation | null {
  const board = findBoard(state.boards, boardId);
  if (!board) return null;
  const selectedIds = expandSelection(state, boardId, ids);
  const patches: ItemPatch[] = [];
  const groupPatches: GroupPatch[] = [];
  const removedGroups = new Set<string>();
  // Remove from topmost to bottom so stored indexes stay meaningful when re-adding.
  const ordered = [...board.items].reverse().filter((i) => selectedIds.includes(i.id));
  for (const item of ordered) {
    const index = board.items.findIndex((i) => i.id === item.id);
    patches.push({ t: 'remove', boardId, item: clone(item), index });
    if (item.groupId) removedGroups.add(item.groupId);
  }
  const remainingGrouped = new Set(
    board.items.filter((i) => i.groupId && !selectedIds.includes(i.id)).map((i) => i.groupId),
  );
  for (const gid of removedGroups) {
    if (remainingGrouped.has(gid)) continue;
    const group = state.groups.find((g) => g.id === gid);
    if (group) groupPatches.push({ t: 'removeGroup', group: clone(group) });
  }
  if (!patches.length) return null;
  const beforeOrder = board.items.map((i) => i.id);
  patches.push({
    t: 'reorder-all',
    boardId,
    before: beforeOrder,
    after: beforeOrder.filter((id) => !selectedIds.includes(id)),
  });
  return commitOperation(state, {
    kind: 'delete',
    label: `删除 ${ordered.length} 件${groupPatches.length ? '（整组）' : ''}`,
    patches,
    groupPatches,
  });
}

export function createGroupFromSelection(
  state: EngineState,
  boardId: BoardId,
  ids: string[],
): Operation | null {
  const board = findBoard(state.boards, boardId);
  if (!board) return null;
  const items = board.items.filter((i) => ids.includes(i.id));
  if (items.length < 2) return null;
  const id = newGroupId(state);
  const group: Group = {
    id,
    name: `字组 ${state.groups.length + 1}`,
    color: '#8a6a2f',
    boardId,
  };
  const patches: ItemPatch[] = items.map((i) => ({
    t: 'update',
    boardId,
    itemId: i.id,
    before: { groupId: i.groupId },
    after: { groupId: id },
  }));
  // Any source group that loses all its members is dissolved in the same step.
  const sourceGroups = new Set(items.map((i) => i.groupId).filter((g): g is string => !!g));
  const emptied: GroupPatch[] = [];
  for (const gid of sourceGroups) {
    const remaining = board.items.filter((i) => i.groupId === gid && !items.includes(i)).length;
    if (remaining) continue;
    const source = state.groups.find((g) => g.id === gid);
    if (source) emptied.push({ t: 'removeGroup', group: clone(source) });
  }
  return commitOperation(state, {
    kind: 'style',
    label: `编组 ${items.length} 件`,
    patches,
    groupPatches: [{ t: 'addGroup', group }, ...emptied],
  });
}

export function ungroupSelection(
  state: EngineState,
  boardId: BoardId,
  ids: string[],
): Operation | null {
  const board = findBoard(state.boards, boardId);
  if (!board) return null;
  const gids = new Set(
    board.items.filter((i) => ids.includes(i.id) && i.groupId).map((i) => i.groupId!),
  );
  if (!gids.size) return null;
  const patches: ItemPatch[] = [];
  const groupPatches: GroupPatch[] = [];
  for (const item of board.items) {
    if (!item.groupId || !gids.has(item.groupId)) continue;
    patches.push({ t: 'update', boardId, itemId: item.id, before: { groupId: item.groupId }, after: { groupId: null } });
  }
  for (const gid of gids) {
    const group = state.groups.find((g) => g.id === gid);
    if (group) groupPatches.push({ t: 'removeGroup', group: clone(group) });
  }
  return commitOperation(state, {
    kind: 'style',
    label: '解散字组',
    patches,
    groupPatches,
  });
}

export interface TransferOptions {
  /** Board centre by default; a custom target point in destination mm. */
  target?: { x: number; y: number };
}

function selectionOnBoard(state: EngineState, boardId: BoardId, ids: string[]): Item[] {
  const board = findBoard(state.boards, boardId);
  if (!board) return [];
  return board.items.filter((i) => ids.includes(i.id));
}

function fitTranslation(
  sourceBounds: Rect,
  targetBoard: Board,
  targetCenter: { x: number; y: number },
  margin: number,
): { dx: number; dy: number } {
  let dx = targetCenter.x - (sourceBounds.x + sourceBounds.w / 2);
  let dy = targetCenter.y - (sourceBounds.y + sourceBounds.h / 2);
  const minX = margin - sourceBounds.x;
  const maxX = targetBoard.width - margin - (sourceBounds.x + sourceBounds.w);
  const minY = margin - sourceBounds.y;
  const maxY = targetBoard.height - margin - (sourceBounds.y + sourceBounds.h);
  dx = Math.max(minX, Math.min(maxX, dx));
  dy = Math.max(minY, Math.min(maxY, dy));
  return { dx: Math.round(dx), dy: Math.round(dy) };
}

/** Copy the selected blocks/groups to another board; the copies are independent. */
export function copySelectionToBoard(
  state: EngineState,
  sourceBoardId: BoardId,
  targetBoardId: BoardId,
  ids: string[],
  options: TransferOptions = {},
): Operation | null {
  const source = findBoard(state.boards, sourceBoardId);
  const target = findBoard(state.boards, targetBoardId);
  if (!source || !target || source.id === target.id) return null;
  const fullIds = expandSelection(state, sourceBoardId, ids);
  const items = selectionOnBoard(state, sourceBoardId, fullIds);
  if (!items.length) return null;

  const bounds = unionBounds(items.map(itemBounds));
  if (!bounds) return null;
  const center = options.target ?? { x: target.width / 2, y: target.height / 2 };
  const { dx, dy } = fitTranslation(bounds, target, center, 80);

  const sourceGroups = new Set(items.map((i) => i.groupId).filter((g): g is string => !!g));
  const groupIdMap = new Map<string, string>();
  const groupPatches: GroupPatch[] = [];
  for (const gid of sourceGroups) {
    const original = state.groups.find((g) => g.id === gid);
    const newId = newGroupId(state);
    groupIdMap.set(gid, newId);
    groupPatches.push({
      t: 'addGroup',
      group: {
        id: newId,
        name: original ? `${original.name} · 副本` : '字组副本',
        color: original?.color ?? '#8a6a2f',
        boardId: targetBoardId,
        origin: `${source.name} · 复制自「${original?.name ?? gid}」`,
      },
    });
  }

  const patches: ItemPatch[] = [];
  let index = target.items.length;
  const copied: Item[] = [];
  for (const item of items) {
    const copy: Item = {
      ...clone(item),
      id: newItemId(state, item.kind === 'text' ? 't' : 'a'),
      x: item.x + dx,
      y: item.y + dy,
      groupId: item.groupId ? groupIdMap.get(item.groupId)! : null,
    };
    copied.push(copy);
    patches.push({ t: 'add', boardId: targetBoardId, item: copy, index: index++ });
  }
  // Copies are intentionally independent: lineage only contains the new ids so
  // editing one copy never drags the other into an undo.
  return commitOperation(state, {
    kind: 'copy-group',
    label: `${sourceGroups.size ? '复制整组' : '复制字块'} ${items.length} 件：${source.name} → ${target.name}`,
    patches,
    groupPatches,
    crossNote: `来自 ${source.name}${sourceGroups.size ? ` 的 ${sourceGroups.size} 个组` : ''}；只在${target.name}新增，源字组不受影响，副本可各自修改`,
  });
}

/** Move the selected blocks/groups to another board, preserving internal offsets. */
export function moveSelectionToBoard(
  state: EngineState,
  sourceBoardId: BoardId,
  targetBoardId: BoardId,
  ids: string[],
  options: TransferOptions = {},
): Operation | null {
  const source = findBoard(state.boards, sourceBoardId);
  const target = findBoard(state.boards, targetBoardId);
  if (!source || !target || source.id === target.id) return null;
  const fullIds = expandSelection(state, sourceBoardId, ids);
  const items = selectionOnBoard(state, sourceBoardId, fullIds);
  if (!items.length) return null;

  const bounds = unionBounds(items.map(itemBounds));
  if (!bounds) return null;
  const center = options.target ?? { x: target.width / 2, y: target.height / 2 };
  const { dx, dy } = fitTranslation(bounds, target, center, 80);

  const patches: ItemPatch[] = [];
  const groupPatches: GroupPatch[] = [];
  const sourceBeforeOrder = source.items.map((i) => i.id);
  const targetBeforeOrder = target.items.map((i) => i.id);
  const addedIds: string[] = [];
  let index = target.items.length;
  for (const item of items) {
    const srcIndex = source.items.findIndex((i) => i.id === item.id);
    patches.push({
      t: 'remove',
      boardId: sourceBoardId,
      item: clone(item),
      index: srcIndex,
    });
    const moved: Item = { ...clone(item), x: item.x + dx, y: item.y + dy };
    patches.push({ t: 'add', boardId: targetBoardId, item: moved, index: index++ });
    addedIds.push(moved.id);
  }
  // Explicit orders keep stacking order stable both when moving and on undo.
  patches.push({
    t: 'reorder-all',
    boardId: sourceBoardId,
    before: sourceBeforeOrder,
    after: sourceBeforeOrder.filter((id) => !items.some((i) => i.id === id)),
  });
  patches.push({
    t: 'reorder-all',
    boardId: targetBoardId,
    before: targetBeforeOrder,
    after: [...targetBeforeOrder, ...addedIds],
  });
  const groupIds = new Set(items.map((i) => i.groupId).filter((g): g is string => !!g));
  for (const gid of groupIds) {
    const group = state.groups.find((g) => g.id === gid);
    if (!group) continue;
    groupPatches.push({
      t: 'updateGroup',
      groupId: gid,
      before: { boardId: group.boardId },
      after: { boardId: targetBoardId },
    });
  }
  return commitOperation(state, {
    kind: 'move-group',
    label: `${groupIds.size ? '整组搬移' : '搬移字块'} ${items.length} 件：${source.name} → ${target.name}`,
    patches,
    groupPatches,
    crossNote: '跨板操作：两块板的改动作为一次整体撤销',
  });
}

/** Group selection bounds for a board, in mm. */
export function selectionBounds(board: Board, ids: string[]): Rect | null {
  return unionBounds(board.items.filter((i) => ids.includes(i.id)).map(itemBounds));
}
