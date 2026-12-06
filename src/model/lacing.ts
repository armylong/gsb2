// 平面鞋带穿法核心模型 —— 纯数据与纯函数，不依赖 React，方便单测。
// 约定:
//  - 列 A/B 是抽象列。右脚视角下 A 在左、B 在右; 左脚是镜像, 屏幕上左右对调。
//  - dir='up'   线端从鞋舌一侧(孔下方)向上穿出, 露在鞋面上方;
//    dir='down' 线端从鞋面一侧(孔上方)向下穿入, 落到鞋舌下。
//  - side='top' 该段走线在鞋面上方; side='under' 贴鞋舌下(平面图用虚线)。

export type Column = 'A' | 'B';
export type Foot = 'R' | 'L';
export type Direction = 'up' | 'down';
export type Side = 'top' | 'under';

export interface HoleId {
  col: Column;
  row: number; // 0 = 最靠近鞋头的一排
}

export interface Anchor {
  endId: Column;
  hole: HoleId;
  dir: Direction;
}

export interface Pass {
  id: string;
  endId: Column;
  from: HoleId;
  to: HoleId;
  dir: Direction;
}

export interface Lacing {
  rows: number;
  anchorRow: number;
  anchorDir: Direction;
  anchors: Anchor[];
  passes: Pass[];
  /** crossingKey -> 压在上方的线端, 可由用户手动调换 */
  crossingOver: Record<string, Column>;
}

export interface Segment {
  id: string;
  endId: Column;
  from: HoleId;
  to: HoleId;
  side: Side;
  kind: 'anchor' | 'pass';
  refId: string;
  /** 该段终点处的进出方向(锚点段看锚点方向) */
  dir: Direction;
}

export interface Crossing {
  key: string;
  a: Segment;
  b: Segment;
  over: Column; // 压在上面的线端
  x: number; // 抽象网格坐标, 供绘图
  y: number;
}

export const otherCol = (c: Column): Column => (c === 'A' ? 'B' : 'A');
export const holeKey = (h: HoleId): string => `${h.col}${h.row}`;
export const sameHole = (a: HoleId, b: HoleId): boolean =>
  a.col === b.col && a.row === b.row;

export function makeLacing(
  rows: number,
  anchorRow: number,
  anchorDir: Direction,
  passes: Array<Omit<Pass, 'id'>>,
): Lacing {
  const anchors: Anchor[] = (['A', 'B'] as Column[]).map((col) => ({
    endId: col,
    hole: { col, row: anchorRow },
    dir: anchorDir,
  }));
  return {
    rows,
    anchorRow,
    anchorDir,
    anchors,
    passes: passes.map((p, i) => ({ ...p, id: `p${i + 1}` })),
    crossingOver: {},
  };
}

export function visibleLacing(lacing: Lacing, cursor: number): Lacing {
  return { ...lacing, passes: lacing.passes.slice(0, cursor) };
}

/** 已被占用的孔(锚点 + 前 prefix 个穿孔) */
export function usedHoles(lacing: Lacing, prefix = lacing.passes.length): Set<string> {
  const used = new Set<string>();
  for (const a of lacing.anchors) used.add(holeKey(a.hole));
  for (const p of lacing.passes.slice(0, prefix)) used.add(holeKey(p.to));
  return used;
}

/**
 * 把穿法展开成按顺序的线段。同一线端相邻两段若在同一侧,
 * 说明中间那个孔的进出方向绕反了(没换到鞋的另一侧), 给出练习提示。
 */
export function buildSegments(lacing: Lacing): Segment[] {
  const segments: Segment[] = [];
  const location = new Map<Column, HoleId>();

  for (const anchor of lacing.anchors) {
    location.set(anchor.endId, anchor.hole);
    const side: Side = anchor.dir === 'up' ? 'top' : 'under';
    segments.push({
      id: `a:${anchor.endId}`,
      refId: anchor.endId,
      kind: 'anchor',
      endId: anchor.endId,
      from: anchor.hole,
      to: anchor.hole,
      side,
      dir: anchor.dir,
    });
  }

  for (const pass of lacing.passes) {
    const from = location.get(pass.endId) ?? pass.from;
    const side: Side = pass.dir === 'up' ? 'top' : 'under';
    segments.push({
      id: `p:${pass.id}`,
      refId: pass.id,
      kind: 'pass',
      endId: pass.endId,
      from,
      to: pass.to,
      side,
      dir: pass.dir,
    });
    location.set(pass.endId, pass.to);
  }
  return segments;
}

/**
 * 绕反检测: 以每个线端锚点所在侧为基准, 该端后续线段本应在鞋的两侧严格交替
 * (从鞋面上方穿过就要在鞋舌下回来)。一旦某段与上一段同侧, 即为绕反。
 * 交叉式俯视时连续上方走线是正常的, 因此只对“练习/翻转”这类要求交替的穿法调用。
 */
export function alternationWarnings(lacing: Lacing): Map<string, string> {
  const map = new Map<string, string>();
  const prevSide = new Map<Column, Side>();
  for (const anchor of lacing.anchors) {
    prevSide.set(anchor.endId, anchor.dir === 'up' ? 'top' : 'under');
  }
  for (const pass of lacing.passes) {
    const side: Side = pass.dir === 'up' ? 'top' : 'under';
    if (prevSide.get(pass.endId) === side) {
      map.set(
        pass.id,
        `${pass.endId} 端在第 ${pass.to.row + 1} 排孔连续两段都在${
          side === 'top' ? '鞋面上方' : '鞋舌下'
        }，进出方向可能绕反了`,
      );
    }
    prevSide.set(pass.endId, side);
  }
  return map;
}

/**
 * 通用提示: 交替型穿法(直排式等)用 alternationWarnings;
 * 对连续上方走线的交叉式, 改为检测“某段突然掉到鞋舌下”这类缺口。
 */
export function segmentWarnings(lacing: Lacing): Map<string, string> {
  const warnings = alternationWarnings(lacing);
  // 交叉式基准: 锚点 up 且全部穿孔都应在上方; 出现 down 段即绕反缺口
  const allTop = lacing.anchorDir === 'up';
  if (allTop) {
    warnings.clear();
    for (const pass of lacing.passes) {
      if (pass.dir === 'down') {
        warnings.set(
          pass.id,
          `${pass.endId} 端在第 ${pass.to.row + 1} 排孔本应从孔下向上穿出，却从上方穿入，相邻 X 出现缺口`,
        );
      }
    }
  }
  return warnings;
}

/** 只保留鞋面上方、且真正斜跨两列的线段(同列直段不参与交叉) */
function topDiagonals(segments: Segment[]): Segment[] {
  return segments.filter(
    (s) => s.kind === 'pass' && s.side === 'top' && s.from.col !== s.to.col,
  );
}

function crossingSignature(a: Segment, b: Segment): string {
  return [holeKey(a.from), holeKey(a.to), holeKey(b.from), holeKey(b.to)].sort().join('|');
}

function intersectAt(a: Segment, b: Segment): { x: number; y: number } | null {
  const ax = a.from.col === 'A' ? 0 : 1;
  const ay = a.from.row;
  const bx = a.to.col === 'A' ? 0 : 1;
  const by = a.to.row;
  const cx = b.from.col === 'A' ? 0 : 1;
  const cy = b.from.row;
  const dx = b.to.col === 'A' ? 0 : 1;
  const dy = b.to.row;
  const denom = (ax - bx) * (cy - dy) - (ay - by) * (cx - dx);
  if (denom === 0) return null;
  const t = ((ax - cx) * (cy - dy) - (ay - cy) * (cx - dx)) / denom;
  const u = -((ax - bx) * (ay - cy) - (ay - by) * (ax - cx)) / denom;
  if (t <= 0 || t >= 1 || u <= 0 || u >= 1) return null;
  return { x: ax + t * (bx - ax), y: ay + t * (by - ay) };
}

/** 识别鞋面上方线段之间的交叉, over 取手动覆盖, 否则默认后穿的线端压住先穿的。 */
export function findCrossings(lacing: Lacing): Crossing[] {
  const segs = topDiagonals(buildSegments(lacing));
  const result: Crossing[] = [];
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const a = segs[i];
      const b = segs[j];
      const shared =
        sameHole(a.from, b.from) ||
        sameHole(a.from, b.to) ||
        sameHole(a.to, b.from) ||
        sameHole(a.to, b.to);
      if (shared) continue;
      const pt = intersectAt(a, b);
      if (!pt) continue;
      const key = crossingSignature(a, b);
      const over = lacing.crossingOver[key] ?? b.endId;
      result.push({ key, a, b, over, x: pt.x, y: pt.y });
    }
  }
  return result;
}

export function withCrossingOver(lacing: Lacing, key: string, over: Column): Lacing {
  return { ...lacing, crossingOver: { ...lacing.crossingOver, [key]: over } };
}

export function flipPassDirection(lacing: Lacing, index: number): Lacing {
  const passes = lacing.passes.map((p, i) =>
    i === index ? { ...p, dir: (p.dir === 'up' ? 'down' : 'up') as Direction } : p,
  );
  return { ...lacing, passes };
}

// ---------------- 插入 / 移除与影响分析 ----------------

export interface Repair {
  passId: string;
  newFrom: HoleId;
  note: string;
}

export interface RebuildResult {
  lacing: Lacing;
  repairs: Repair[];
  errors: string[];
}

/** 按线端顺序重排校验: 修正断开的起点、检查孔位重复。 */
function rebuild(lacing: Lacing): RebuildResult {
  const repairs: Repair[] = [];
  const errors: string[] = [];
  const location = new Map<Column, HoleId>();
  for (const a of lacing.anchors) location.set(a.endId, a.hole);
  const used = new Set<string>(lacing.anchors.map((a) => holeKey(a.hole)));
  const passes: Pass[] = [];

  for (const pass of lacing.passes) {
    const expected = location.get(pass.endId);
    let from = pass.from;
    if (expected && !sameHole(expected, from)) {
      repairs.push({
        passId: pass.id,
        newFrom: expected,
        note: `${pass.id} 的起点自动改到 ${holeKey(expected)}（该线端当前所在孔）`,
      });
      from = expected;
    }
    const toKey = holeKey(pass.to);
    if (used.has(toKey)) {
      errors.push(`${pass.id} 的目标孔 ${toKey} 已被占用，每个孔只能穿一次`);
    }
    used.add(toKey);
    if (pass.to.row < 0 || pass.to.row >= lacing.rows) {
      errors.push(`${pass.id} 的目标孔 ${toKey} 超出鞋面范围`);
    }
    passes.push({ ...pass, from });
    location.set(pass.endId, pass.to);
  }
  return { lacing: { ...lacing, passes }, repairs, errors };
}

export interface EditImpact {
  next: Lacing;
  removed: Crossing[];
  added: Crossing[];
  kept: Crossing[];
  repairs: Repair[];
  errors: string[];
}

/** 待确认的改动: 先预览影响, 用户确认后才真正落到穿法上 */
export type PendingEdit =
  | { kind: 'insert'; index: number; draft: { endId: Column; from: HoleId; to: HoleId; dir: Direction } }
  | { kind: 'remove'; index: number }
  | { kind: 'flip'; index: number };

function diffCrossings(before: Lacing, after: Lacing): Omit<EditImpact, 'next' | 'repairs' | 'errors'> {
  const oldMap = new Map(findCrossings(before).map((c) => [c.key, c]));
  const fresh = findCrossings(after);
  const newMap = new Map(fresh.map((c) => [c.key, c]));
  const kept: Crossing[] = [];
  const added: Crossing[] = [];
  for (const c of fresh) {
    if (oldMap.has(c.key)) {
      const old = oldMap.get(c.key)!;
      kept.push({ ...c, over: before.crossingOver[c.key] ?? old.over });
    } else {
      added.push(c);
    }
  }
  const removed = [...oldMap.values()].filter((c) => !newMap.has(c.key));
  return { removed, added, kept };
}

function nextPassId(lacing: Lacing): string {
  let max = 0;
  for (const p of lacing.passes) {
    const n = Number(p.id.replace(/^p/, ''));
    if (Number.isFinite(n)) max = Math.max(max, n);
  }
  return `p${max + 1}`;
}

export function simulateInsert(
  lacing: Lacing,
  index: number,
  draft: { endId: Column; from: HoleId; to: HoleId; dir: Direction },
): EditImpact {
  const pass: Pass = { ...draft, id: nextPassId(lacing) };
  const passes = [...lacing.passes];
  passes.splice(Math.max(0, Math.min(index, passes.length)), 0, pass);
  const rebuilt = rebuild({ ...lacing, passes });
  const diff = diffCrossings(lacing, rebuilt.lacing);
  return { next: rebuilt.lacing, ...diff, repairs: rebuilt.repairs, errors: rebuilt.errors };
}

export function simulateRemove(lacing: Lacing, index: number): EditImpact {
  const passes = lacing.passes.filter((_, i) => i !== index);
  const rebuilt = rebuild({ ...lacing, passes });
  const diff = diffCrossings(lacing, rebuilt.lacing);
  return { next: rebuilt.lacing, ...diff, repairs: rebuilt.repairs, errors: rebuilt.errors };
}

export function simulateFlipDirection(lacing: Lacing, index: number): EditImpact {
  const passes = lacing.passes.map((p, i) =>
    i === index ? { ...p, dir: (p.dir === 'up' ? 'down' : 'up') as Direction } : p,
  );
  const rebuilt = rebuild({ ...lacing, passes });
  const diff = diffCrossings(lacing, rebuilt.lacing);
  return { next: rebuilt.lacing, ...diff, repairs: rebuilt.repairs, errors: rebuilt.errors };
}

// ---------------- 镜像与几何 ----------------

/** 抽象列在指定脚视角下的屏幕列下标(0 左, 1 右)。左脚 = 右脚镜像。 */
export function screenCol(col: Column, foot: Foot): 0 | 1 {
  if (foot === 'R') return col === 'A' ? 0 : 1;
  return col === 'A' ? 1 : 0;
}

export function endScreenSide(endId: Column, foot: Foot): '左' | '右' {
  return screenCol(endId, foot) === 0 ? '左' : '右';
}

export function colScreenLabel(col: Column, foot: Foot): string {
  return `${col} 列（本视角${screenCol(col, foot) === 0 ? '左' : '右'}孔）`;
}

// ---------------- 文字说明 ----------------

export function dirText(dir: Direction): string {
  return dir === 'up' ? '从孔下方向上穿出' : '从孔上方向下穿入';
}

export function sideText(side: Side): string {
  return side === 'top' ? '鞋面上方走线' : '贴鞋舌下走线';
}

export function describeAnchor(a: Anchor): string {
  return `${a.endId} 端先固定在第 ${a.hole.row + 1} 排 ${a.endId} 列孔，${dirText(a.dir)}`;
}

export function describePass(p: Pass): string {
  const side: Side = p.dir === 'up' ? 'top' : 'under';
  return `${p.endId} 端从 ${holeKey(p.from)} 孔跨到第 ${p.to.row + 1} 排 ${p.to.col} 列孔，${dirText(
    p.dir,
  )}（${sideText(side)}）`;
}

// ---------------- 内置例子 ----------------

/**
 * 直排式(横杠)穿法: 鞋面上方以同排横跨的水平段为主, 换排走鞋舌下, 交叉很少。
 * 用确定性构造保证: 每个孔恰好穿一次、同一线端上下方向严格交替。
 * 序列按「线端沿孔位链交替上下」展开, up 段里同排横跨的即为可见横杠。
 */
export function straightPreset(rows = 6): Lacing {
  const passes: Array<Omit<Pass, 'id'>> = [];
  const pos: Record<Column, HoleId> = {
    A: { col: 'A', row: 0 },
    B: { col: 'B', row: 0 },
  };
  const side: Record<Column, Side> = { A: 'under', B: 'under' };
  const used = new Set<string>(['A0', 'B0']);
  // 轮流从两端取动作; 优先上方同排横杠, 其次鞋舌竖段, 保证不重复用孔
  while (used.size < rows * 2) {
    for (const endId of ['A', 'B'] as Column[]) {
      const cur = pos[endId];
      const nextSide: Side = side[endId] === 'top' ? 'under' : 'top';
      let target: HoleId | null = null;
      if (nextSide === 'top') {
        const bar: HoleId = { col: otherCol(cur.col), row: cur.row };
        if (!used.has(holeKey(bar))) target = bar;
      }
      if (!target) {
        const vert: HoleId = { col: cur.col, row: cur.row + 1 };
        if (vert.row < rows && !used.has(holeKey(vert))) target = vert;
      }
      if (!target) {
        const diag: HoleId = { col: otherCol(cur.col), row: cur.row + 1 };
        if (diag.row < rows && !used.has(holeKey(diag))) target = diag;
      }
      if (!target) continue;
      const dir: Direction = nextSide === 'top' ? 'up' : 'down';
      passes.push({ endId, from: { ...cur }, to: target, dir });
      used.add(holeKey(target));
      pos[endId] = { ...target };
      side[endId] = nextSide;
    }
  }
  return makeLacing(rows, 0, 'down', passes);
}

/**
 * 交叉式(X 形)穿法: 每一步都斜跨两列且走鞋面上方, 相邻排形成连续 X, 交叉较多。
 * 每端在两列间折返; 所有上方斜段在交叉处互相压线, 这是真实 X 穿法的俯视效果。
 */
export function crissPreset(rows = 6): Lacing {
  const passes: Array<Omit<Pass, 'id'>> = [];
  for (let r = 1; r < rows; r++) {
    // 两段都在鞋面上方斜跨, 形成本排 X
    const dir: Direction = 'up';
    const aFromCol: Column = r % 2 === 1 ? 'A' : 'B';
    const aToCol: Column = r % 2 === 1 ? 'B' : 'A';
    passes.push({
      endId: 'A',
      from: { col: aFromCol, row: r - 1 },
      to: { col: aToCol, row: r },
      dir,
    });
    passes.push({
      endId: 'B',
      from: { col: aToCol, row: r - 1 },
      to: { col: aFromCol, row: r },
      dir,
    });
  }
  return makeLacing(rows, 0, 'up', passes);
}

/**
 * 练习: 交叉式中故意把一处进出方向绕反。
 * 正常时上方斜段连续; 翻转其中一段后它落到鞋舌下(虚线), 相邻 X 出现缺口并给出提示。
 */
export function wrongWayPreset(rows = 6): Lacing {
  const base = crissPreset(rows);
  const flipIndex = base.passes.findIndex((p) => p.endId === 'A' && p.to.row === 2);
  return flipPassDirection(base, flipIndex);
}
