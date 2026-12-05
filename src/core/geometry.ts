import type { Board, Direction, Item, Point, Size } from '../types';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function rotatePoint(px: number, py: number, cx: number, cy: number, deg: number): Point {
  const rad = (deg * Math.PI) / 180;
  const dx = px - cx;
  const dy = py - cy;
  return {
    x: cx + dx * Math.cos(rad) - dy * Math.sin(rad),
    y: cy + dx * Math.sin(rad) + dy * Math.cos(rad),
  };
}

export function itemCorners(item: Item): Point[] {
  const hw = item.w / 2;
  const hh = item.h / 2;
  return [
    { x: item.x - hw, y: item.y - hh },
    { x: item.x + hw, y: item.y - hh },
    { x: item.x + hw, y: item.y + hh },
    { x: item.x - hw, y: item.y + hh },
  ].map((p) => rotatePoint(p.x, p.y, item.x, item.y, item.rotation));
}

export function itemBounds(item: Item): Rect {
  const pts = itemCorners(item);
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export function unionBounds(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.w));
  const bottom = Math.max(...rects.map((r) => r.y + r.h));
  return { x, y, w: right - x, h: bottom - y };
}

export function boardItemsBounds(board: Board): Rect | null {
  return unionBounds(board.items.map(itemBounds));
}

export function pointInItem(item: Item, p: Point, pad = 0): boolean {
  const local = rotatePoint(p.x, p.y, item.x, item.y, -item.rotation);
  return (
    local.x >= item.x - item.w / 2 - pad &&
    local.x <= item.x + item.w / 2 + pad &&
    local.y >= item.y - item.h / 2 - pad &&
    local.y <= item.y + item.h / 2 + pad
  );
}

export function rectOverlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export const ARROW_VECTORS: Record<Direction, Point> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
};

export const DIRECTION_LABEL: Record<Direction, string> = {
  left: '向左',
  right: '向右',
  up: '向上',
  down: '向下',
};

export function clampBoardPoint(board: Size, p: Point, margin = 0): Point {
  return {
    x: Math.min(board.width - margin, Math.max(margin, p.x)),
    y: Math.min(board.height - margin, Math.max(margin, p.y)),
  };
}
