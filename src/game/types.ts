export type ColorId =
  | 'red'
  | 'blue'
  | 'yellow'
  | 'purple'
  | 'orange'
  | 'green'
  | 'brown'
  | 'black';

/** `null` means untouched paper. */
export type CellColor = ColorId | null;

export type Rotation = 0 | 1 | 2 | 3;

export interface Orientation {
  rotation: Rotation;
  flipped: boolean;
}

export interface ColorDef {
  id: ColorId;
  name: string;
  hex: string;
}

export interface PlateDef {
  id: string;
  name: string;
  /** Square footprint. Holes use local `[row, col]` inside `size × size`. */
  size: number;
  holes: ReadonlyArray<readonly [number, number]>;
  /** Top-left of the footprint on the board. */
  anchor: { row: number; col: number };
  hint?: string;
}

export interface TargetDef {
  /** Cells with a required final colour. Keys are `"row,col"`. */
  goal: Readonly<Record<string, ColorId>>;
  /** Cells that must remain untouched paper. Keys are `"row,col"`. */
  keepClean: ReadonlyArray<string>;
  note?: string;
}

export interface LevelDef {
  id: string;
  name: string;
  subtitle: string;
  width: number;
  height: number;
  inkStart: number;
  /** Maximum number of cells that can carry temporary blocking paper at once. */
  maskQuota: number;
  /** Optional brief shown in the header. */
  brief: string;
  colors: ReadonlyArray<ColorDef>;
  /** Selectable ink colours, in palette order. */
  inks: ReadonlyArray<ColorId>;
  /**
   * `overprint[existing][ink] -> resulting colour`.
   * A blank cell always becomes the ink colour, handled by the engine.
   */
  overprint: Readonly<Record<ColorId, Readonly<Partial<Record<ColorId, ColorId>>>>>;
  plates: ReadonlyArray<PlateDef>;
  target: TargetDef;
}

export interface InkLayer {
  stamp: number;
  plateId: string;
  plateName: string;
  ink: ColorId;
  from: CellColor;
  to: ColorId;
}

export interface StampRecord {
  id: number;
  plateId: string;
  plateName: string;
  ink: ColorId;
  orientation: Orientation;
  cost: number;
  printedCells: string[];
  reservedHits: string[];
}

export type ViolationType = 'extra-ink' | 'missing' | 'wrong';

export interface CellIssue {
  key: string;
  row: number;
  col: number;
  type: ViolationType;
  expected: CellColor;
  actual: CellColor;
}

export interface CheckResult {
  solved: boolean;
  issues: ReadonlyArray<CellIssue>;
  extraInk: ReadonlyArray<CellIssue>;
}

export interface PlannedHole {
  local: readonly [number, number];
  row: number;
  col: number;
  inBounds: boolean;
  masked: boolean;
  reserved: boolean;
}

export interface PlannedPrint {
  key: string;
  row: number;
  col: number;
  from: CellColor;
  to: ColorId;
  reserved: boolean;
}

export interface StampPlan {
  levelId: string;
  plateId: string;
  plateName: string;
  ink: ColorId;
  orientation: Orientation;
  holes: ReadonlyArray<PlannedHole>;
  prints: ReadonlyArray<PlannedPrint>;
  outOfBounds: ReadonlyArray<PlannedHole>;
  blocked: ReadonlyArray<PlannedHole>;
  inkCost: number;
  affordable: boolean;
  reservedHits: ReadonlyArray<string>;
}

export interface StampRejection {
  ok: false;
  reason: 'insufficient-ink';
  plan: StampPlan;
  message: string;
}

export interface StampSuccess {
  ok: true;
  plan: StampPlan;
  record: StampRecord;
  inkBefore: number;
  inkAfter: number;
}

export type StampOutcome = StampSuccess | StampRejection;
