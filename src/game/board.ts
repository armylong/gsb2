import type {
  CellColor,
  LevelDef,
  Orientation,
  PlateDef,
  Rotation,
} from './types';

export type CellKey = `${number},${number}`;

export const keyOf = (row: number, col: number): CellKey => `${row},${col}`;

export const parseKey = (key: string): { row: number; col: number } => {
  const [row, col] = key.split(',').map(Number);
  return { row, col };
};

export const inBounds = (
  level: Pick<LevelDef, 'width' | 'height'>,
  row: number,
  col: number,
): boolean => row >= 0 && row < level.height && col >= 0 && col < level.width;

/**
 * Applies the plate's orientation to one local hole.
 * Order is documented as: mirror columns first, then rotate clockwise.
 */
export const orientLocal = (
  size: number,
  [row, col]: readonly [number, number],
  orientation: Orientation,
): readonly [number, number] => {
  let r = row;
  let c = col;
  if (orientation.flipped) c = size - 1 - c;
  for (let turn = 0; turn < orientation.rotation; turn += 1) {
    const nextRow = c;
    const nextCol = size - 1 - r;
    r = nextRow;
    c = nextCol;
  }
  return [r, c] as const;
};

export interface GlobalHole {
  local: readonly [number, number];
  row: number;
  col: number;
}

export const plateHolesOnBoard = (
  plate: PlateDef,
  orientation: Orientation,
): GlobalHole[] =>
  plate.holes.map((local) => {
    const [orientedRow, orientedCol] = orientLocal(
      plate.size,
      local,
      orientation,
    );
    return {
      local,
      row: plate.anchor.row + orientedRow,
      col: plate.anchor.col + orientedCol,
    };
  });

/** Every cell the plate footprint covers, holes included. */
export const footprintOnBoard = (
  plate: PlateDef,
  orientation: Orientation,
): { row: number; col: number }[] => {
  const cells: { row: number; col: number }[] = [];
  for (let r = 0; r < plate.size; r += 1) {
    for (let c = 0; c < plate.size; c += 1) {
      const [orientedRow, orientedCol] = orientLocal(plate.size, [r, c], orientation);
      cells.push({
        row: plate.anchor.row + orientedRow,
        col: plate.anchor.col + orientedCol,
      });
    }
  }
  return cells;
};

export const rotate = (orientation: Orientation): Orientation => ({
  ...orientation,
  rotation: (((orientation.rotation + 1) % 4) as Rotation),
});

export const flip = (orientation: Orientation): Orientation => ({
  ...orientation,
  flipped: !orientation.flipped,
});

export const orientationLabel = (orientation: Orientation): string => {
  const turn = ['0°', '90°', '180°', '270°'][orientation.rotation];
  return orientation.flipped ? `翻面 · ${turn}` : turn;
};

export const createBoard = (level: LevelDef): CellColor[][] =>
  Array.from({ length: level.height }, () =>
    Array.from({ length: level.width }, () => null as CellColor),
  );

export const cloneBoard = (board: CellColor[][]): CellColor[][] =>
  board.map((row) => row.slice());

export const allCellKeys = (level: LevelDef): CellKey[] => {
  const keys: CellKey[] = [];
  for (let r = 0; r < level.height; r += 1) {
    for (let c = 0; c < level.width; c += 1) keys.push(keyOf(r, c));
  }
  return keys;
};
