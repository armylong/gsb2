import type { Route, Stop } from '../types';

export interface SequenceIssue {
  routeId: string;
  routeName: string;
  /** 出问题的位置（从 0 开始） */
  index: number;
  code: string;
  type: 'dangling' | 'duplicate';
  message: string;
}

/** 校验线路顺序：指向不存在的停靠点、重复停靠 */
export function validateRouteSequence(
  route: Route,
  stops: Stop[],
): SequenceIssue[] {
  const known = new Set(stops.map((s) => s.code));
  const seen = new Map<string, number>();
  const issues: SequenceIssue[] = [];

  route.stopCodes.forEach((code, index) => {
    if (!known.has(code)) {
      issues.push({
        routeId: route.id,
        routeName: route.name,
        index,
        code,
        type: 'dangling',
        message: `第 ${index + 1} 站「${code}」指向不存在的停靠点`,
      });
    }
    const first = seen.get(code);
    if (first === undefined) {
      seen.set(code, index);
    } else {
      issues.push({
        routeId: route.id,
        routeName: route.name,
        index,
        code,
        type: 'duplicate',
        message: `第 ${index + 1} 站「${code}」与第 ${first + 1} 站重复`,
      });
    }
  });
  return issues;
}

export function validateAllRoutes(
  routes: Route[],
  stops: Stop[],
): SequenceIssue[] {
  return routes.flatMap((r) => validateRouteSequence(r, stops));
}
