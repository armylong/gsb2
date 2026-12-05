export type BoardId = string;

export type ItemKind = 'text' | 'arrow';
export type Direction = 'left' | 'right' | 'up' | 'down';

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface BoardView {
  /** CSS px per board millimetre. */
  scale: number;
  /** Pan offset in viewport CSS px. */
  panX: number;
  panY: number;
  /** Measured viewport size in CSS px, kept so locate/restore works across reloads. */
  viewportW: number;
  viewportH: number;
}

export interface GuideLine {
  id: string;
  /** Board millimetres. Vertical guides use this as x, horizontal as y. */
  position: number;
  label: string;
}

export interface Board {
  id: BoardId;
  name: string;
  subtitle: string;
  /** Board millimetres. */
  width: number;
  height: number;
  verticalGuides: GuideLine[];
  horizontalGuides: GuideLine[];
  items: Item[];
  view: BoardView;
  accent: string;
  /** Human note printed under the board title. */
  note: string;
}

export interface Item {
  id: string;
  kind: ItemKind;
  groupId: string | null;
  /** Centre point, board millimetres. */
  x: number;
  y: number;
  /** Unrotated size, board millimetres. */
  w: number;
  h: number;
  /** Degrees, clockwise. */
  rotation: number;
  /** Text block content. One character looks like an individual foam letter. */
  text: string;
  /** Font / letter height in board millimetres. */
  fontSize: number;
  /** Arrow pointing direction before rotation. */
  direction: Direction;
  color: string;
  /** Planning note shown under the selection inspector, not on the board. */
  note?: string;
}

export interface Group {
  id: string;
  name: string;
  color: string;
  /** Board where the group's members currently live. */
  boardId: BoardId;
  /** Optional provenance, e.g. copied from the east wall. */
  origin?: string;
}

export type PartialItem = Partial<Omit<Item, 'id' | 'kind'>>;

export type ItemPatch =
  | { t: 'add'; boardId: BoardId; item: Item; index: number }
  | { t: 'remove'; boardId: BoardId; item: Item; index: number }
  | { t: 'update'; boardId: BoardId; itemId: string; before: PartialItem; after: PartialItem }
  | { t: 'reorder'; boardId: BoardId; itemId: string; before: number; after: number }
  | { t: 'reorder-all'; boardId: BoardId; before: string[]; after: string[] };

export type GroupPatch =
  | { t: 'addGroup'; group: Group }
  | { t: 'removeGroup'; group: Group }
  | { t: 'updateGroup'; groupId: string; before: Partial<Group>; after: Partial<Group> };

export type OpKind =
  | 'create'
  | 'move'
  | 'rotate'
  | 'resize'
  | 'align'
  | 'reorder'
  | 'delete'
  | 'copy-group'
  | 'move-group'
  | 'edit-text'
  | 'style'
  | 'seed';

export interface Operation {
  id: string;
  /** Monotonic global order. */
  seq: number;
  /** Edit route this operation was accepted on. */
  routeId: number;
  /** True on the first operation accepted after one or more undo steps. */
  branchStart: boolean;
  kind: OpKind;
  label: string;
  /** Boards whose content changes. */
  boardIds: BoardId[];
  /** Whether the operation spans two boards (copy / move a group). */
  spansBoards: boolean;
  /** Optional human note, e.g. where a group came from. */
  crossNote?: string;
  patches: ItemPatch[];
  groupPatches: GroupPatch[];
  /** Item/group ids this operation derives from, used to compute undo dependencies. */
  lineage: string[];
  applied: boolean;
  ts: number;
}

export interface BoardChangeRef {
  boardId: BoardId;
  itemIds: string[];
  /** Snapshots used to locate items even if an undo removed them. */
  snapshots: Item[];
}

export interface UndoBatch {
  id: string;
  /** Forward order (ascending seq), used by redo. */
  opIds: string[];
  label: string;
  changes: BoardChangeRef[];
  /** Boards affected by this batch. */
  boardIds: BoardId[];
  ts: number;
}

export interface HistoryPlan {
  /** Op being targeted, null when nothing can be undone. */
  target: Operation | null;
  /** Board whose timeline is being rewound. */
  scopeBoardId: BoardId;
  /** Ops reverted, newest first (the actual undo order). */
  ops: Operation[];
  /** Ops reverted because they share items/groups with the rewound ops. */
  dependentOps: Operation[];
  /** Later ops on the scope board (chronological rewind). */
  timelineOps: Operation[];
  /** Reverted ops that also change the other board. */
  crossBoardOps: Operation[];
  otherBoardIds: BoardId[];
  changes: BoardChangeRef[];
}

export interface RouteSummary {
  routeId: number;
  current: boolean;
  branchStart: boolean;
  appliedCount: number;
  archivedCount: number;
}

export interface Selection {
  boardId: BoardId | null;
  ids: string[];
  /** True when the user drilled into one group member (Alt-click). */
  drill: boolean;
}

export interface BoardFlash {
  ids: string[];
  nonce: number;
}

/** Highlight markers keyed by board, so an undo touching both walls flashes both. */
export type FlashState = Record<BoardId, BoardFlash>;

export interface EngineState {
  boards: Board[];
  groups: Group[];
  /** Applied operations, ascending seq. */
  ops: Operation[];
  /** Operations that were applied and then undone, kept for route display. */
  archive: Operation[];
  redoStack: UndoBatch[];
  nextSeq: number;
  nextRouteId: number;
  currentRouteId: number;
  nextItemId: number;
  nextGroupId: number;
  /** Set after an undo; the next new edit opens a fresh route. */
  branchPending: boolean;
  activeBoardId: BoardId;
  lastUndo: UndoBatch | null;
}
