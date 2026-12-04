// 排料领域模型与纯几何函数
// 所有长度单位一致（默认厘米），不做单位换算。
//
// 切口约定（课堂规则）：
//  - 条子现成端点：免切口
//  - 不可用区边缘：需要切一刀把好段与不可用部分分开，刀口落在不可用区一侧，不占可用容量
//  - 段与段相邻：共享一个切口，切口宽度 kerf 占用两段之间的空档

export interface BlockedZone {
  id: string;
  start: number;
  end: number; // 不可用区间 [start, end)
}

export interface Strip {
  id: string;
  name: string;
  length: number;
  blocked: BlockedZone[];
}

export interface SegmentType {
  id: string;
  name: string;
  length: number;
  qty: number;
}

export interface Placement {
  id: string;
  stripId: string;
  typeId: string;
  start: number; // 段的净起点
  length: number;
  pinned: boolean;
}

/** 条子上一块不含不可用区间的连续区域 */
export interface Region {
  start: number;
  end: number;
}

export type Boundary =
  | 'strip-end' // 条子现成端点，免切
  | 'blocked' // 不可用区边缘，要切但刀口在不可用区一侧
  | 'segment'; // 相邻段，共享切口占 kerf

/** 相邻两段之间（或段与边界/缺口之间）的空档 */
export interface Gap {
  stripId: string;
  regionStart: number;
  regionEnd: number;
  start: number;
  end: number;
  left: Boundary;
  right: Boundary;
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36).slice(-4)}`;
}

const EPS = 1e-6;

/** 归一化不可用区间并求补集，得到可用区域列表 */
export function usableRegions(strip: Strip): Region[] {
  const zones = strip.blocked
    .filter((z) => z.end > z.start && z.start < strip.length && z.end > 0)
    .map((z) => ({ start: Math.max(0, z.start), end: Math.min(strip.length, z.end) }))
    .sort((a, b) => a.start - b.start);

  const merged: Region[] = [];
  for (const z of zones) {
    const last = merged[merged.length - 1];
    if (last && z.start <= last.end) {
      last.end = Math.max(last.end, z.end);
    } else {
      merged.push({ start: z.start, end: z.end });
    }
  }

  const regions: Region[] = [];
  let cursor = 0;
  for (const z of merged) {
    if (z.start > cursor + EPS) regions.push({ start: cursor, end: z.start });
    cursor = z.end;
  }
  if (cursor < strip.length - EPS) regions.push({ start: cursor, end: strip.length });
  return regions;
}

function edgeBoundary(pos: number, strip: Strip): Boundary {
  return pos <= EPS || pos >= strip.length - EPS ? 'strip-end' : 'blocked';
}

/** 计算一根条子上当前所有空档 */
export function computeGaps(strip: Strip, placements: Placement[]): Gap[] {
  const mine = placements
    .filter((p) => p.stripId === strip.id)
    .sort((a, b) => a.start - b.start);
  const regions = usableRegions(strip);
  const gaps: Gap[] = [];

  for (const region of regions) {
    const inside = mine.filter(
      (p) => p.start >= region.start - EPS && p.start + p.length <= region.end + EPS,
    );
    if (inside.length === 0) {
      gaps.push({
        stripId: strip.id,
        regionStart: region.start,
        regionEnd: region.end,
        start: region.start,
        end: region.end,
        left: edgeBoundary(region.start, strip),
        right: edgeBoundary(region.end, strip),
      });
      continue;
    }
    const first = inside[0];
    const last = inside[inside.length - 1];

    if (first.start > region.start + EPS) {
      gaps.push({
        stripId: strip.id,
        regionStart: region.start,
        regionEnd: region.end,
        start: region.start,
        end: first.start,
        left: edgeBoundary(region.start, strip),
        right: 'segment',
      });
    }
    for (let i = 0; i < inside.length - 1; i++) {
      const a = inside[i];
      const b = inside[i + 1];
      const gStart = a.start + a.length;
      const gEnd = b.start;
      if (gEnd > gStart + EPS) {
        gaps.push({
          stripId: strip.id,
          regionStart: region.start,
          regionEnd: region.end,
          start: gStart,
          end: gEnd,
          left: 'segment',
          right: 'segment',
        });
      }
    }
    if (last.start + last.length < region.end - EPS) {
      gaps.push({
        stripId: strip.id,
        regionStart: region.start,
        regionEnd: region.end,
        start: last.start + last.length,
        end: region.end,
        left: 'segment',
        right: edgeBoundary(region.end, strip),
      });
    }
  }
  return gaps;
}

export function allGaps(strips: Strip[], placements: Placement[]): Gap[] {
  return strips.flatMap((s) => computeGaps(s, placements));
}

/**
 * 贴指定侧摆放时，该空档能容纳的最大净料长度。
 * 端点/缺口边缘不占容量；相邻段一侧需要共享切口，取两种贴边中更优者。
 */
export function gapCapacity(gap: Gap, kerf: number): number {
  const width = gap.end - gap.start;
  const needLeft = gap.left === 'segment' ? kerf : 0;
  const needRight = gap.right === 'segment' ? kerf : 0;
  return Math.max(0, width - Math.min(needLeft, needRight));
}

/** 段能否放进该空档：贴左或贴右至少有一种摆法的净段完全落在空档内 */
export function fitsInGap(gap: Gap, segLen: number, kerf: number): boolean {
  for (const side of ['left', 'right'] as const) {
    const snap = snapInGap(gap, segLen, kerf, side);
    if (snap.start >= gap.start - EPS && snap.end <= gap.end + EPS) return true;
  }
  return false;
}

export interface SnappedPlacement {
  start: number;
  end: number;
  /** 需要下刀的位置标记；pos 为切口靠净段一侧的坐标，刀口向空档/不可用区延伸 kerf */
  cuts: { pos: number; label: 'left' | 'right'; kind: 'shared' | 'blocked' }[];
}

/**
 * 把一段料贴空档左边或右边摆放，返回净区间和需要下刀的位置。
 * 净段本身长度不变；段间切口宽度从空档扣除，不可用区侧切口不占容量。
 */
export function snapInGap(gap: Gap, segLen: number, kerf: number, side: 'left' | 'right'): SnappedPlacement {
  const cuts: { pos: number; label: 'left' | 'right'; kind: 'shared' | 'blocked' }[] = [];
  let start: number;
  let end: number;

  if (side === 'left') {
    // 贴左：左邻段才需要在左侧留共享切口；端点/缺口边缘直接起头
    start = gap.left === 'segment' ? gap.start + kerf : gap.start;
    end = start + segLen;
    if (gap.right === 'segment') {
      // 恰好顶到右邻段起点（无空隙）则免切，否则在段尾留共享切口
      if (end < gap.end - EPS) cuts.push({ pos: end, label: 'right', kind: 'shared' });
    } else if (gap.right === 'blocked') {
      // 分离刀整段落在缺口内；恰好铺满则由切割清单统一标注
      if (end < gap.end - EPS) cuts.push({ pos: gap.end, label: 'right', kind: 'blocked' });
    } else if (end < gap.end - EPS) {
      // 右边是条子端点但留了空隙：段尾切一刀，刀口在空隙里
      cuts.push({ pos: end, label: 'right', kind: 'shared' });
    }
  } else {
    // 贴右：右邻段才需要在右侧留共享切口；端点/缺口边缘直接收尾
    end = gap.right === 'segment' ? gap.end - kerf : gap.end;
    start = end - segLen;
    if (gap.left === 'segment') {
      // 恰好顶到左邻段末端则免切
      if (start > gap.start + EPS) cuts.push({ pos: start, label: 'left', kind: 'shared' });
    } else if (gap.left === 'blocked') {
      if (start > gap.start + EPS) cuts.push({ pos: gap.start - kerf, label: 'left', kind: 'blocked' });
    } else if (start > gap.start + EPS) {
      cuts.push({ pos: start, label: 'left', kind: 'shared' });
    }
  }
  return { start, end, cuts };
}

/** UI 层摆放一段料时需要的全部信息 */
export interface SnapCandidate {
  stripId: string;
  typeId: string;
  start: number;
  end: number;
  length: number;
  side: 'left' | 'right';
  cuts: SnappedPlacement['cuts'];
}

/** 给定指针位置，在所有可行贴边方向里选离指针近的；都放不下返回 null */
export function findSnap(
  gap: Gap,
  segLen: number,
  kerf: number,
  cursor: number,
): { side: 'left' | 'right'; snap: SnappedPlacement } | null {
  const options = (['left', 'right'] as const)
    .map((side) => ({ side, snap: snapInGap(gap, segLen, kerf, side) }))
    .filter(({ snap }) => snap.start >= gap.start - EPS && snap.end <= gap.end + EPS);
  if (options.length === 0) return null;
  options.sort((a, b) => {
    const da = Math.abs(cursor - (a.side === 'left' ? a.snap.start : a.snap.end));
    const db = Math.abs(cursor - (b.side === 'left' ? b.snap.start : b.snap.end));
    return da - db;
  });
  return options[0];
}

// ---------------- 切割清单 ----------------

export interface CutEntry {
  id: string; // 条子内编号，如 "S1-cut-1"
  stripId: string;
  ordinal: number;
  pos: number; // 切口靠净段一侧的坐标
  kerfTo: number; // 刀口延伸到的坐标（kerf=0 时与 pos 相同，退化为一条线）
  kind: 'shared' | 'blocked';
  leftPieceId?: string;
  rightPieceId?: string;
  note: string;
}

interface RawCut {
  pos: number;
  kerfTo: number;
  kind: 'shared' | 'blocked';
  leftPieceId?: string;
  rightPieceId?: string;
}

/** 为一根条子生成切割清单；kerf=0 时切口退化为一条线 */
export function buildCutList(strip: Strip, placements: Placement[], kerf: number): CutEntry[] {
  const mine = placements
    .filter((p) => p.stripId === strip.id)
    .sort((a, b) => a.start - b.start);
  if (mine.length === 0) return [];

  const regions = usableRegions(strip);
  const raws: RawCut[] = [];

  for (const region of regions) {
    const inside = mine
      .filter((p) => p.start >= region.start - EPS && p.start + p.length <= region.end + EPS)
      .sort((a, b) => a.start - b.start);
    if (inside.length === 0) continue;

    const first = inside[0];
    const last = inside[inside.length - 1];

    // 区域左缘
    if (edgeBoundary(region.start, strip) === 'blocked') {
      // 不可用区在左边：分离刀整段落在缺口内，pos 为靠段一侧（缺口右缘）
      raws.push({
        pos: region.start,
        kerfTo: region.start + kerf,
        kind: 'blocked',
        rightPieceId: first.id,
      });
    } else if (first.start > region.start + EPS) {
      // 左边是条子端点但留了空隙：在段头切一刀，刀口落在空隙里
      raws.push({
        pos: first.start,
        kerfTo: first.start + kerf,
        kind: 'shared',
        rightPieceId: first.id,
      });
    }
    // 段与段之间：共享切口，刀口占两段之间的空档
    for (let i = 0; i < inside.length - 1; i++) {
      const a = inside[i];
      const b = inside[i + 1];
      raws.push({
        pos: a.start + a.length,
        kerfTo: a.start + a.length + kerf,
        kind: 'shared',
        leftPieceId: a.id,
        rightPieceId: b.id,
      });
    }
    // 区域右缘
    const lastEnd = last.start + last.length;
    if (edgeBoundary(region.end, strip) === 'blocked') {
      // 不可用区在右边：分离刀整段落在缺口内，pos 为靠段一侧（缺口左缘）
      raws.push({
        pos: region.end - kerf,
        kerfTo: region.end,
        kind: 'blocked',
        leftPieceId: last.id,
      });
    } else if (lastEnd < region.end - EPS) {
      // 右边是条子端点但留了空隙：在段尾切一刀
      raws.push({
        pos: lastEnd,
        kerfTo: lastEnd + kerf,
        kind: 'shared',
        leftPieceId: last.id,
      });
    }
  }

  // 仅合并同位置的重复切口（防御性），不做跨位置合并
  const merged: RawCut[] = [];
  for (const c of raws.sort((a, b) => a.pos - b.pos)) {
    const prev = merged[merged.length - 1];
    if (prev && Math.abs(prev.pos - c.pos) <= EPS && Math.abs(prev.kerfTo - c.kerfTo) <= EPS) {
      prev.kind = 'shared';
      prev.leftPieceId = prev.leftPieceId ?? c.leftPieceId;
      prev.rightPieceId = prev.rightPieceId ?? c.rightPieceId;
    } else {
      merged.push({ ...c });
    }
  }

  return merged.map((c, i) => ({
    id: `${strip.id}-cut-${i + 1}`,
    stripId: strip.id,
    ordinal: i + 1,
    pos: c.pos,
    kerfTo: c.kerfTo,
    kind: c.kind,
    leftPieceId: c.leftPieceId,
    rightPieceId: c.rightPieceId,
    note: cutNote(c, kerf),
  }));
}

function cutNote(c: RawCut, kerf: number): string {
  if (c.kind === 'shared') {
    return `共享切口：下刀于 ${fmt(c.pos)}，刀口占 ${fmt(kerf)}（到 ${fmt(c.kerfTo)}），相邻两段只切这一刀`;
  }
  return `不可用区边缘分离刀：下刀于 ${fmt(c.pos)}，整段刀口（到 ${fmt(c.kerfTo)}）落在不可用区内，不占好段长度`;
}

export function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : Number(n.toFixed(3)).toString();
}

/** 结构变化（改长度/缺口）后，剔除越界或压到不可用区的摆放 */
export function sanitizePlacements(strips: Strip[], placements: Placement[]): Placement[] {
  return placements.filter((p) => {
    const strip = strips.find((s) => s.id === p.stripId);
    if (!strip || p.start < -EPS || p.start + p.length > strip.length + EPS) return false;
    return !strip.blocked.some((z) => p.start < z.end - EPS && p.start + p.length > z.start + EPS);
  });
}

/** 已摆放数量按段型统计 */
export function placedByType(placements: Placement[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of placements) out[p.typeId] = (out[p.typeId] ?? 0) + 1;
  return out;
}
