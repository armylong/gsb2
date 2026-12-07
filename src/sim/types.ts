export type Lane = 'A' | 'B';
export type ExitId = 'E0' | 'E1';
export type MergeMode = 'fixed' | 'alternate';

export const LANE_CELLS: Record<Lane, readonly CellId[]> = {
  A: ['A0', 'A1', 'A2', 'A3'],
  B: ['B0', 'B1', 'B2', 'B3'],
};

export const TRUNK_CELLS = ['M0', 'M1', 'M2'] as const;
export const EXIT_CELLS: readonly ExitId[] = ['E0', 'E1'];

export type CellId =
  | 'A0' | 'A1' | 'A2' | 'A3'
  | 'B0' | 'B1' | 'B2' | 'B3'
  | 'M0' | 'M1' | 'M2'
  | 'S'
  | ExitId;

export const ALL_CELLS: CellId[] = [
  'A0', 'A1', 'A2', 'A3',
  'B0', 'B1', 'B2', 'B3',
  'M0', 'M1', 'M2',
  'S', 'E0', 'E1',
];

export interface Delivery {
  id: string;
  /** 行李牌号：偶数走 E0，奇数走 E1。 */
  tag: number;
  lane: Lane;
  /** 投放到该步结束时出现在入口格（若入口被占则排队）。 */
  step: number;
}

export interface ExitClosure {
  id: string;
  exit: ExitId;
  /** 封闭区间，含首尾。 */
  fromStep: number;
  toStep: number;
}

export interface Spec {
  mode: MergeMode;
  horizon: number;
  deliveries: Delivery[];
  closures: ExitClosure[];
  initialNextSide?: Lane;
}

export type ReasonCode =
  | 'exit-closed'
  | 'exit-occupied'
  | 'sort-occupied'
  | 'merge-occupied'
  | 'merge-turn'
  | 'cell-occupied'
  | 'entry-queue'
  | 'not-moved';

export type EventAction =
  | 'moved'
  | 'stopped'
  | 'waiting'
  | 'inserted'
  | 'queued'
  | 'departed';

export interface StepEvent {
  bagId: string;
  tag: number;
  lane: Lane;
  route: ExitId;
  action: EventAction;
  from: CellId | null;
  to: CellId | null;
  /** 停在原地时的格位；排队时为空。 */
  cell: CellId | null;
  reason?: string;
  reasonCode?: ReasonCode;
  blockedBy?: string;
}

export interface JamLink {
  bagId: string;
  cell: CellId;
}

export interface JamChain {
  lane: Lane;
  path: JamLink[];
  rootBagId: string;
  rootExit: ExitId;
  rootText: string;
  reachA: CellId | null;
  reachB: CellId | null;
}

export interface MergeState {
  mode: MergeMode;
  nextSide: Lane;
  lastSide: Lane | null;
  mergesThisStep: string | null;
}

export interface DoorState {
  open: boolean;
  closureIds: string[];
  text: string;
  /** 临时封闭预计恢复的步；畅通时为 null。 */
  openStepHint: number | null;
}

export interface Frame {
  step: number;
  cells: Record<CellId, string | null>;
  queues: Record<Lane, string[]>;
  merge: MergeState;
  doors: Record<ExitId, DoorState>;
  events: StepEvent[];
  jams: JamChain[];
  departedThisStep: string[];
}

export interface BagRecord {
  id: string;
  tag: number;
  lane: Lane;
  route: ExitId;
  scheduledStep: number;
  insertedStep: number | null;
  exitArrivalStep: number | null;
  departedStep: number | null;
  entryQueueSteps: number;
  beltStopSteps: number;
  exitWaitSteps: number;
  beltMoveSteps: number;
  totalSteps: number;
  finished: boolean;
}

export interface RunResult {
  spec: Spec;
  frames: Frame[];
  bags: BagRecord[];
  signature: string;
}

export function routeOfTag(tag: number): ExitId {
  return tag % 2 === 0 ? 'E0' : 'E1';
}

export function isBeltCell(cell: CellId): boolean {
  return /^[AB][0-3]$/.test(cell) || /^M[0-2]$/.test(cell) || cell === 'S';
}

export function laneOfCell(cell: CellId): Lane | null {
  if (/^A[0-3]$/.test(cell)) return 'A';
  if (/^B[0-3]$/.test(cell)) return 'B';
  return null;
}
