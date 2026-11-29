import type { BoxRect, CellPlacement, ViewRect } from '../types';

/** 两个矩形是否相交(边相接不算相交,与“框住区域”的直觉一致) */
export function rectsIntersect(a: BoxRect, b: BoxRect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** 小格中心点是否落在框内 */
export function cellCenterInBox(cell: CellPlacement, box: BoxRect): boolean {
  const cx = cell.x + cell.w / 2;
  const cy = cell.y + cell.h / 2;
  return cx >= box.x && cx <= box.x + box.w && cy >= box.y && cy <= box.y + box.h;
}

/** 取一组小格的整体包围盒(含已移除格虚影时一并传入) */
export function boundsOf(rects: Array<Pick<CellPlacement, 'x' | 'y' | 'w' | 'h'>>): ViewRect {
  if (rects.length === 0) return { x: 0, y: 0, w: 1, h: 1 };
  const minX = Math.min(...rects.map((r) => r.x));
  const minY = Math.min(...rects.map((r) => r.y));
  const maxX = Math.max(...rects.map((r) => r.x + r.w));
  const maxY = Math.max(...rects.map((r) => r.y + r.h));
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** 在保持宽高比的前提下,把数据视口完整放进宽高为 width×height 的画布,留 padding */
export function fitView(view: ViewRect, width: number, height: number, padding = 24): { scale: number; tx: number; ty: number } {
  const availW = width - padding * 2;
  const availH = height - padding * 2;
  const scale = Math.min(availW / view.w, availH / view.h);
  const tx = padding + (availW - view.w * scale) / 2 - view.x * scale;
  const ty = padding + (availH - view.h * scale) / 2 - view.y * scale;
  return { scale, tx, ty };
}

/** 数据坐标 → SVG 屏幕坐标 */
export function toScreenX(x: number, scale: number, tx: number): number {
  return x * scale + tx;
}
export function toScreenY(y: number, scale: number, ty: number): number {
  return y * scale + ty;
}

/** SVG 屏幕坐标 → 数据坐标(框选交互用) */
export function toDataX(sx: number, scale: number, tx: number): number {
  return (sx - tx) / scale;
}
export function toDataY(sy: number, scale: number, ty: number): number {
  return (sy - ty) / scale;
}

/** 由拖拽的两个角点规整出正宽高的 BoxRect */
export function normalizeBox(x1: number, y1: number, x2: number, y2: number): BoxRect {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1),
  };
}

/** 数值保留两位小数并去掉多余的 0,界面显示用 */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
