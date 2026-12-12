// 纯几何工具：折线投影、沿线定位。
// 选点只对“当前测线”做投影，交叉点附近不会被另一条线的点替换。

export interface Projection {
  s: number;
  dist: number;
}

export function cumulativeLengths(vertices: readonly (readonly [number, number])[]): number[] {
  const cum = [0];
  for (let i = 1; i < vertices.length; i++) {
    const dx = vertices[i][0] - vertices[i - 1][0];
    const dy = vertices[i][1] - vertices[i - 1][1];
    cum.push(cum[i - 1] + Math.hypot(dx, dy));
  }
  return cum;
}

export function positionAt(
  vertices: readonly (readonly [number, number])[],
  cum: readonly number[],
  s: number,
): [number, number] {
  const total = cum[cum.length - 1];
  const ss = Math.max(0, Math.min(total, s));
  let i = 1;
  while (i < cum.length - 1 && cum[i] < ss) i++;
  const segLen = cum[i] - cum[i - 1];
  const t = segLen === 0 ? 0 : (ss - cum[i - 1]) / segLen;
  return [
    vertices[i - 1][0] + (vertices[i][0] - vertices[i - 1][0]) * t,
    vertices[i - 1][1] + (vertices[i][1] - vertices[i - 1][1]) * t,
  ];
}

export function projectToPolyline(
  vertices: readonly (readonly [number, number])[],
  cum: readonly number[],
  x: number,
  y: number,
): Projection {
  let best: Projection = { s: 0, dist: Infinity };
  for (let i = 1; i < vertices.length; i++) {
    const ax = vertices[i - 1][0];
    const ay = vertices[i - 1][1];
    const dx = vertices[i][0] - ax;
    const dy = vertices[i][1] - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : ((x - ax) * dx + (y - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const px = ax + dx * t;
    const py = ay + dy * t;
    const dist = Math.hypot(x - px, y - py);
    if (dist < best.dist) {
      best = { s: cum[i - 1] + t * (cum[i] - cum[i - 1]), dist };
    }
  }
  return best;
}
