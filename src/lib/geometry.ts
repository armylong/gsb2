import type {
  AdjustmentResult,
  AdjustedSegment,
  AllocMethod,
  Point,
  ResolvedSegment,
  RouteModel,
  RouteRecord,
  SegmentRecord,
  Vec2,
} from '../types';

export const DEG = Math.PI / 180;
/** 小于该米数视为已合拢（浮点误差量级） */
export const CLOSURE_EPS = 1e-7;

export function normalizeBearing(deg: number): number {
  const v = deg % 360;
  return v < 0 ? v + 360 : v;
}

/** 两个方位之间的最短有向转角，结果落在 (-180, 180] */
export function shortestTurn(fromDeg: number, toDeg: number): number {
  let d = normalizeBearing(toDeg - fromDeg);
  if (d > 180) d -= 360;
  return d;
}

/** 方位角 + 距离 → 位移（0°=北，顺时针） */
export function displacementFromBearing(bearingDeg: number, length: number): Vec2 {
  const r = bearingDeg * DEG;
  return { dx: length * Math.sin(r), dy: length * Math.cos(r) };
}

export function lengthOf(v: Vec2): number {
  return Math.hypot(v.dx, v.dy);
}

/** 位移向量 → 归一化方位角 */
export function bearingOf(v: Vec2): number {
  return normalizeBearing(Math.atan2(v.dx, v.dy) / DEG);
}

export function addPoint(p: Point, v: Vec2): Point {
  return { x: p.x + v.dx, y: p.y + v.dy };
}

export function subPoint(a: Point, b: Point): Vec2 {
  return { dx: a.x - b.x, dy: a.y - b.y };
}

export function distPoints(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** 把输入框文本解析成 number | null（空串 / 非数字 → null） */
export function parseNumberInput(text: string): number | null {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** 保留指定小数位的数字格式化（表格对齐用） */
export function fmt(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const rounded = Number(n.toFixed(digits));
  // 避免 -0.00
  return (Object.is(rounded, -0) ? 0 : rounded).toFixed(digits);
}

/** 带符号格式化，如 +0.75 / -0.32 */
export function fmtSigned(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const s = fmt(Math.abs(n), digits);
  if (Math.abs(n) < 0.5 * 10 ** -digits) return s; // 舍入后为 0 不带号
  return n > 0 ? `+${s}` : `-${s}`;
}

/** 方位角的中文罗盘读法，如 315 → “北偏西 45°” */
export function compassText(bearingDeg: number | null): string {
  if (bearingDeg === null || !Number.isFinite(bearingDeg)) return '方向未定';
  const b = normalizeBearing(bearingDeg);
  const dirs = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  const sector = Math.round(b / 45) % 8;
  const base = dirs[sector];
  // 相对最近正方向的偏角
  const nearest = sector * 45;
  let off = b - nearest;
  if (off > 180) off -= 360;
  if (off < -180) off += 360;
  if (Math.abs(off) < 0.05) return base;
  // 北/南基准时说“北偏东/西”；东/西基准时说“东偏北/南”等
  const primary = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'][sector];
  if (primary === '北' || primary === '南') {
    return `${primary}${off > 0 ? '偏东' : '偏西'} ${Math.abs(off).toFixed(1)}°`;
  }
  if (primary === '东' || primary === '西') {
    return `${primary}${off > 0 ? '偏南' : '偏北'} ${Math.abs(off).toFixed(1)}°`;
  }
  return `${base}（方位 ${b.toFixed(1)}°）`;
}

/**
 * 解析整条记录，得到每段的朝向链、位移与可定位顶点。
 * 关键规则：
 *  - relative 段的累计朝向 = 上一段“未归一化累计值” + 本段输入，
 *    因此 270+90=360、90-270=-180 这类跨圈值会被保留下来可读；
 *  - 任一段朝向或长度缺失/无效，链条在该段之前截断，
 *    其后段只保留各自可独立算出的位移信息，不产生地图位置。
 */
export function computeRoute(route: RouteRecord): RouteModel {
  const resolved = route.segments.map((seg, i) => resolveSegment(route, seg, i, route.segments));

  const vertices: (Point | null)[] = [route.origin];
  let cursor: Point = route.origin;
  let knownPrefixCount = 0;
  let firstIncompleteIndex: number | null = null;
  const measuredSum: Vec2 = { dx: 0, dy: 0 };
  let totalRecordedLength = 0;

  for (const r of resolved) {
    if (r.complete && r.displacement && vertices[r.index] !== null) {
      const start = cursor;
      const end = addPoint(start, r.displacement);
      r.start = start;
      r.end = end;
      vertices.push(end);
      cursor = end;
      knownPrefixCount += 1;
      measuredSum.dx += r.displacement.dx;
      measuredSum.dy += r.displacement.dy;
      if (r.length !== null) totalRecordedLength += r.length;
    } else {
      vertices.push(null);
      if (firstIncompleteIndex === null) firstIncompleteIndex = r.index;
      // 链条截断：后续段的位置一律不可定位
      break;
    }
  }
  // 若所有段都完整，循环正常结束；否则补齐剩余 null 顶点
  while (vertices.length <= route.segments.length) vertices.push(null);

  const endpoint = knownPrefixCount > 0 ? cursor : null;
  const requiredNet: Vec2 = subPoint(route.target, route.origin);
  const residual: Vec2 | null = endpoint ? subPoint(route.target, endpoint) : null;
  const residualMagnitude = residual ? lengthOf(residual) : null;
  const residualBearing = residual && residualMagnitude! > CLOSURE_EPS ? bearingOf(residual) : null;
  const endpointRelativeTarget = endpoint ? subPoint(endpoint, route.target) : null;

  return {
    routeId: route.id,
    resolved,
    vertices,
    knownPrefixCount,
    firstIncompleteIndex,
    endpoint,
    measuredSum,
    requiredNet,
    residual,
    residualMagnitude,
    residualBearing,
    endpointRelativeTarget,
    totalRecordedLength,
    allComplete: firstIncompleteIndex === null && route.segments.length > 0,
  };
}

function resolveSegment(
  route: RouteRecord,
  seg: SegmentRecord,
  index: number,
  all: SegmentRecord[],
): ResolvedSegment {
  const missing: ResolvedSegment['missing'] = [];

  // ---- 朝向链 ----
  let cumulativeBearing: number | null = null;
  if (!isFiniteNumber(seg.angleInput)) {
    missing.push('angle');
  } else if (seg.angleMode === 'absolute') {
    // 直接给方位角：记录值本身就是累计值（允许 360、720 等越界写法）
    cumulativeBearing = seg.angleInput;
  } else {
    // 相对角：基准 = 上一段的“未归一化累计方位”（首段用路线初始朝向）
    const base =
      index === 0
        ? route.initialBearing
        : resolveAngleOnly(route, all[index - 1], index - 1, all);
    if (base === null) {
      // 上游朝向缺失，本段的累计朝向也无法确定
      missing.push('angle');
    } else {
      cumulativeBearing = base + seg.angleInput;
    }
  }

  const bearing = cumulativeBearing === null ? null : normalizeBearing(cumulativeBearing);
  const wrapTurns =
    cumulativeBearing === null || bearing === null
      ? 0
      : Math.round((cumulativeBearing - bearing) / 360);

  // ---- 距离 = 步数 × 步长 ----
  let length: number | null = null;
  if (!isFiniteNumber(seg.steps) || seg.steps < 0) missing.push('steps');
  if (!isFiniteNumber(seg.pace) || seg.pace <= 0) missing.push('pace');
  if (missing.length === 0) {
    length = seg.steps! * seg.pace!;
    if (!Number.isFinite(length)) missing.push('invalid');
  }

  const angleOk = bearing !== null;
  const complete = angleOk && length !== null && missing.length === 0;
  const displacement = complete && bearing !== null && length !== null
    ? displacementFromBearing(bearing, length)
    : null;

  return {
    id: seg.id,
    index,
    name: seg.name,
    angleMode: seg.angleMode,
    angleInput: isFiniteNumber(seg.angleInput) ? seg.angleInput : null,
    cumulativeBearing,
    bearing,
    wrapTurns,
    length,
    displacement,
    start: null,
    end: null,
    complete,
    missing,
  };
}

/** 只解析朝向累计值（供 relative 链回溯；允许缓存简单实现） */
function resolveAngleOnly(
  route: RouteRecord,
  seg: SegmentRecord,
  index: number,
  all: SegmentRecord[],
): number | null {
  if (!isFiniteNumber(seg.angleInput)) return null;
  if (seg.angleMode === 'absolute') return seg.angleInput;
  if (index === 0) return route.initialBearing + seg.angleInput;
  const prevBase = resolveAngleOnly(route, all[index - 1], index - 1, all);
  if (prevBase === null) return null;
  return prevBase + seg.angleInput;
}

/**
 * 两种课堂合拢分配：
 *  - equal：剩余闭合差向量 e 平均分给每个可改段，c_i = e / n
 *  - length：按可改段长度比例，c_i = e · L_i / ΣL
 * 锁定段 c = 0、位移保持原值。分配以“位移向量”为单位，
 * 因而所有可改段校正之和恰好等于 e，修正后终点 = 指定闭合点。
 */
export function computeAdjustment(
  model: RouteModel,
  segments: SegmentRecord[],
  method: AllocMethod,
): AdjustmentResult {
  const n = segments.length;
  const residual = model.residual ?? { dx: 0, dy: 0 };
  const residualMagnitude = model.residualMagnitude ?? lengthOf(residual);

  const base: AdjustmentResult = {
    method,
    feasible: false,
    blockReason: null,
    residual,
    residualMagnitude,
    segments: [],
    vertices: [],
    endpoint: model.endpoint ?? routeOriginFallback(model),
    remaining: residual,
    remainingMagnitude: residualMagnitude,
    editableCount: 0,
    editableLengthTotal: 0,
  };

  if (!model.allComplete) {
    const idx = model.firstIncompleteIndex;
    const seg = idx !== null ? segments[idx] : undefined;
    base.blockReason =
      `第 ${(idx ?? 0) + 1} 段${seg ? `「${seg.name}」` : ''}记录未录全` +
      '（朝向 / 步数 / 步长有缺项），闭合差尚不能完整计算。请先补全手记，或在表中清空某项观察缺录时的截断表现。';
    return fillLockedOnly(base, model, segments);
  }

  const editable = segments.filter((s) => !s.locked);
  const lockedCount = n - editable.length;
  base.editableCount = editable.length;
  const editableLengthTotal = editable.reduce((sum, s) => sum + (s.steps! * s.pace!), 0);
  base.editableLengthTotal = editableLengthTotal;

  if (editable.length === 0) {
    base.blockReason =
      n > 0 && lockedCount === n
        ? `全部 ${n} 段都已锁定，锁定位移之和无法改变；当前仍差 ${fmt(residualMagnitude)} m` +
          `（${compassText(model.residualBearing)}）。这不是计算错误：锁定保护了这些段的手记位移。` +
          '请解锁至少一段，或切换分配方式后再试；原始手记始终保留。'
        : '没有可调整的段。';
    return fillLockedOnly(base, model, segments);
  }

  let weights: number[];
  if (method === 'equal') {
    weights = segments.map((s) => (s.locked ? 0 : 1));
  } else {
    if (editableLengthTotal <= CLOSURE_EPS) {
      // 比例法遇到可改段长度全为 0 的退化情况，退回平均分配并在原因中说明
      weights = segments.map((s) => (s.locked ? 0 : 1));
    } else {
      weights = segments.map((s) => (s.locked ? 0 : s.steps! * s.pace!));
    }
  }
  const weightSum = weights.reduce((a, b) => a + b, 0);

  const adjustedSegs: AdjustedSegment[] = segments.map((seg, i) => {
    const rs = model.resolved[i];
    const original = rs.displacement ?? { dx: 0, dy: 0 };
    const editableFlag = !seg.locked;
    const w = weights[i];
    const correction: Vec2 = editableFlag && weightSum > 0
      ? { dx: (residual.dx * w) / weightSum, dy: (residual.dy * w) / weightSum }
      : { dx: 0, dy: 0 };
    const adjusted: Vec2 = { dx: original.dx + correction.dx, dy: original.dy + correction.dy };
    const originalLength = rs.length ?? lengthOf(original);
    const adjustedLength = lengthOf(adjusted);
    const originalBearing = rs.bearing ?? bearingOf(original);
    const adjustedBearing = bearingOf(adjusted);
    return {
      id: seg.id,
      index: i,
      name: seg.name,
      locked: seg.locked,
      editable: editableFlag,
      original,
      weight: w,
      correction,
      adjusted,
      originalLength,
      adjustedLength,
      originalBearing,
      adjustedBearing,
      lengthDelta: adjustedLength - originalLength,
      bearingDelta: shortestTurn(originalBearing, adjustedBearing),
    };
  });

  // 重算修正后顶点
  const vertices: Point[] = [model.vertices[0] ?? { x: 0, y: 0 }];
  let cursor = vertices[0];
  for (const as of adjustedSegs) {
    cursor = addPoint(cursor, as.adjusted);
    vertices.push(cursor);
  }
  const endpoint = cursor;
  const correctedSum: Vec2 = adjustedSegs.reduce(
    (acc, s) => ({ dx: acc.dx + s.adjusted.dx, dy: acc.dy + s.adjusted.dy }),
    { dx: 0, dy: 0 },
  );
  const remaining: Vec2 = {
    dx: model.requiredNet.dx - correctedSum.dx,
    dy: model.requiredNet.dy - correctedSum.dy,
  };

  base.feasible = true;
  base.blockReason = null;
  base.segments = adjustedSegs;
  base.vertices = vertices;
  base.endpoint = endpoint;
  base.remaining = remaining;
  base.remainingMagnitude = lengthOf(remaining);
  return base;
}

/** 不可执行分配时：所有段按原位移展示（锁定态下试调路径与手记重合） */
function fillLockedOnly(
  base: AdjustmentResult,
  model: RouteModel,
  segments: SegmentRecord[],
): AdjustmentResult {
  const vertices: Point[] = [model.vertices[0] ?? { x: 0, y: 0 }];
  let cursor = vertices[0];
  const segs: AdjustedSegment[] = segments.map((seg, i) => {
    const rs = model.resolved[i];
    const original = rs.displacement ?? { dx: 0, dy: 0 };
    cursor = addPoint(cursor, original);
    vertices.push(cursor);
    const originalLength = rs.length ?? lengthOf(original);
    const originalBearing = rs.bearing ?? bearingOf(original);
    return {
      id: seg.id,
      index: i,
      name: seg.name,
      locked: seg.locked,
      editable: false,
      original,
      weight: 0,
      correction: { dx: 0, dy: 0 },
      adjusted: original,
      originalLength,
      adjustedLength: originalLength,
      originalBearing,
      adjustedBearing: originalBearing,
      lengthDelta: 0,
      bearingDelta: 0,
    };
  });
  base.segments = segs;
  base.vertices = vertices;
  base.endpoint = cursor;
  return base;
}

function routeOriginFallback(model: RouteModel): Point {
  return model.vertices[0] ?? { x: 0, y: 0 };
}
