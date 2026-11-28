export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

export interface Rect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

export const vec = (x: number, y: number): Vec2 => ({ x, y });

export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s });
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
export const length = (a: Vec2): number => Math.hypot(a.x, a.y);
export const distance = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
export const angleOf = (a: Vec2): number => Math.atan2(a.y, a.x);

export const unit = (a: Vec2): Vec2 => {
  const m = length(a);
  return m === 0 ? vec(0, 0) : { x: a.x / m, y: a.y / m };
};

/** 90° counter-clockwise rotation. */
export const rot90 = (a: Vec2): Vec2 => ({ x: -a.y, y: a.x });

export const clamp = (x: number, lo: number, hi: number): number =>
  x < lo ? lo : x > hi ? hi : x;

export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

export const rectContains = (r: Rect, p: Vec2): boolean =>
  p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;

export const rectWidth = (r: Rect): number => r.x1 - r.x0;
export const rectHeight = (r: Rect): number => r.y1 - r.y0;
export const rectCenter = (r: Rect): Vec2 => ({
  x: (r.x0 + r.x1) / 2,
  y: (r.y0 + r.y1) / 2,
});

/**
 * Longest polyline chord visible inside a rectangle: from scene-point `a`
 * heading along `dir` until the frame edge. Used by the seed spreader so
 * auto starts land inside the visible view rectangle.
 */
export const rayRectExit = (r: Rect, a: Vec2, dir: Vec2): Vec2 => {
  const d = unit(dir);
  let t = Number.POSITIVE_INFINITY;
  if (d.x > 1e-9) t = Math.min(t, (r.x1 - a.x) / d.x);
  if (d.x < -1e-9) t = Math.min(t, (r.x0 - a.x) / d.x);
  if (d.y > 1e-9) t = Math.min(t, (r.y1 - a.y) / d.y);
  if (d.y < -1e-9) t = Math.min(t, (r.y0 - a.y) / d.y);
  if (!Number.isFinite(t) || t < 0) return a;
  return add(a, scale(d, t));
};
