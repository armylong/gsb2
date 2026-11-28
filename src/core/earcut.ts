/**
 * 二维多边形耳切（ear clipping）三角化。
 *
 * 输入点按逆时针（CCW）排列，返回三角形索引三元组（相对输入数组）。
 * 与第三方库不同，这里直接在 (r, y) 平面上工作，调用方负责把索引映射回三维顶点。
 * 剖面点数量很少（通常 < 32），O(n²) 的实现完全够用。
 */

export interface Vec2 {
  r: number;
  y: number;
}

const EPS = 1e-10;

function cross(a: Vec2, b: Vec2, c: Vec2): number {
  return (b.r - a.r) * (c.y - a.y) - (b.y - a.y) * (c.r - a.r);
}

/** c 是否严格落在三角形 a-b-d 内部（边界不算）。 */
function pointInTriangle(c: Vec2, a: Vec2, b: Vec2, d: Vec2): boolean {
  const c1 = cross(a, b, c);
  const c2 = cross(b, d, c);
  const c3 = cross(d, a, c);
  const hasNeg = c1 < -EPS || c2 < -EPS || c3 < -EPS;
  const hasPos = c1 > EPS || c2 > EPS || c3 > EPS;
  return !(hasNeg && hasPos);
}

/**
 * 三角化 CCW 多边形。退化（重复点、自交）时尽力返回一组三角形：
 * 允许切下共线耳，保证任意 n >= 3 的输入都有输出，而不是抛异常。
 */
export function earcut(points: Vec2[]): [number, number, number][] {
  const n = points.length;
  if (n < 3) return [];
  if (n === 3) return [[0, 1, 2]];

  // 记录原始索引，切耳过程中数组会缩短。
  const idx = points.map((_, i) => i);
  const poly = points.slice();
  const triangles: [number, number, number][] = [];
  let guard = 0;

  while (poly.length > 3 && guard < n * n + 8) {
    guard++;
    const m = poly.length;
    let earFound = false;

    for (let i = 0; i < m; i++) {
      const prev = poly[(i - 1 + m) % m];
      const cur = poly[i];
      const next = poly[(i + 1) % m];
      const area = cross(prev, cur, next);

      // 凸顶点（含共线）才有资格成为耳尖。
      if (area < -EPS) continue;

      let containsPoint = false;
      for (let j = 0; j < m; j++) {
        if (j === i || j === (i - 1 + m) % m || j === (i + 1) % m) continue;
        if (pointInTriangle(poly[j], prev, cur, next)) {
          containsPoint = true;
          break;
        }
      }
      if (containsPoint) continue;

      triangles.push([idx[(i - 1 + m) % m], idx[i], idx[(i + 1) % m]]);
      poly.splice(i, 1);
      idx.splice(i, 1);
      earFound = true;
      break;
    }

    if (!earFound) {
      // 病态多边形：对剩余点做扇形兜底，保证调用方拿得到面。
      for (let k = 1; k < poly.length - 1; k++) {
        triangles.push([idx[0], idx[k], idx[k + 1]]);
      }
      return triangles;
    }
  }

  if (poly.length === 3) {
    triangles.push([idx[0], idx[1], idx[2]]);
  }
  return triangles;
}
