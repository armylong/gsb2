import type {
  CellColor,
  CellIssue,
  CheckResult,
  ColorId,
  InkLayer,
  LevelDef,
  Orientation,
  PlannedHole,
  PlannedPrint,
  PlateDef,
  StampOutcome,
  StampPlan,
  StampRecord,
} from './types';
import {
  cloneBoard,
  createBoard,
  inBounds,
  keyOf,
  orientLocal,
  parseKey,
} from './board';

export interface GameSnapshot {
  board: CellColor[][];
  layers: Record<string, InkLayer[]>;
  ink: number;
  stamps: StampRecord[];
  stampSeq: number;
}

export interface GameState extends GameSnapshot {
  level: LevelDef;
  masks: string[];
  orientations: Record<string, Orientation>;
  selectedPlateId: string;
  selectedInk: ColorId;
  undoStack: GameSnapshot[];
  stampSeq: number;
  rejection: { plan: StampPlan; message: string } | null;
}

const initialOrientations = (level: LevelDef): Record<string, Orientation> =>
  Object.fromEntries(
    level.plates.map((plate) => [plate.id, { rotation: 0 as const, flipped: false }]),
  );

export const snapshot = (state: GameState): GameSnapshot => ({
  board: cloneBoard(state.board),
  layers: structuredClone(state.layers),
  ink: state.ink,
  stamps: state.stamps.map((stamp) => ({
    ...stamp,
    printedCells: stamp.printedCells.slice(),
    reservedHits: stamp.reservedHits.slice(),
  })),
  stampSeq: state.stampSeq,
});

const restore = (state: GameState, snap: GameSnapshot): void => {
  state.board = cloneBoard(snap.board);
  state.layers = structuredClone(snap.layers);
  state.ink = snap.ink;
  state.stamps = snap.stamps.map((stamp) => ({
    ...stamp,
    printedCells: stamp.printedCells.slice(),
    reservedHits: stamp.reservedHits.slice(),
  }));
  state.stampSeq = snap.stampSeq;
};

export const newGameState = (level: LevelDef): GameState => ({
  level,
  board: createBoard(level),
  layers: {},
  ink: level.inkStart,
  masks: [],
  orientations: initialOrientations(level),
  selectedPlateId: level.plates[0]?.id ?? '',
  selectedInk: level.inks[0],
  undoStack: [],
  stampSeq: 1,
  stamps: [],
  rejection: null,
});

const maskSet = (state: GameState): Set<string> => new Set(state.masks);

export const resolveColor = (
  level: LevelDef,
  existing: CellColor,
  ink: ColorId,
): ColorId => {
  if (existing === null) return ink;
  return level.overprint[existing]?.[ink] ?? ink;
};

export const findPlate = (level: LevelDef, plateId: string): PlateDef => {
  const plate = level.plates.find((item) => item.id === plateId);
  if (!plate) throw new Error(`Unknown plate: ${plateId}`);
  return plate;
};

export const buildPlan = (
  state: GameState,
  plateId: string,
  ink: ColorId,
  orientation: Orientation,
): StampPlan => {
  const { level } = state;
  const plate = findPlate(level, plateId);
  const masks = maskSet(state);
  const clean = new Set(level.target.keepClean);

  const holes: PlannedHole[] = plate.holes.map((local) => {
    const [orientedRow, orientedCol] = orientLocal(plate.size, local, orientation);
    const row = plate.anchor.row + orientedRow;
    const col = plate.anchor.col + orientedCol;
    const key = keyOf(row, col);
    const inside = inBounds(level, row, col);
    return {
      local,
      row,
      col,
      inBounds: inside,
      masked: inside && masks.has(key),
      reserved: inside && clean.has(key),
    };
  });

  const prints: PlannedPrint[] = holes
    .filter((hole) => hole.inBounds && !hole.masked)
    .map((hole) => {
      const key = keyOf(hole.row, hole.col);
      const from = state.board[hole.row]?.[hole.col] ?? null;
      return {
        key,
        row: hole.row,
        col: hole.col,
        from,
        to: resolveColor(level, from, ink),
        reserved: hole.reserved,
      };
    });

  return {
    levelId: level.id,
    plateId,
    plateName: plate.name,
    ink,
    orientation,
    holes,
    prints,
    outOfBounds: holes.filter((hole) => !hole.inBounds),
    blocked: holes.filter((hole) => hole.inBounds && hole.masked),
    inkCost: prints.length,
    affordable: prints.length <= state.ink,
    reservedHits: prints.filter((print) => print.reserved).map((print) => print.key),
  };
};

export const previewPlan = (
  state: GameState,
  plateId = state.selectedPlateId,
  ink = state.selectedInk,
  orientation = state.orientations[plateId],
): StampPlan => buildPlan(state, plateId, ink, orientation);

/** Explicit plate/ink preview used by scripts; never changes state. */
export const compilePlan = (
  state: GameState,
  plateId: string,
  ink: ColorId,
): StampPlan => buildPlan(state, plateId, ink, state.orientations[plateId]);

/** Atomically stamps the plate. A failed ink check changes nothing. */
export const applyStamp = (state: GameState, plateId: string, ink: ColorId): StampOutcome => {
  const orientation = state.orientations[plateId];
  if (!orientation) throw new Error(`No orientation for plate ${plateId}`);
  const plan = buildPlan(state, plateId, ink, orientation);

  if (!plan.affordable) {
    const message = `墨量不足：本次需 ${plan.inkCost} 格墨，只有 ${state.ink} 格。整次未盖印。`;
    state.rejection = { plan, message };
    return { ok: false, reason: 'insufficient-ink', plan, message };
  }

  const before = snapshot(state);
  state.undoStack.push(before);

  for (const print of plan.prints) {
    state.board[print.row][print.col] = print.to;
    const list = state.layers[print.key] ?? (state.layers[print.key] = []);
    list.push({
      stamp: state.stampSeq,
      plateId: plan.plateId,
      plateName: plan.plateName,
      ink,
      from: print.from,
      to: print.to,
    });
  }

  const record: StampRecord = {
    id: state.stampSeq,
    plateId: plan.plateId,
    plateName: plan.plateName,
    ink,
    orientation,
    cost: plan.inkCost,
    printedCells: plan.prints.map((print) => print.key),
    reservedHits: plan.reservedHits.slice(),
  };
  state.ink -= plan.inkCost;
  state.stamps.push(record);
  state.stampSeq += 1;
  state.rejection = null;

  return {
    ok: true,
    plan,
    record,
    inkBefore: before.ink,
    inkAfter: state.ink,
  };
};

export const canUndo = (state: GameState): boolean => state.undoStack.length > 0;

/** Undoes the most recent complete stamp and refunds its full ink cost. */
export const undoLastStamp = (state: GameState): StampRecord | null => {
  const snap = state.undoStack.pop();
  if (!snap) return null;
  const undone = state.stamps[state.stamps.length - 1] ?? null;
  restore(state, snap);
  state.rejection = null;
  return undone;
};

export const toggleMask = (state: GameState, row: number, col: number): boolean => {
  if (!inBounds(state.level, row, col)) return false;
  const key = keyOf(row, col);
  const present = state.masks.indexOf(key);
  if (present >= 0) {
    state.masks.splice(present, 1);
    return true;
  }
  if (state.masks.length >= state.level.maskQuota) return false;
  state.masks.push(key);
  return true;
};

export const clearMasks = (state: GameState): void => {
  state.masks = [];
};

export const selectInk = (state: GameState, ink: ColorId): void => {
  if (state.level.inks.includes(ink)) state.selectedInk = ink;
};

export const selectPlate = (state: GameState, plateId: string): void => {
  if (state.orientations[plateId]) state.selectedPlateId = plateId;
};

export const rotatePlate = (state: GameState, plateId = state.selectedPlateId): void => {
  const orientation = state.orientations[plateId];
  if (!orientation) return;
  state.orientations[plateId] = {
    ...orientation,
    rotation: (((orientation.rotation + 1) % 4) as Orientation['rotation']),
  };
};

export const flipPlate = (state: GameState, plateId = state.selectedPlateId): void => {
  const orientation = state.orientations[plateId];
  if (!orientation) return;
  state.orientations[plateId] = { ...orientation, flipped: !orientation.flipped };
};

export const layersAt = (state: GameState, row: number, col: number): InkLayer[] =>
  state.layers[keyOf(row, col)] ?? [];

export const validateBoard = (level: LevelDef, board: CellColor[][]): CheckResult => {
  const goal = level.target.goal;
  const clean = new Set(level.target.keepClean);
  const issues: CellIssue[] = [];

  for (let row = 0; row < level.height; row += 1) {
    for (let col = 0; col < level.width; col += 1) {
      const key = keyOf(row, col);
      const actual = board[row]?.[col] ?? null;
      const expected = goal[key] ?? null;

      if (clean.has(key)) {
        if (actual !== null) {
          issues.push({ key, row, col, type: 'extra-ink', expected: null, actual });
        }
        continue;
      }

      if (expected === null) continue;
      if (actual !== expected) {
        issues.push({
          key,
          row,
          col,
          type: actual === null ? 'missing' : 'wrong',
          expected,
          actual,
        });
      }
    }
  }

  const extraInk = issues.filter((issue) => issue.type === 'extra-ink');
  return {
    solved: issues.length === 0,
    issues,
    extraInk,
  };
};

export const validate = (state: GameState): CheckResult =>
  validateBoard(state.level, state.board);

export const goalAt = (level: LevelDef, row: number, col: number): CellColor =>
  level.target.goal[keyOf(row, col)] ?? null;

export const isKeepClean = (level: LevelDef, row: number, col: number): boolean =>
  level.target.keepClean.includes(keyOf(row, col));

export const countColored = (board: CellColor[][]): number =>
  board.reduce(
    (sum, row) => sum + row.reduce((inner, cell) => inner + (cell ? 1 : 0), 0),
    0,
  );

export { parseKey, keyOf };
