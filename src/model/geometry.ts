import type { Vec } from '../types';

export const v = (x: number, y: number): Vec => ({ x, y });

export const add = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Vec, k: number): Vec => ({ x: a.x * k, y: a.y * k });

export const dist = (a: Vec, b: Vec): number =>
  Math.hypot(a.x - b.x, a.y - b.y);

export const lerp = (a: Vec, b: Vec, t: number): Vec => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

export const round2 = (n: number): number => Math.round(n * 100) / 100;
export const roundPos = (p: Vec): Vec => ({ x: round2(p.x), y: round2(p.y) });

export const samePos = (a: Vec | null | undefined, b: Vec | null | undefined): boolean => {
  if (a == null || b == null) return a == b;
  return Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
};

/** 八方位口令:基于舞台固定方位,镜像不改变文案 */
export function directionWord(from: Vec, to: Vec): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return '不动';
  const ang = Math.atan2(dy, dx); // 舞台坐标: +x 舞台左, +y 台后
  const deg = ((ang * 180) / Math.PI + 360) % 360;
  const dirs = [
    '舞台左', // 0
    '左后',
    '台后',
    '右后',
    '舞台右', // 180
    '右前',
    '台口', // 270
    '左前',
  ];
  const idx = Math.round(deg / 45) % 8;
  return dirs[idx];
}

export const uid = (prefix: string): string =>
  `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
