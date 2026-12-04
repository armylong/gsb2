// 静力学求解：给定姿态，求两段挂线张力、关于重心的力矩、支点竖向负担，
// 并搜索「自动找平」的平衡转角。纯函数，不依赖 React / DOM。
import {
  add,
  anchorWorlds,
  comWorld,
  cross,
  normalize,
  segmentIntersection,
  sub,
} from './geometry';
import {
  EPS,
  MARGINAL_ANGLE_DEG,
  RANGE_TOL,
  TORQUE_TOL,
  type Analysis,
  type CaseState,
  type LegGeometry,
  type LegId,
  type LegReading,
  type Mode,
  type PivotReading,
  type Vec,
} from './types';

const T_NEG_EPS = 1e-6;
const PARALLEL_EPS = 1e-7;

export interface PoseForces {
  TL: number | null;
  TR: number | null;
  torque: number;
  /** 两绳方向平行退化时，力平衡要求绳竖直；否则该姿态无解。 */
  parallelVertical: boolean;
  engaged: Record<LegId, boolean>;
}

/** 当前模式下每条腿对应的墙面支点。 */
export function supportsForMode(state: CaseState): Record<LegId, Vec> {
  const s = state.supports;
  if (state.mode === 'single') return { L: s.single, R: s.single };
  return { L: s.left, R: s.right };
}

/** 由线长设置取某条腿的配置长度。 */
export function legLength(state: CaseState, id: LegId): number {
  return id === 'L' ? state.wire.leftLen : state.wire.total - state.wire.leftLen;
}

export function buildLegGeometry(
  anchor: Vec,
  support: Vec,
  length: number,
  id: LegId,
): LegGeometry {
  const delta = sub(support, anchor);
  const span = Math.hypot(delta.x, delta.y);
  const dir = normalize(delta);
  const reach: LegGeometry['reach'] = length + EPS >= span ? 'taut' : 'short';
  const gap = Math.max(0, span - length);
  const stubEnd =
    reach === 'taut' ? { ...support } : add(anchor, { x: dir.x * length, y: dir.y * length });
  // 相对竖直向上 (0,-1) 的有向偏角；正 = 偏右。
  const tiltFromUpDeg = (Math.atan2(dir.x, -dir.y) * 180) / Math.PI;
  return {
    id,
    anchor,
    support,
    span,
    length,
    surplus: length - span,
    dir,
    tiltFromUpDeg,
    reach,
    stubEnd,
    gap,
  };
}

/**
 * 在给定框姿态下求解两绳张力与合力矩。
 * 权重 W 作用于重心 G，方向 (0, +W)（y 向下）。
 */
export function solvePose(
  anchors: Record<LegId, Vec>,
  supports: Record<LegId, Vec>,
  com: Vec,
  weight: number,
  lengths: Record<LegId, number>,
): PoseForces {
  const geo = {
    L: buildLegGeometry(anchors.L, supports.L, lengths.L, 'L'),
    R: buildLegGeometry(anchors.R, supports.R, lengths.R, 'R'),
  };
  const engaged = { L: geo.L.reach === 'taut', R: geo.R.reach === 'taut' };
  const none: PoseForces = { TL: null, TR: null, torque: 0, parallelVertical: false, engaged };
  if (!engaged.L || !engaged.R) return none;

  const uL = geo.L.dir;
  const uR = geo.R.dir;
  const det = cross(uL, uR);

  let TL: number;
  let TR: number;
  let parallelVertical = false;

  if (Math.abs(det) > PARALLEL_EPS) {
    // 非平行：力平衡两方程解两个张力。Σ T_i u_i = (0, -W)
    TL = (weight * uR.x) / det;
    TR = (-weight * uL.x) / det;
  } else {
    // 平行退化（样例中为两条竖直绳）：力的大小和 + 关于 G 的力矩方程联立。
    const sameDir = uL.x * uR.x + uL.y * uR.y > 0.9999;
    if (!sameDir || Math.abs(uL.x) > 1e-6) {
      return { ...none, engaged };
    }
    parallelVertical = true;
    const S = weight / Math.max(1e-12, -uL.y); // u=(0,-1) 时 S=W
    const mL = cross(sub(anchors.L, com), uL);
    const mR = cross(sub(anchors.R, com), uR);
    const denom = mL - mR;
    if (Math.abs(denom) < 1e-10) return { ...none, engaged };
    TL = (-mR * S) / denom;
    TR = (mL * S) / denom;
  }

  const fL = { x: TL * uL.x, y: TL * uL.y };
  const fR = { x: TR * uR.x, y: TR * uR.y };
  const torque =
    cross(sub(anchors.L, com), fL) + cross(sub(anchors.R, com), fR);
  return { TL, TR, torque, parallelVertical, engaged };
}

/** 计算指定转角下的力矩（找平搜索用）；该角度下有段够不到时返回 null。 */
export function torqueAtAngle(state: CaseState, angleDeg: number): number | null {
  const probeFrame = { ...state.frame, angleDeg };
  const anchors = anchorWorlds(probeFrame);
  const com = comWorld(probeFrame);
  const supports = supportsForMode(state);
  const lengths = { L: legLength(state, 'L'), R: legLength(state, 'R') };
  const pose = solvePose(anchors, supports, com, state.frame.weight, lengths);
  if (pose.TL === null || pose.TR === null) return null;
  if (pose.TL < -T_NEG_EPS || pose.TR < -T_NEG_EPS) return null;
  return pose.torque;
}

/**
 * 在 [-80°, 80°] 内搜索使合力矩为 0 的转角，返回距当前角度最近的根。
 * 细扫（0.25°）+ 符号变化处二分；线长门限造成的 null 采样不会跨过根丢失括号。
 */
export function findBalanceAngle(state: CaseState): number | null {
  const lo = -80;
  const hi = 80;
  const step = 0.25;
  const samples: Array<{ a: number; t: number }> = [];
  for (let a = lo; a <= hi + 1e-9; a += step) {
    const t = torqueAtAngle(state, a);
    if (t !== null) samples.push({ a, t });
  }
  const roots: number[] = [];
  const bisect = (a0: number, a1: number, f0: number): number => {
    let loA = a0;
    let hiA = a1;
    let flo = f0;
    for (let i = 0; i < 40; i += 1) {
      const mid = (loA + hiA) / 2;
      const fm = torqueAtAngle(state, mid);
      if (fm === null) break;
      if (Math.abs(fm) < 1e-10) return mid;
      if (flo * fm <= 0) {
        hiA = mid;
      } else {
        loA = mid;
        flo = fm;
      }
    }
    return (loA + hiA) / 2;
  };
  for (let i = 0; i < samples.length - 1; i += 1) {
    const s0 = samples[i];
    const s1 = samples[i + 1];
    if (Math.abs(s0.t) < 1e-9) roots.push(s0.a);
    if (s0.t * s1.t < 0) roots.push(bisect(s0.a, s1.a, s0.t));
  }
  if (roots.length === 0) {
    // 当前角度本身已几乎平衡
    const cur = torqueAtAngle(state, state.frame.angleDeg);
    if (cur !== null && Math.abs(cur) <= TORQUE_TOL) return state.frame.angleDeg;
    return null;
  }
  const current = state.frame.angleDeg;
  roots.sort((a, b) => Math.abs(a - current) - Math.abs(b - current));
  return roots[0];
}

function buildLegReading(
  geo: LegGeometry,
  tension: number | null,
): LegReading {
  const engaged = geo.reach === 'taut';
  if (tension === null || !engaged) {
    return {
      ...geo,
      engaged,
      tension: engaged ? null : null,
      forceOnFrame: null,
      forceOnWall: null,
      verticalBurden: null,
      horizontalBurden: null,
    };
  }
  const forceOnFrame = { x: tension * geo.dir.x, y: tension * geo.dir.y };
  const forceOnWall = { x: -forceOnFrame.x, y: -forceOnFrame.y };
  return {
    ...geo,
    engaged,
    tension,
    forceOnFrame,
    forceOnWall,
    verticalBurden: forceOnWall.y,
    horizontalBurden: forceOnWall.x,
  };
}

/** 由完整案例状态派生全部分析读数（React 中 useMemo 调用）。 */
export function analyze(state: CaseState): Analysis {
  const mode: Mode = state.mode;
  const anchors = anchorWorlds(state.frame);
  const com = comWorld(state.frame);
  const supportMap = supportsForMode(state);
  const lengths = { L: legLength(state, 'L'), R: legLength(state, 'R') };

  const geoL = buildLegGeometry(anchors.L, supportMap.L, lengths.L, 'L');
  const geoR = buildLegGeometry(anchors.R, supportMap.R, lengths.R, 'R');

  const pose = solvePose(anchors, supportMap, com, state.frame.weight, lengths);

  const readings: Record<LegId, LegReading> = {
    L: buildLegReading(geoL, pose.TL),
    R: buildLegReading(geoR, pose.TR),
  };

  // 支点读数聚合
  const pivotDefs: Array<{ key: PivotReading['key']; label: string; pos: Vec; legs: LegId[] }> =
    mode === 'single'
      ? [{ key: 'single', label: '墙面支点 P（单点）', pos: state.supports.single, legs: ['L', 'R'] }]
      : [
          { key: 'left', label: '墙面支点 P₁（左）', pos: state.supports.left, legs: ['L'] },
          { key: 'right', label: '墙面支点 P₂（右）', pos: state.supports.right, legs: ['R'] },
        ];
  const pivots: PivotReading[] = pivotDefs.map((d) => {
    let vertical = 0;
    let horizontal = 0;
    for (const id of d.legs) {
      const r = readings[id];
      if (r.verticalBurden !== null) vertical += r.verticalBurden;
      if (r.horizontalBurden !== null) horizontal += r.horizontalBurden;
    }
    return { key: d.key, label: d.label, pos: d.pos, legs: d.legs, vertical, horizontal };
  });

  // 支点水平有效范围
  const rangeXs = pivotDefs.map((p) => p.pos.x);
  const rangeMinX = Math.min(...rangeXs);
  const rangeMaxX = Math.max(...rangeXs);
  const comInRange =
    com.x >= rangeMinX - RANGE_TOL && com.x <= rangeMaxX + RANGE_TOL;

  // 左右挂线交叉判定（弦的 proper 相交；单点共端点 P 不算交叉）
  const hit = segmentIntersection(geoL.anchor, geoL.support, geoR.anchor, geoR.support);
  const crossed = hit.proper;
  const crossPoint = crossed ? hit.point : null;

  const suggested = findBalanceAngle(state);
  const angleErrorDeg =
    suggested === null ? null : state.frame.angleDeg - suggested;

  const readingsValid = !crossed && comInRange;
  const reasons: string[] = [];

  if (crossed) {
    reasons.push('左右挂线发生交叉（左接线点连到了右侧支点或反之），当前平衡读数已作废。');
  }
  if (!comInRange) {
    reasons.push(
      `重心 G（x=${com.x.toFixed(1)}）落到支点有效范围 [${rangeMinX.toFixed(1)}, ${rangeMaxX.toFixed(1)}] 之外，旧的平衡读数不能继续使用。`,
    );
  }
  if (!readings.L.engaged) {
    reasons.push(`左段挂线：线长 ℓ=${geoL.length.toFixed(1)} < 跨距 d=${geoL.span.toFixed(1)}，还差 ${geoL.gap.toFixed(1)} u 才够到支点，该段尚未绷上、不受力。`);
  }
  if (!readings.R.engaged) {
    reasons.push(`右段挂线：线长 ℓ=${geoR.length.toFixed(1)} < 跨距 d=${geoR.span.toFixed(1)}，还差 ${geoR.gap.toFixed(1)} u 才够到支点，该段尚未绷上、不受力。`);
  }
  if (readingsValid && readings.L.engaged && readings.R.engaged) {
    if (pose.TL === null || pose.TR === null) {
      reasons.push('两绳方向退化（平行且不竖直 / 共线），无法构成唯一的两力平衡。');
    } else if (pose.TL < -T_NEG_EPS || pose.TR < -T_NEG_EPS) {
      reasons.push('联立解出负张力：挂线只能拉不能推，说明该姿态下框子无法停留。');
    } else if (Math.abs(pose.torque) > TORQUE_TOL) {
      reasons.push(
        `当前角度下关于重心的合力矩 M_G=${pose.torque.toFixed(2)} F·u ≠ 0，框子会继续转动；可点「重新找平」求平衡角。`,
      );
      if (suggested !== null) {
        reasons.push(`最近平衡角约为 ${suggested >= 0 ? '+' : ''}${suggested.toFixed(1)}°（当前 ${state.frame.angleDeg >= 0 ? '+' : ''}${state.frame.angleDeg.toFixed(1)}°）。`);
      }
    }
  } else if (readingsValid && (readings.L.engaged !== readings.R.engaged)) {
    reasons.push('只有一段挂线绷上：单段绳必须竖直且作用线通过重心才能平衡，当前姿态不满足。');
  }

  let verdict: Analysis['verdict'];
  if (!readingsValid) {
    verdict = 'invalid';
  } else if (!readings.L.engaged || !readings.R.engaged) {
    verdict = 'unbalanced';
  } else if (pose.TL === null || pose.TR === null) {
    verdict = 'unbalanced';
  } else if (pose.TL < -T_NEG_EPS || pose.TR < -T_NEG_EPS) {
    verdict = 'unbalanced';
  } else if (Math.abs(pose.torque) <= TORQUE_TOL) {
    verdict = 'balanced';
  } else if (angleErrorDeg !== null && Math.abs(angleErrorDeg) <= MARGINAL_ANGLE_DEG) {
    verdict = 'marginal';
  } else {
    verdict = 'unbalanced';
  }

  return {
    mode,
    legs: readings,
    pivots,
    com,
    rangeMinX,
    rangeMaxX,
    comInRange,
    crossed,
    crossPoint,
    tensions: { L: pose.TL, R: pose.TR },
    torque: pose.torque,
    angleErrorDeg,
    suggestedAngleDeg: suggested,
    verdict,
    reasons,
    readingsValid,
  };
}

/** 角度差归一化到 [-180,180]。 */
export function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}
