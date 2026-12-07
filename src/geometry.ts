import type { Piece, PlaqueType, Rect, Rotation, Sheet, Side, SideGap, PieceIssue } from './types';

export const ROTATIONS: Rotation[] = [0, 90, 180, 270];

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/** 两块轴对齐矩形是否相交（允许边贴合：相交面积为 0 不算） */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function rectContainsRect(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x - 1e-9 &&
    inner.y >= outer.y - 1e-9 &&
    inner.x + inner.w <= outer.x + outer.w + 1e-9 &&
    inner.y + inner.h <= outer.y + outer.h + 1e-9
  );
}

/** 牌子旋转后的包围盒尺寸 */
export function pieceBoxSize(t: PlaqueType, rotation: Rotation): { w: number; h: number } {
  const swapped = rotation === 90 || rotation === 270;
  return swapped ? { w: t.h, h: t.w } : { w: t.w, h: t.h };
}

export function pieceRect(p: Piece, t: PlaqueType): Rect {
  const { w, h } = pieceBoxSize(t, p.rotation);
  return { x: p.x, y: p.y, w, h };
}

/** 水平/竖直方向的投影重叠长度 */
function overlap1D(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

const SIDE_LABEL: Record<Side, string> = {
  left: '左边',
  right: '右边',
  top: '上边',
  bottom: '下边',
};

/**
 * 校验一块牌子在指定板上的放置是否合格。
 * ignoreId：拖动时忽略自身。
 */
export function validatePiece(
  sheet: Sheet,
  rect: Rect,
  pieces: Piece[],
  types: PlaqueType[],
  ignoreId?: string,
): PieceIssue[] {
  const issues: PieceIssue[] = [];
  const id = ignoreId ?? '__probe__';

  // 1. 跨出板边
  const outSides: Side[] = [];
  if (rect.x < -1e-9) outSides.push('left');
  if (rect.y < -1e-9) outSides.push('top');
  if (rect.x + rect.w > sheet.w + 1e-9) outSides.push('right');
  if (rect.y + rect.h > sheet.h + 1e-9) outSides.push('bottom');
  if (outSides.length) {
    issues.push({
      pieceId: id,
      kind: 'bounds',
      severity: 'error',
      message: `跨出纸板边缘：${outSides.map((s) => SIDE_LABEL[s]).join('、')}`,
      sides: outSides,
    });
  }

  // 2. 碰上缺口/裁掉的矩形
  for (const hole of sheet.holes) {
    if (rectsOverlap(rect, hole)) {
      const sides = facingSides(rect, hole);
      issues.push({
        pieceId: id,
        kind: 'hole',
        severity: 'error',
        message: `压到已裁区域（缺口 ${formatRect(hole)}）：${sides.map((s) => SIDE_LABEL[s]).join('、')}`,
        sides,
      });
    }
  }

  // 3. 与其他牌子碰撞
  for (const other of pieces) {
    if (other.id === ignoreId || other.sheetId !== sheet.id) continue;
    const ot = types.find((t) => t.id === other.typeId);
    if (!ot) continue;
    const or = pieceRect(other, ot);
    if (rectsOverlap(rect, or)) {
      issues.push({
        pieceId: id,
        kind: 'collision',
        severity: 'error',
        message: `与牌子 ${ot.name} 重叠`,
        sides: facingSides(rect, or),
      });
    }
  }

  return issues;
}

/** 返回 a 面对 b 的边（用于提示“哪一段不合格”） */
export function facingSides(a: Rect, b: Rect): Side[] {
  const sides: Side[] = [];
  if (overlap1D(a.y, a.y + a.h, b.y, b.y + b.h) <= 1e-9) {
    // 竖直方向不重叠，只有上/下面对
    if (b.y >= a.y + a.h - 1e-9) sides.push('bottom');
    else if (b.y + b.h <= a.y + 1e-9) sides.push('top');
    return sides;
  }
  if (overlap1D(a.x, a.x + a.w, b.x, b.x + b.w) <= 1e-9) {
    if (b.x >= a.x + a.w - 1e-9) sides.push('right');
    else if (b.x + b.w <= a.x + 1e-9) sides.push('left');
    return sides;
  }
  // 真正相交：按侵入深度选边
  const dl = a.x + a.w - b.x;
  const dr = b.x + b.w - a.x;
  const dt = a.y + a.h - b.y;
  const db = b.y + b.h - a.y;
  const minV = Math.min(dl, dr, dt, db);
  if (minV === dl) sides.push('right');
  if (minV === dr) sides.push('left');
  if (minV === dt) sides.push('bottom');
  if (minV === db) sides.push('top');
  return sides;
}

export function formatRect(r: Rect): string {
  return `${round1(r.x)},${round1(r.y)} ${round1(r.w)}×${round1(r.h)}mm`;
}

export function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/**
 * 计算四条边到最近障碍物的空隙（板边、缺口、其他牌子）。
 * 只在投影有重叠时计入；gap 为边到障碍表面的距离，贴合为 0。
 */
export function measureGaps(
  sheet: Sheet,
  self: Piece,
  rect: Rect,
  pieces: Piece[],
  types: PlaqueType[],
  kerf: number,
): SideGap[] {
  const gaps: SideGap[] = [];

  // 纸板是容器边界（不是实心障碍），四条边分别到板边的距离
  const put = (side: Side, gap: number | null, label: string): void => {
    const existing = gaps.find((g) => g.side === side);
    if (!existing) gaps.push({ side, gap, against: label });
    else if (gap !== null && (existing.gap === null || existing.gap > gap)) {
      existing.gap = gap;
      existing.against = label;
    }
  };
  put('left', rect.x, '纸板边缘');
  put('top', rect.y, '纸板边缘');
  put('right', sheet.w - (rect.x + rect.w), '纸板边缘');
  put('bottom', sheet.h - (rect.y + rect.h), '纸板边缘');

  // 实心障碍物（缺口、其他牌子）：只在投影重叠且位于该侧时计入
  const consider = (side: Side, obstacle: Rect, label: string): void => {
    let gap: number | null = null;
    if (side === 'left' || side === 'right') {
      if (overlap1D(rect.y, rect.y + rect.h, obstacle.y, obstacle.y + obstacle.h) <= 1e-9) return;
      gap = side === 'left' ? rect.x - (obstacle.x + obstacle.w) : obstacle.x - (rect.x + rect.w);
    } else {
      if (overlap1D(rect.x, rect.x + rect.w, obstacle.x, obstacle.x + obstacle.w) <= 1e-9) return;
      gap = side === 'top' ? rect.y - (obstacle.y + obstacle.h) : obstacle.y - (rect.y + rect.h);
    }
    if (gap < -1e-9) return; // 已相交，交给 validate 报错
    put(side, gap, label);
  };

  for (const hole of sheet.holes) {
    (['left', 'top', 'right', 'bottom'] as Side[]).forEach((side) =>
      consider(side, hole, '缺口/裁空区'),
    );
  }
  for (const other of pieces) {
    if (other.id === self.id || other.sheetId !== sheet.id) continue;
    const ot = types.find((t) => t.id === other.typeId);
    if (!ot) continue;
    const or = pieceRect(other, ot);
    const label = `牌子 ${ot.name}`;
    (['left', 'top', 'right', 'bottom'] as Side[]).forEach((side) => consider(side, or, label));
  }

  // 标注是否小于裁条宽度
  for (const g of gaps) {
    if (g.gap !== null && g.gap + 1e-9 < kerf) {
      g.against += `（间隙 ${round1(g.gap)}mm < 裁条 ${kerf}mm）`;
    }
  }
  return gaps.sort((a, b) => sideOrder(a.side) - sideOrder(b.side));
}

function sideOrder(s: Side): number {
  return { left: 0, top: 1, right: 2, bottom: 3 }[s];
}

/** 刀路（矩形周长延长线）与牌子是否相交；返回相交/包含分类 */
export function classifyCut(
  cut: Rect,
  sheet: Sheet,
  pieces: Piece[],
  types: PlaqueType[],
): { crossed: string[]; contained: string[] } {
  const crossed: string[] = [];
  const contained: string[] = [];
  for (const p of pieces) {
    if (p.sheetId !== sheet.id) continue;
    const t = types.find((x) => x.id === p.typeId);
    if (!t) continue;
    const r = pieceRect(p, t);
    if (rectContainsRect(cut, r)) {
      contained.push(p.id);
    } else if (rectsOverlap(cut, r)) {
      crossed.push(p.id);
    }
  }
  return { crossed, contained };
}
