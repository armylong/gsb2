import type { GridConfig, GridHit } from './types';

/** 普通屏幕校样的栏宽 px（含内边距，border-box） */
export const SCREEN_COL_WIDTH = 368;
/** 打印宽度（A4 @96dpi，双栏、页边距 48、栏沟 26）下的单栏宽 px */
export const PRINT_COL_WIDTH = 336;

export const SHEET_PAD_X = 24;
export const SHEET_PAD_Y = 28;

export const DEFAULT_TYPO = {
  bodySize: 15,
  lineHeight: 1.6,
  paraGap: 14,
  titleSize: 22,
  noteSize: 12,
} as const;

export const DEFAULT_GRID: GridConfig = {
  pitch: 8,
  origin: 6,
  show: true,
  above: true,
  markerMode: 'drift',
  showBefore: true,
  showSnapBands: true,
  tol: 0.75,
};

export function colWidthForMode(mode: 'screen' | 'print'): number {
  return mode === 'print' ? PRINT_COL_WIDTH : SCREEN_COL_WIDTH;
}

/** 某一栏实际使用的网格起点（全局起点 + 该栏微调） */
export function columnGridOrigin(grid: GridConfig, originShift: number): number {
  return grid.origin + originShift;
}

/** 求一条基线相对网格的偏移 */
export function hitGrid(baselineY: number, grid: GridConfig, originShift: number): GridHit {
  const o = columnGridOrigin(grid, originShift);
  const k = Math.round((baselineY - o) / grid.pitch);
  const gridY = o + k * grid.pitch;
  const delta = baselineY - gridY;
  return { k, gridY, delta, aligned: Math.abs(delta) <= grid.tol };
}

/**
 * 试排行距选择：取不小于自然行距 - 0.5px 的最小网格整数倍。
 * 宁可多留 leading，也不压缩真实行高（避免小字 / 突起符号被盖）。
 */
export function chooseSnapPitch(naturalPitch: number, pitch: number): number {
  const q = naturalPitch / pitch;
  let m = Math.max(1, Math.round(q));
  let p = m * pitch;
  if (p < naturalPitch - 0.5) {
    m += 1;
    p = m * pitch;
  }
  return Math.round(p * 100) / 100;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function fmtDelta(d: number): string {
  const v = Math.round(d * 10) / 10;
  return `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
}

export function statusOf(hit: GridHit): 'ok' | 'warn' | 'bad' {
  const a = Math.abs(hit.delta);
  if (a <= 0.75) return 'ok';
  if (a <= 2.5) return 'warn';
  return 'bad';
}
