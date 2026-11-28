import type { ProfilePoint } from './types';

export type IssueKind =
  | 'negative-radius'
  | 'duplicate-point'
  | 'self-intersection'
  | 'zero-thickness'
  | 'wrong-winding'
  | 'too-few-points';

export interface ProfileIssue {
  kind: IssueKind;
  /** 出问题的一条或两条剖面边（边 i 连接点 i 与点 i+1） */
  edges: number[];
  /** 二维编辑器里展示的中文说明 */
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  issues: ProfileIssue[];
  /** 有问题的边的集合，编辑器据此逐段标红 */
  badEdges: Set<number>;
}

const EPS = 1e-9;

function edgeCount(points: ProfilePoint[]): number {
  return points.length; // 闭合折线：边 i = 点 i -> 点 (i+1) % n
}

function orient(
  a: ProfilePoint,
  b: ProfilePoint,
  c: ProfilePoint,
): number {
  return (b.r - a.r) * (c.y - a.y) - (b.y - a.y) * (c.r - a.r);
}

function onSegment(a: ProfilePoint, b: ProfilePoint, p: ProfilePoint): boolean {
  return (
    Math.min(a.r, b.r) - EPS <= p.r &&
    p.r <= Math.max(a.r, b.r) + EPS &&
    Math.min(a.y, b.y) - EPS <= p.y &&
    p.y <= Math.max(a.y, b.y) + EPS
  );
}

/** 两条边是否在端点之外相交（含共线重叠、非相邻边端点接触）。 */
function segmentsIntersect(
  a: ProfilePoint,
  b: ProfilePoint,
  c: ProfilePoint,
  d: ProfilePoint,
): boolean {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);

  if (Math.abs(o1) < EPS && onSegment(a, b, c)) return true;
  if (Math.abs(o2) < EPS && onSegment(a, b, d)) return true;
  if (Math.abs(o3) < EPS && onSegment(c, d, a)) return true;
  if (Math.abs(o4) < EPS && onSegment(c, d, b)) return true;

  return (
    ((o1 > EPS && o2 < -EPS) || (o1 < -EPS && o2 > EPS)) &&
    ((o3 > EPS && o4 < -EPS) || (o3 < -EPS && o4 > EPS))
  );
}

function signedArea(points: ProfilePoint[]): number {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    s += a.r * b.y - b.r * a.y;
  }
  return s / 2;
}

/**
 * 校验剖面。一条边可能同时命中多个问题，badEdges 取并集。
 * 校验失败时不生成新网格，由上层继续展示上一次有效形状。
 */
export function validateProfile(points: ProfilePoint[]): ValidationResult {
  const issues: ProfileIssue[] = [];
  const badEdges = new Set<number>();
  const n = points.length;
  const add = (issue: ProfileIssue) => {
    issues.push(issue);
    issue.edges.forEach((e) => badEdges.add(e));
  };

  if (n < 3) {
    add({
      kind: 'too-few-points',
      edges: [],
      message: '剖面至少需要 3 个点才能围成杯壁',
    });
    return { valid: false, issues, badEdges };
  }

  // 1. 负半径：剖面跑到轴线左边。
  points.forEach((p, i) => {
    if (p.r < -EPS) {
      add({
        kind: 'negative-radius',
        edges: [(i - 1 + n) % n, i],
        message: `点 ${i} 半径为负（${p.r.toFixed(3)}），剖面穿过了旋转轴`,
      });
    }
  });

  // 2. 相邻重复点：杯壁被压成零长度/零厚度。
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const dist = Math.hypot(a.r - b.r, a.y - b.y);
    if (dist < EPS) {
      add({
        kind: 'duplicate-point',
        edges: [i],
        message: `点 ${i} 与点 ${(i + 1) % n} 重合，杯壁厚度为零`,
      });
    }
  }

  // 3. 自相交：任意两条不相邻边相交。
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      // 相邻边共享端点，属于正常连接，跳过。
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      const a = points[i];
      const b = points[(i + 1) % n];
      const c = points[j];
      const d = points[(j + 1) % n];
      if (segmentsIntersect(a, b, c, d)) {
        add({
          kind: 'self-intersection',
          edges: [i, j],
          message: `边 ${i} 与边 ${j} 相交，剖面自己交叉了`,
        });
      }
    }
  }

  // 4. 零厚度对：非相邻的两点落在同一位置（内外壁贴在一起）。
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      const a = points[i];
      const b = points[j];
      if (Math.hypot(a.r - b.r, a.y - b.y) < EPS) {
        add({
          kind: 'zero-thickness',
          edges: [(i - 1 + n) % n, i, (j - 1 + n) % n, j],
          message: `点 ${i} 与点 ${j} 贴在一起，该处杯壁厚度为零`,
        });
      }
    }
  }

  // 5. 环绕方向：车削网格的面朝向依赖逆时针剖面。
  if (signedArea(points) < -EPS) {
    add({
      kind: 'wrong-winding',
      edges: [],
      message: '剖面环绕方向为顺时针，外壁/内壁的面会朝反，需要反转点序',
    });
  }

  return { valid: issues.length === 0, issues, badEdges };
}

export { edgeCount };
