import type { CellColor, ColorDef, LevelDef, StampPlan } from '../game/types';
import { findPlate, goalAt, isKeepClean, keyOf } from '../game/engine';
import { footprintOnBoard } from '../game/board';
import { PALETTE } from '../levels/levels';

export interface BoardView {
  level: LevelDef;
  board: CellColor[][];
  masks: ReadonlyArray<string>;
  plan: StampPlan | null;
  /** Issues from the most recent check; drawn as markers, never pre-coloured. */
  issueKeys: ReadonlyArray<string>;
  extraInkKeys: ReadonlyArray<string>;
  hover: { row: number; col: number } | null;
  showTargets: boolean;
  showPreview: boolean;
}

export const BOARD_ORIGIN = { x: 44, y: 40, cell: 72 };
export const BOARD_CANVAS = 520;

export const colorName = (color: CellColor): string =>
  color ? PALETTE[color].name : '空白';

export const colorHex = (color: CellColor): string =>
  color ? PALETTE[color].hex : 'transparent';

export const paletteDefs = (): Readonly<Record<string, ColorDef>> => PALETTE;

const roundRect = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void => {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
};

const drawMaskSlip = (
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  cell: number,
): void => {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.16);
  const w = cell * 0.72;
  const h = cell * 0.6;
  roundRect(ctx, -w / 2, -h / 2, w, h, 3);
  ctx.fillStyle = 'rgba(247, 242, 230, 0.97)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(118, 101, 79, 0.6)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(118, 101, 79, 0.3)';
  for (let i = -2; i <= 2; i += 1) {
    const y = i * cell * 0.09;
    ctx.beginPath();
    ctx.moveTo(-w / 2 + 4, y);
    ctx.lineTo(w / 2 - 4, y);
    ctx.stroke();
  }
  ctx.restore();
};

const drawCross = (
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  cell: number,
  color: string,
): void => {
  const s = cell * 0.3;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(cx - s, cy - s);
  ctx.lineTo(cx + s, cy + s);
  ctx.moveTo(cx + s, cy - s);
  ctx.lineTo(cx - s, cy + s);
  ctx.stroke();
  ctx.restore();
};

export const drawBoard = (canvas: HTMLCanvasElement, view: BoardView): void => {
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(BOARD_CANVAS * dpr)) {
    canvas.width = Math.round(BOARD_CANVAS * dpr);
    canvas.height = Math.round(BOARD_CANVAS * dpr);
    canvas.style.width = `${BOARD_CANVAS}px`;
    canvas.style.height = `${BOARD_CANVAS}px`;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, BOARD_CANVAS, BOARD_CANVAS);

  const { level } = view;
  const { x: ox, y: oy, cell } = BOARD_ORIGIN;
  const totalW = level.width * cell;
  const totalH = level.height * cell;

  // Paper sheet with a soft drop shadow.
  ctx.save();
  ctx.shadowColor = 'rgba(44, 35, 20, 0.25)';
  ctx.shadowBlur = 20;
  ctx.shadowOffsetY = 10;
  const paper = ctx.createLinearGradient(ox, oy, ox + totalW, oy + totalH);
  paper.addColorStop(0, '#f4ecda');
  paper.addColorStop(0.55, '#efe5d0');
  paper.addColorStop(1, '#e7dcc4');
  ctx.fillStyle = paper;
  ctx.fillRect(ox, oy, totalW, totalH);
  ctx.restore();

  // Tiny paper grain.
  ctx.save();
  ctx.fillStyle = 'rgba(120, 100, 70, 0.05)';
  for (let i = 0; i < 260; i += 1) {
    const gx = ox + ((i * 73) % totalW);
    const gy = oy + ((i * 149) % totalH);
    ctx.fillRect(gx, gy, 1, 1);
  }
  ctx.restore();

  // Printed colour blobs.
  for (let row = 0; row < level.height; row += 1) {
    for (let col = 0; col < level.width; col += 1) {
      const color = view.board[row][col];
      if (!color) continue;
      const cx = ox + col * cell + cell / 2;
      const cy = oy + row * cell + cell / 2;
      const radius = cell * 0.37;
      const halo = ctx.createRadialGradient(cx, cy, radius * 0.7, cx, cy, radius * 1.25);
      halo.addColorStop(0, `${PALETTE[color].hex}30`);
      halo.addColorStop(1, `${PALETTE[color].hex}00`);
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 1.25, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = PALETTE[color].hex;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  // Grid.
  ctx.strokeStyle = 'rgba(82, 66, 45, 0.18)';
  ctx.lineWidth = 1;
  for (let col = 0; col <= level.width; col += 1) {
    const x = ox + col * cell;
    ctx.beginPath();
    ctx.moveTo(x, oy);
    ctx.lineTo(x, oy + totalH);
    ctx.stroke();
  }
  for (let row = 0; row <= level.height; row += 1) {
    const y = oy + row * cell;
    ctx.beginPath();
    ctx.moveTo(ox, y);
    ctx.lineTo(ox + totalW, y);
    ctx.stroke();
  }

  // Sample targets.
  if (view.showTargets) {
    for (let row = 0; row < level.height; row += 1) {
      for (let col = 0; col < level.width; col += 1) {
        const target = goalAt(level, row, col);
        const cx = ox + col * cell + cell / 2;
        const cy = oy + row * cell + cell / 2;
        if (target) {
          const actual = view.board[row][col];
          const match = actual === target;
          ctx.save();
          ctx.beginPath();
          ctx.arc(cx, cy, cell * 0.44, 0, Math.PI * 2);
          ctx.strokeStyle = match ? 'rgba(47, 96, 66, 0.4)' : 'rgba(47, 96, 66, 0.85)';
          ctx.lineWidth = match ? 1.5 : 2.4;
          if (!match) ctx.setLineDash([4, 3]);
          ctx.stroke();
          ctx.restore();
          if (!match) {
            ctx.save();
            ctx.beginPath();
            ctx.arc(cx, cy, cell * 0.085, 0, Math.PI * 2);
            ctx.fillStyle = PALETTE[target].hex;
            ctx.fill();
            ctx.restore();
          }
        } else if (isKeepClean(level, row, col)) {
          ctx.save();
          ctx.strokeStyle = 'rgba(139, 88, 44, 0.66)';
          ctx.lineWidth = 1.8;
          ctx.setLineDash([3, 3]);
          ctx.strokeRect(ox + col * cell + 4, oy + row * cell + 4, cell - 8, cell - 8);
          ctx.fillStyle = 'rgba(120, 76, 36, 0.65)';
          ctx.font = `600 ${Math.round(cell * 0.2)}px "PingFang SC", "Noto Sans SC", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('空', cx, cy);
          ctx.restore();
        }
      }
    }
  }

  // Mask slips on the cells.
  for (const key of view.masks) {
    const [row, col] = key.split(',').map(Number);
    drawMaskSlip(ctx, ox + col * cell + cell / 2, oy + row * cell + cell / 2, cell);
  }

  // Preview of this stamp.
  if (view.showPreview && view.plan) {
    const plate = findPlate(level, view.plan.plateId);
    const footprint = footprintOnBoard(plate, view.plan.orientation);
    if (footprint.length) {
      const minRow = Math.min(...footprint.map((c) => c.row));
      const maxRow = Math.max(...footprint.map((c) => c.row));
      const minCol = Math.min(...footprint.map((c) => c.col));
      const maxCol = Math.max(...footprint.map((c) => c.col));
      const inset = cell * 0.12;
      ctx.save();
      ctx.strokeStyle = 'rgba(64, 53, 37, 0.42)';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([7, 5]);
      ctx.strokeRect(
        ox + minCol * cell + inset,
        oy + minRow * cell + inset,
        (maxCol - minCol + 1) * cell - inset * 2,
        (maxRow - minRow + 1) * cell - inset * 2,
      );
      ctx.restore();
    }

    for (const print of view.plan.prints) {
      const cx = ox + print.col * cell + cell / 2;
      const cy = oy + print.row * cell + cell / 2;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, cell * 0.35, 0, Math.PI * 2);
      ctx.fillStyle = `${PALETTE[print.to].hex}4d`;
      ctx.fill();
      ctx.setLineDash([3, 2]);
      ctx.strokeStyle = print.reserved ? 'rgba(168, 56, 45, 0.95)' : `${PALETTE[print.to].hex}aa`;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }

    for (const hole of view.plan.blocked) {
      const cx = ox + hole.col * cell + cell / 2;
      const cy = oy + hole.row * cell + cell / 2;
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = 'rgba(110, 96, 74, 0.6)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(cx, cy, cell * 0.24, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    for (const hole of view.plan.outOfBounds) {
      const cx = ox + hole.col * cell + cell / 2;
      const cy = oy + hole.row * cell + cell / 2;
      drawCross(ctx, cx, cy, cell, 'rgba(168, 56, 45, 0.62)');
      ctx.save();
      ctx.fillStyle = 'rgba(168, 56, 45, 0.65)';
      ctx.font = `600 ${Math.round(cell * 0.16)}px "PingFang SC", "Noto Sans SC", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('出界', cx, cy + cell * 0.36);
      ctx.restore();
    }
  }

  // Hover.
  if (view.hover) {
    const { row, col } = view.hover;
    const x = ox + col * cell;
    const y = oy + row * cell;
    ctx.save();
    ctx.fillStyle = 'rgba(46, 92, 63, 0.08)';
    ctx.fillRect(x, y, cell, cell);
    ctx.strokeStyle = 'rgba(46, 92, 63, 0.6)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x + 1, y + 1, cell - 2, cell - 2);
    ctx.restore();
  }

  // Failure markers from the last check.
  for (const key of view.issueKeys) {
    const [row, col] = key.split(',').map(Number);
    const x = ox + col * cell;
    const y = oy + row * cell;
    const extra = view.extraInkKeys.includes(key);
    ctx.save();
    ctx.strokeStyle = extra ? 'rgba(180, 60, 43, 0.95)' : 'rgba(176, 126, 26, 0.95)';
    ctx.lineWidth = 2.6;
    ctx.strokeRect(x + 2, y + 2, cell - 4, cell - 4);
    const tagSize = Math.round(cell * 0.19);
    ctx.fillStyle = extra ? 'rgba(180, 60, 43, 0.92)' : 'rgba(176, 126, 26, 0.92)';
    ctx.beginPath();
    ctx.arc(x + cell - 11, y + 11, tagSize * 0.78, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff8ec';
    ctx.font = `700 ${Math.round(tagSize * 0.86)}px "PingFang SC", "Noto Sans SC", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(extra ? '多' : '差', x + cell - 11, y + 11);
    ctx.restore();
  }

  // Sheet border.
  ctx.strokeStyle = 'rgba(72, 58, 39, 0.5)';
  ctx.lineWidth = 1.4;
  ctx.strokeRect(ox, oy, totalW, totalH);
};

export const hitTest = (
  px: number,
  py: number,
  level: LevelDef,
): { row: number; col: number } | null => {
  const { x, y, cell } = BOARD_ORIGIN;
  const col = Math.floor((px - x) / cell);
  const row = Math.floor((py - y) / cell);
  if (col < 0 || col >= level.width || row < 0 || row >= level.height) return null;
  return { row, col };
};

export const plateHits = (key: string): { row: number; col: number } => {
  const [row, col] = key.split(',').map(Number);
  return { row, col };
};

export { keyOf };
