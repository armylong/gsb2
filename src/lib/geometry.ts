import type { Candidate, Direction, GestureMatch, Point, StrokeDef } from '../types';

/** 田字格常量（与数据坐标一致） */
export const GRID = { min: 8, max: 92, center: 50, size: 84 };

/** 匹配阈值（格坐标单位，坐标范围 0..100） */
export const MATCH = {
  /** 最佳候选平均分超过该值视为未贴合笔道 */
  offPathScore: 8.5,
  /** 模糊判定允许的绝对上限（轨迹可能夹在两条近笔之间） */
  ambiguousMaxScore: 13,
  /** 最佳与次佳分差小于该值 → 两笔难分，进入模糊待判断 */
  ambiguousMargin: 1.7,
  /** 反向显著优于顺向的最小分差 */
  reverseMargin: 0.55,
  /** 轨迹最少点数 / 最小长度 */
  minPoints: 2,
  minLength: 4,
};

export function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function pathLength(points: Point[]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) len += dist(points[i - 1], points[i]);
  return len;
}

/** 按弧长把折线重采样为 count 个等距点（首尾保留） */
export function resample(points: Point[], count: number): Point[] {
  if (points.length === 0) return [];
  if (points.length === 1) return Array.from({ length: count }, () => ({ ...points[0] }));
  const total = pathLength(points);
  if (total <= 1e-9) return Array.from({ length: count }, () => ({ ...points[0] }));

  const intervals: number[] = [];
  for (let i = 1; i < points.length; i++) intervals.push(dist(points[i - 1], points[i]));

  const step = total / (count - 1);
  const out: Point[] = [{ ...points[0] }];
  let segIndex = 0;
  let segStartLen = 0;
  let acc = 0; // 当前段内已走过的长度

  for (let i = 1; i < count - 1; i++) {
    const target = i * step;
    while (segIndex < intervals.length - 1 && segStartLen + intervals[segIndex] < target) {
      segStartLen += intervals[segIndex];
      segIndex++;
      acc = 0;
    }
    const segLen = intervals[segIndex] ?? 0;
    const t = segLen > 1e-9 ? Math.min(1, Math.max(0, (target - segStartLen) / segLen)) : 0;
    const a = points[segIndex];
    const b = points[segIndex + 1] ?? a;
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    acc += 0;
  }
  out.push({ ...points[points.length - 1] });
  return out;
}

/** 一笔的 nodes 展开为密集折线（保留转折） */
export function strokePolyline(stroke: StrokeDef, perSegment = 12): Point[] {
  const out: Point[] = [];
  const nodes = stroke.nodes;
  for (let i = 0; i < nodes.length - 1; i++) {
    const a = nodes[i];
    const b = nodes[i + 1];
    for (let k = 0; k < perSegment; k++) {
      const t = k / perSegment;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  out.push({ ...nodes[nodes.length - 1] });
  return out;
}

/** 两条等长重采样折线的逐点平均距离（dir=reverse 时把候选反向对齐） */
function alignedScore(gesture: Point[], candidate: Point[], orientation: Direction): number {
  const n = gesture.length;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const j = orientation === 'forward' ? i : n - 1 - i;
    sum += dist(gesture[i], candidate[j]);
  }
  return sum / n;
}

/** 端点附加分：起笔对起笔 / 起笔对收笔，帮助方向与同形笔区分 */
function endpointPenalty(gesture: Point[], candidate: Point[], orientation: Direction): number {
  const g0 = gesture[0];
  const g1 = gesture[gesture.length - 1];
  const c0 = candidate[0];
  const c1 = candidate[candidate.length - 1];
  if (orientation === 'forward') {
    return (dist(g0, c0) + dist(g1, c1)) / 2;
  }
  return (dist(g0, c1) + dist(g1, c0)) / 2;
}

const SAMPLE_N = 64;

/**
 * 把一次比划与某字的全部笔道比对，返回排序候选与模糊/离轨状态。
 * 纯函数：同一轨迹在任何规则解释下结果一致（规则层只负责顺序判定）。
 */
export function matchGesture(points: Point[], strokes: StrokeDef[]): GestureMatch {
  if (points.length < MATCH.minPoints || pathLength(points) < MATCH.minLength) {
    return { status: 'offpath', candidates: [], best: null };
  }
  const g = resample(points, SAMPLE_N);
  const candidates: Candidate[] = strokes.map((stroke) => {
    const dense = resample(strokePolyline(stroke), SAMPLE_N);
    const fwd = alignedScore(g, dense, 'forward') + endpointPenalty(g, dense, 'forward') * 0.18;
    const rev = alignedScore(g, dense, 'reverse') + endpointPenalty(g, dense, 'reverse') * 0.18;
    const orientation: Direction = fwd <= rev ? 'forward' : 'reverse';
    return {
      strokeId: stroke.id,
      score: Math.min(fwd, rev),
      orientation,
      // 同时保留两个方向分用于反向判定（挂在 score 上不够，用闭包外信息由 classify 再算）
    };
  });
  candidates.sort((a, b) => a.score - b.score);
  const best = candidates[0] ?? null;

  if (!best) {
    return { status: 'offpath', candidates, best: null };
  }
  const second = candidates[1] ?? null;
  const closePair = !!second && second.score - best.score < MATCH.ambiguousMargin;

  // 离轨：最佳也很差；但若前两名几乎并列且都在「两笔之间」可接受范围，仍按模糊挂起
  if (best.score > MATCH.offPathScore) {
    if (closePair && best.score <= MATCH.ambiguousMaxScore) {
      return { status: 'ambiguous', candidates: candidates.slice(0, 2), best };
    }
    return { status: 'offpath', candidates, best };
  }
  // 最佳贴合，但与次佳难分高下 → 模糊，交给后续一笔区分
  if (closePair && second && second.score <= MATCH.ambiguousMaxScore) {
    return { status: 'ambiguous', candidates: candidates.slice(0, 2), best };
  }
  return { status: 'matched', candidates: candidates.slice(0, 3), best };
}

/**
 * 更严格的方向判定：返回最佳笔在两个朝向上的分数。
 * 用于区分「同笔反向」与「顺向落到另一笔」。
 */
export function orientationScores(points: Point[], stroke: StrokeDef): { forward: number; reverse: number } {
  const g = resample(points, SAMPLE_N);
  const dense = resample(strokePolyline(stroke), SAMPLE_N);
  const forward = alignedScore(g, dense, 'forward') + endpointPenalty(g, dense, 'forward') * 0.18;
  const reverse = alignedScore(g, dense, 'reverse') + endpointPenalty(g, dense, 'reverse') * 0.18;
  return { forward, reverse };
}

/** 两条笔道之间的最小距离（用于判断「旁边另一笔」） */
export function strokeDistance(a: StrokeDef, b: StrokeDef): number {
  const pa = strokePolyline(a, 8);
  const pb = strokePolyline(b, 8);
  let min = Infinity;
  for (const x of pa) {
    for (const y of pb) {
      const d = dist(x, y);
      if (d < min) min = d;
    }
  }
  return min;
}

/** 确定性伪随机数（示例轨迹可复现） */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 按示例脚本合成一笔「真人手感」轨迹：
 * 沿笔道密集采样 → 可反向 / 与另一笔混合 → 内部点加确定性抖动。
 * 端点保持在起/收笔位置，保证落笔、抬笔明确。
 */
export function synthesizeStroke(
  strokes: StrokeDef[],
  spec: { strokeId: string; dir?: Direction; blendWith?: string; blendT?: number; jitter?: number },
  seed: number,
): Point[] {
  const byId = new Map(strokes.map((s) => [s.id, s]));
  const target = byId.get(spec.strokeId);
  if (!target) return [];
  const N = 40;
  let base = resample(strokePolyline(target, 16), N);

  if (spec.blendWith) {
    const other = byId.get(spec.blendWith);
    if (other) {
      const b = resample(strokePolyline(other, 16), N);
      const t = spec.blendT ?? 0.5;
      base = base.map((p, i) => ({ x: p.x * (1 - t) + b[i].x * t, y: p.y * (1 - t) + b[i].y * t }));
    }
  }
  if (spec.dir === 'reverse') base = [...base].reverse();

  const rng = mulberry32(seed);
  const jitter = spec.jitter ?? 0.8;
  return base.map((p, i) => {
    if (i === 0 || i === base.length - 1 || jitter <= 0) return { ...p };
    // 抖动沿垂直/随机方向，幅度随位置略增，模拟运笔微抖
    const amp = jitter * (0.6 + rng() * 0.8);
    return { x: p.x + (rng() - 0.5) * 2 * amp, y: p.y + (rng() - 0.5) * 2 * amp };
  });
}

/** 轨迹长度是否足够作为一笔 */
export function isValidTrace(points: Point[]): boolean {
  return points.length >= MATCH.minPoints && pathLength(points) >= MATCH.minLength;
}
