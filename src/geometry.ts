import type {
  Board,
  Corner,
  CutDirection,
  CutPreview,
  CutSession,
  Grain,
  Issue,
  Margins,
  Notch,
  Orientation,
  Placement,
  PlacementView,
  Rect,
  Seg,
  SignType,
  Validation,
} from './types'

export const EPS = 0.01
export const MIN_STRIP = 20
/** 自动吸附 / 微调的步长（mm） */
export const NUDGE_STEP = 0.5
export const SNAP_STEP = 1

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n))
}

export function formatMm(n: number, digits = 1): string {
  if (!Number.isFinite(n)) return '—'
  const v = Math.abs(n) < EPS ? 0 : n
  const rounded = Number(v.toFixed(digits))
  return `${rounded}`
}

export function round1(n: number): number {
  return Math.round(n * 10) / 10
}

/** 摆放角度下的外形尺寸 */
export function rotatedSize(w: number, h: number, rot: Orientation): { w: number; h: number } {
  return rot === 90 || rot === 270 ? { w: h, h: w } : { w, h }
}

export function allowedRotations(grain: Grain): Orientation[] {
  if (grain === 'horizontal') return [0, 180]
  if (grain === 'vertical') return [90, 270]
  return [0, 90, 180, 270]
}

export function nextRotation(rot: Orientation, grain: Grain): Orientation {
  const allowed = allowedRotations(grain)
  const i = allowed.indexOf(rot)
  return allowed[(i < 0 ? 0 : i + 1) % allowed.length]
}

export function grainOk(rot: Orientation, grain: Grain): boolean {
  return allowedRotations(grain).includes(rot)
}

export function placementRect(p: Placement, type: SignType): Rect {
  const size = rotatedSize(type.w, type.h, p.rot)
  return { x: p.x, y: p.y, w: size.w, h: size.h }
}

export function rotatedFromCenter(
  cx: number,
  cy: number,
  w: number,
  h: number,
  rot: Orientation,
): { x: number; y: number; w: number; h: number } {
  const size = rotatedSize(w, h, rot)
  return { x: round1(cx - size.w / 2), y: round1(cy - size.h / 2), w: size.w, h: size.h }
}

export function notchRect(board: Board, notch: Notch): Rect {
  switch (notch.corner) {
    case 'tl':
      return { x: 0, y: 0, w: notch.w, h: notch.h }
    case 'tr':
      return { x: board.w - notch.w, y: 0, w: notch.w, h: notch.h }
    case 'bl':
      return { x: 0, y: board.h - notch.h, w: notch.w, h: notch.h }
    case 'br':
      return { x: board.w - notch.w, y: board.h - notch.h, w: notch.w, h: notch.h }
  }
}

export function cornerLabel(corner: Corner): string {
  return { tl: '左上', tr: '右上', bl: '左下', br: '右下' }[corner]
}

export function rectRight(r: Rect): number {
  return r.x + r.w
}
export function rectBottom(r: Rect): number {
  return r.y + r.h
}

export function expandRect(r: Rect, d: number): Rect {
  return { x: r.x - d, y: r.y - d, w: r.w + 2 * d, h: r.h + 2 * d }
}

export function intersects(a: Rect, b: Rect): boolean {
  return (
    a.x < rectRight(b) - EPS &&
    rectRight(a) > b.x + EPS &&
    a.y < rectBottom(b) - EPS &&
    rectBottom(a) > b.y + EPS
  )
}

export function intersection(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const r = Math.min(rectRight(a), rectRight(b))
  const bt = Math.min(rectBottom(a), rectBottom(b))
  if (r - x <= EPS || bt - y <= EPS) return null
  return { x, y, w: r - x, h: bt - y }
}

export function rectInside(inner: Rect, outer: Rect): boolean {
  return (
    inner.x >= outer.x - EPS &&
    inner.y >= outer.y - EPS &&
    rectRight(inner) <= rectRight(outer) + EPS &&
    rectBottom(inner) <= rectBottom(outer) + EPS
  )
}

export function rectSegments(r: Rect): Seg[] {
  return [
    { x1: r.x, y1: r.y, x2: rectRight(r), y2: r.y },
    { x1: rectRight(r), y1: r.y, x2: rectRight(r), y2: rectBottom(r) },
    { x1: rectRight(r), y1: rectBottom(r), x2: r.x, y2: rectBottom(r) },
    { x1: r.x, y1: rectBottom(r), x2: r.x, y2: r.y },
  ]
}

/** 两个矩形最近边之间的空隙（不相交时），相交时为 0 */
export function aabbGap(a: Rect, b: Rect): number {
  const dx = Math.max(0, Math.max(b.x - rectRight(a), a.x - rectRight(b)))
  const dy = Math.max(0, Math.max(b.y - rectBottom(a), a.y - rectBottom(b)))
  if (dx > 0 && dy > 0) return Math.hypot(dx, dy)
  return Math.max(dx, dy)
}

/** 两个矩形面向彼此的空隙线段，用来标注“间隙不足” */
export function gapSegment(a: Rect, b: Rect): Seg | null {
  const ay0 = a.y
  const ay1 = rectBottom(a)
  const by0 = b.y
  const by1 = rectBottom(b)
  const ax0 = a.x
  const ax1 = rectRight(a)
  const bx0 = b.x
  const bx1 = rectRight(b)
  // 垂直方向分离：空隙是一条水平线
  const xOverlapLo = Math.max(ax0, bx0)
  const xOverlapHi = Math.min(ax1, bx1)
  const yOverlapLo = Math.max(ay0, by0)
  const yOverlapHi = Math.min(ay1, by1)
  if (xOverlapHi - xOverlapLo > EPS && (ay1 <= by0 + EPS || by1 <= ay0 + EPS)) {
    const y = ay1 <= by0 ? (ay1 + by0) / 2 : (by1 + ay0) / 2
    return { x1: xOverlapLo, y1: y, x2: xOverlapHi, y2: y }
  }
  if (yOverlapHi - yOverlapLo > EPS && (ax1 <= bx0 + EPS || bx1 <= ax0 + EPS)) {
    const x = ax1 <= bx0 ? (ax1 + bx0) / 2 : (bx1 + ax0) / 2
    return { x1: x, y1: yOverlapLo, x2: x, y2: yOverlapHi }
  }
  return null
}

export function rectMargins(rect: Rect, board: Board): Margins {
  return {
    left: rect.x,
    top: rect.y,
    right: board.w - rectRight(rect),
    bottom: board.h - rectBottom(rect),
  }
}

export function minMargin(m: Margins): number {
  return Math.min(m.left, m.top, m.right, m.bottom)
}

/** 找到矩形四条边中距离纸板任一边界最近的那条（用于空隙标注） */
export function smallestMarginSide(m: Margins): keyof Margins {
  const entries: [keyof Margins, number][] = [
    ['left', m.left],
    ['top', m.top],
    ['right', m.right],
    ['bottom', m.bottom],
  ]
  entries.sort((a, b) => Math.abs(a[1]) - Math.abs(b[1]))
  return entries[0][0]
}

export function sideLabel(side: keyof Margins): string {
  return { left: '左', top: '上', right: '右', bottom: '下' }[side]
}

interface ValidateOpts {
  otherPlacements: Placement[]
  typesById: Map<string, SignType>
  kerf: number
  /** 拖动中的牌自身要排除 */
  skipId?: string
}

/**
 * 校验一块牌放到指定板上的合法性。
 * 返回不合格的分段与说明，供拖动过程中实时标注。
 */
export function validatePlacement(
  rect: Rect,
  type: SignType,
  rot: Orientation,
  board: Board,
  opts: ValidateOpts,
): Validation {
  const issues: Issue[] = []
  const badRects: Rect[] = []
  const segments: Seg[] = []

  // 纹向
  if (!grainOk(rot, type.grain)) {
    issues.push({
      kind: 'grain',
      sides: [],
      message: `${type.name} 的纹向是${grainLabel(type.grain)}，只能按 ${allowedRotations(type.grain)
        .map((r) => `${r}°`)
        .join(' / ')} 摆放`,
      segments: [],
    })
  }

  // 越界
  const sides: ('top' | 'right' | 'bottom' | 'left')[] = []
  if (rect.x < -EPS) sides.push('left')
  if (rect.y < -EPS) sides.push('top')
  if (rectRight(rect) > board.w + EPS) sides.push('right')
  if (rectBottom(rect) > board.h + EPS) sides.push('bottom')
  if (sides.length) {
    const segs: Seg[] = []
    if (sides.includes('left'))
      segs.push({ x1: 0, y1: Math.max(0, rect.y), x2: 0, y2: Math.min(board.h, rectBottom(rect)) })
    if (sides.includes('right'))
      segs.push({
        x1: board.w,
        y1: Math.max(0, rect.y),
        x2: board.w,
        y2: Math.min(board.h, rectBottom(rect)),
      })
    if (sides.includes('top'))
      segs.push({ x1: Math.max(0, rect.x), y1: 0, x2: Math.min(board.w, rectRight(rect)), y2: 0 })
    if (sides.includes('bottom'))
      segs.push({
        x1: Math.max(0, rect.x),
        y1: board.h,
        x2: Math.min(board.w, rectRight(rect)),
        y2: board.h,
      })
    const amounts: Record<string, number> = {
      left: Math.max(0, -rect.x),
      top: Math.max(0, -rect.y),
      right: Math.max(0, rectRight(rect) - board.w),
      bottom: Math.max(0, rectBottom(rect) - board.h),
    }
    const detail = sides.map((side) => `超出${sideLabel(side)}边 ${formatMm(amounts[side])} mm`).join('，')
    segments.push(...segs)
    issues.push({
      kind: 'outside',
      sides,
      message: `越过纸板边缘：${detail}`,
      segments: segs,
    })
  }

  // 缺角
  for (const notch of board.notches) {
    const nr = notchRect(board, notch)
    const hit = intersection(rect, nr)
    if (hit) {
      badRects.push(hit)
      const inner: Seg[] = []
      if (notch.corner === 'tl' || notch.corner === 'bl') {
        inner.push({ x1: nr.x + nr.w, y1: nr.y, x2: nr.x + nr.w, y2: nr.y + nr.h })
      } else {
        inner.push({ x1: nr.x, y1: nr.y, x2: nr.x, y2: nr.y + nr.h })
      }
      if (notch.corner === 'tl' || notch.corner === 'tr') {
        inner.push({ x1: nr.x, y1: nr.y + nr.h, x2: nr.x + nr.w, y2: nr.y + nr.h })
      } else {
        inner.push({ x1: nr.x, y1: nr.y, x2: nr.x + nr.w, y2: nr.y })
      }
      segments.push(...inner)
      issues.push({
        kind: 'notch',
        sides: [],
        message: `压到${cornerLabel(notch.corner)}缺角 ${formatMm(notch.w)}×${formatMm(notch.h)} mm`,
        segments: inner,
      })
    }
  }

  // 已裁掉的矩形
  for (const hole of board.holes) {
    const hit = intersection(rect, hole)
    if (hit) {
      badRects.push(hit)
      segments.push(...rectSegments(hole))
      issues.push({
        kind: 'hole',
        sides: [],
        message: `压到已裁掉的空位 ${formatMm(hole.x)},${formatMm(hole.y)} · ${formatMm(hole.w)}×${formatMm(hole.h)} mm`,
        segments: rectSegments(hole),
      })
    }
  }

  // 与其他牌重叠 / 裁条间隙
  const inflate = Math.max(0, opts.kerf)
  for (const other of opts.otherPlacements) {
    if (other.id === opts.skipId) continue
    if (other.boardId !== board.id) continue
    const ot = opts.typesById.get(other.typeId)
    if (!ot) continue
    const or = placementRect(other, ot)
    const hit = intersection(rect, or)
    if (hit) {
      badRects.push(hit)
      segments.push(...rectSegments(hit))
      issues.push({
        kind: 'overlap',
        sides: [],
        message: `与 ${otherLabel(other, ot)} 重叠 ${formatMm(hit.w)}×${formatMm(hit.h)} mm`,
        segments: rectSegments(hit),
        refId: other.id,
      })
      continue
    }
    if (inflate > 0) {
      const gap = aabbGap(rect, or)
      if (gap < inflate - EPS) {
        const seg = gapSegment(rect, or)
        if (seg) segments.push(seg)
        issues.push({
          kind: 'kerf',
          sides: [],
          message: `与 ${otherLabel(other, ot)} 的间隙 ${formatMm(gap)} mm，小于裁条宽度 ${formatMm(inflate)} mm`,
          segments: seg ? [seg] : [],
          refId: other.id,
          gap,
        })
      }
    }
  }

  return {
    valid: issues.length === 0,
    issues,
    segments,
    badRects,
    margins: rectMargins(rect, board),
  }
}

export function otherLabel(p: Placement, t: SignType): string {
  return `${t.name} #${p.id.slice(-2)}`
}

/** 摆放后纹向在纸面上实际是横还是竖（无纹向返回 null） */
export function grainAxis(g: Grain, rot: Orientation): 'horizontal' | 'vertical' | null {
  if (g === 'none') return null
  const rotated = rot === 90 || rot === 270
  if (g === 'horizontal') return rotated ? 'vertical' : 'horizontal'
  return rotated ? 'horizontal' : 'vertical'
}

export function grainLabel(g: Grain): string {
  return g === 'none' ? '无纹向限制' : g === 'horizontal' ? '横向' : '竖向'
}

/** 找到纸板上第一个能放下该牌的位置（自动排版用） */
export function findSpot(
  type: SignType,
  rot: Orientation,
  board: Board,
  placements: Placement[],
  typesById: Map<string, SignType>,
  kerf: number,
  step = 1,
): { x: number; y: number } | null {
  const size = rotatedSize(type.w, type.h, rot)
  const others = placements.filter((p) => p.boardId === board.id)
  const stepSize = Math.max(1, step)
  for (let y = 0; y + size.h <= board.h + EPS; y += stepSize) {
    for (let x = 0; x + size.w <= board.w + EPS; x += stepSize) {
      const rect = { x, y, w: size.w, h: size.h }
      const v = validatePlacement(rect, type, rot, board, {
        otherPlacements: others,
        typesById,
        kerf,
      })
      if (v.valid) return { x, y }
    }
  }
  return null
}

export function placementsOnBoard(placements: Placement[], boardId: string): Placement[] {
  return placements.filter((p) => p.boardId === boardId)
}

export function toViews(
  placements: Placement[],
  typesById: Map<string, SignType>,
): PlacementView[] {
  return placements
    .map((p) => {
      const t = typesById.get(p.typeId)
      if (!t) return null
      return {
        id: p.id,
        name: t.name,
        rect: placementRect(p, t),
        rot: p.rot,
        type: t,
        boardId: p.boardId,
        index: 0,
      }
    })
    .filter((v): v is PlacementView => v !== null)
}

/** 切断线预览与执行共用的几何计算 */
export function computeCut(
  board: Board,
  placements: Placement[],
  typesById: Map<string, SignType>,
  cut: CutSession,
): CutPreview {
  const thickness = round1(cut.thickness)
  const dir = cut.direction
  const vertical = dir === 'left' || dir === 'right'
  const along = vertical ? board.w : board.h
  const errorBase: CutPreview = {
    direction: dir,
    thickness,
    line: { vertical, at: 0 },
    offcut: { x: 0, y: 0, w: 0, h: 0 },
    remaining: { x: 0, y: 0, w: 0, h: 0 },
    crossed: [],
    carried: [],
    featureConflicts: [],
    error: null,
    valid: false,
  }
  if (!(thickness > 0)) {
    return { ...errorBase, error: '裁条宽度必须大于 0' }
  }
  if (along - thickness < MIN_STRIP) {
    return { ...errorBase, error: `裁条过宽，剩余部分不足 ${MIN_STRIP} mm` }
  }

  let offcut: Rect
  let remaining: Rect
  let at: number
  switch (dir) {
    case 'left':
      offcut = { x: 0, y: 0, w: thickness, h: board.h }
      remaining = { x: thickness, y: 0, w: board.w - thickness, h: board.h }
      at = thickness
      break
    case 'right':
      offcut = { x: board.w - thickness, y: 0, w: thickness, h: board.h }
      remaining = { x: 0, y: 0, w: board.w - thickness, h: board.h }
      at = board.w - thickness
      break
    case 'top':
      offcut = { x: 0, y: 0, w: board.w, h: thickness }
      remaining = { x: 0, y: thickness, w: board.w, h: board.h - thickness }
      at = thickness
      break
    case 'bottom':
      offcut = { x: 0, y: board.h - thickness, w: board.w, h: thickness }
      remaining = { x: 0, y: 0, w: board.w, h: board.h - thickness }
      at = board.h - thickness
      break
  }

  // 刀线本身是一条零宽度的线：只有真正跨过它的东西才会被切开
  const crossesLine = (r: Rect): boolean =>
    vertical
      ? r.x < at - EPS && rectRight(r) > at + EPS
      : r.y < at - EPS && rectBottom(r) > at + EPS

  const crossed: PlacementView[] = []
  const carried: PlacementView[] = []
  for (const p of placements) {
    if (p.boardId !== board.id) continue
    const t = typesById.get(p.typeId)
    if (!t) continue
    const r = placementRect(p, t)
    const view: PlacementView = {
      id: p.id,
      name: t.name,
      rect: r,
      rot: p.rot,
      type: t,
      boardId: p.boardId,
      index: 0,
    }
    if (crossesLine(r)) {
      crossed.push(view)
    } else if (rectInside(r, offcut)) {
      carried.push(view)
    }
  }

  // 只有被刀线从中间切开的缺角 / 空位才是冲突；整块落在余料里的会跟着搬走
  const featureConflicts: string[] = []
  for (const n of board.notches) {
    const nr = notchRect(board, n)
    if (crossesLine(nr)) {
      featureConflicts.push(`${cornerLabel(n.corner)}缺角会被刀线切开`)
    }
  }
  for (const h of board.holes) {
    if (crossesLine(h)) featureConflicts.push('已裁掉的空位会被刀线切开')
  }

  return {
    direction: dir,
    thickness,
    line: { vertical, at },
    offcut,
    remaining,
    crossed,
    carried,
    featureConflicts,
    error: null,
    valid: featureConflicts.length === 0 && crossed.length === 0,
  }
}

export function notchText(board: Board): string {
  if (!board.notches.length) return '无缺角'
  return board.notches
    .map((n) => `${cornerLabel(n.corner)} ${formatMm(n.w)}×${formatMm(n.h)}`)
    .join('，')
}

export function holeText(board: Board): string {
  if (!board.holes.length) return '无空位'
  return board.holes.map((h) => `${formatMm(h.w)}×${formatMm(h.h)}`).join('，')
}

export function cutDirectionLabel(d: CutDirection): string {
  return { left: '从左边', right: '从右边', top: '从上边', bottom: '从下边' }[d]
}

export function cutSideName(d: CutDirection): string {
  return { left: '左侧', right: '右侧', top: '上侧', bottom: '下侧' }[d]
}
