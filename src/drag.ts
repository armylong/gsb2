import { reactive } from 'vue'
import type { Board, DragState, SignType } from './types'
import {
  state,
  selectPlacement,
  toast,
  typesById,
  validateAt,
  dropPlacement,
  endDragSession,
} from './store'
import { allowedRotations, rotatedSize, round1 } from './geometry'
import { PAD, SNAP_MM, SNAP_PX } from './constants'

export const boardEls = new Map<string, SVGSVGElement>()

export const drag = reactive<{
  current: DragState | null
  status: { text: string; ok: boolean } | null
}>({
  current: null,
  status: null,
})

interface BoardFrame {
  board: Board
  /** 纸板左上角在屏幕上的位置 */
  left: number
  top: number
  scale: number
}

function frameOf(board: Board): BoardFrame | null {
  const el = boardEls.get(board.id)
  if (!el) return null
  const r = el.getBoundingClientRect()
  const units = board.w + PAD * 2
  const scale = r.width / units
  return { board, left: r.left + PAD * scale, top: r.top + PAD * scale, scale }
}

function boardAt(clientX: number, clientY: number): BoardFrame | null {
  let best: { frame: BoardFrame; dist: number } | null = null
  for (const board of state.boards) {
    const frame = frameOf(board)
    if (!frame) continue
    const localX = (clientX - frame.left) / frame.scale
    const localY = (clientY - frame.top) / frame.scale
    const dx = Math.max(-localX, 0, localX - board.w)
    const dy = Math.max(-localY, 0, localY - board.h)
    const px = Math.max(dx, dy) * frame.scale
    if (px <= SNAP_PX && (!best || px < best.dist)) best = { frame, dist: px }
  }
  return best?.frame ?? null
}

function snapAxis(value: number, candidates: number[], threshold: number): number {
  let best = value
  let bestDist = threshold
  for (const c of candidates) {
    const d = Math.abs(value - c)
    if (d < bestDist - 0.001) {
      best = c
      bestDist = d
    }
  }
  return round1(best)
}

function snapPosition(
  board: Board,
  x: number,
  y: number,
  w: number,
  h: number,
  selfId: string,
  kerf: number,
): { x: number; y: number } {
  const xs: number[] = [0, board.w - w, (board.w - w) / 2]
  const ys: number[] = [0, board.h - h, (board.h - h) / 2]
  // 缺角与空位的边也可作吸附参考
  for (const n of board.notches) {
    if (n.corner === 'tl' || n.corner === 'bl') xs.push(n.w)
    else xs.push(board.w - n.w - w)
    if (n.corner === 'tl' || n.corner === 'tr') ys.push(n.h)
    else ys.push(board.h - n.h - h)
  }
  for (const p of state.placements) {
    if (p.boardId !== board.id || p.id === selfId) continue
    const t = typesById.value.get(p.typeId)
    if (!t) continue
    const size = rotatedSize(t.w, t.h, p.rot)
    xs.push(p.x, p.x + size.w - w, p.x + size.w + kerf, p.x - w - kerf, p.x + size.w / 2 - w / 2)
    ys.push(p.y, p.y + size.h - h, p.y + size.h + kerf, p.y - h - kerf, p.y + size.h / 2 - h / 2)
  }
  return {
    x: snapAxis(x, xs, SNAP_MM),
    y: snapAxis(y, ys, SNAP_MM),
  }
}

function updateStatus(d: DragState) {
  if (!d.moved) {
    drag.status = null
    return
  }
  if (!d.boardId) {
    drag.status = { ok: false, text: '不在纸板上 · 放手将回到原位' }
    return
  }
  if (d.validation?.valid) {
    drag.status = { ok: true, text: `可放置 · ${formatPos(d.x)} , ${formatPos(d.y)}` }
    return
  }
  drag.status = {
    ok: false,
    text: d.validation?.issues.map((i) => i.message).join('；') ?? '无法放置',
  }
}

function formatPos(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

function revalidate(d: DragState, frame: BoardFrame | null) {
  if (!frame) {
    d.boardId = null
    d.validation = null
    return
  }
  const type = typesById.value.get(d.typeId)
  if (!type) return
  d.boardId = frame.board.id
  d.validation = validateAt(type, d.rot, d.x, d.y, frame.board, d.placementId)
}

function onPointerMove(e: PointerEvent) {
  const d = drag.current
  if (!d || e.pointerId !== d.pointerId) return
  d.pointerClientX = e.clientX
  d.pointerClientY = e.clientY
  const type = typesById.value.get(d.typeId)
  if (!type) return
  const frame = boardAt(e.clientX, e.clientY)

  if (frame) {
    const localX = (e.clientX - frame.left) / frame.scale
    const localY = (e.clientY - frame.top) / frame.scale
    const snapped = snapPosition(
      frame.board,
      localX - d.grabOffsetX,
      localY - d.grabOffsetY,
      d.w,
      d.h,
      d.placementId,
      state.kerf,
    )
    d.x = snapped.x
    d.y = snapped.y
    revalidate(d, frame)
  } else {
    d.boardId = null
    d.validation = null
  }

  if (Math.hypot(e.clientX - d.startClientX, e.clientY - d.startClientY) > 3) d.moved = true
  updateStatus(d)
}

function onPointerUp(e: PointerEvent) {
  const d = drag.current
  if (!d || e.pointerId !== d.pointerId) return
  finish()
  if (!d.moved) {
    selectPlacement(d.placementId)
    return
  }
  dropPlacement(d.placementId, d.boardId, d.x, d.y, d.rot)
  endDragSession()
}

function onPointerCancel() {
  finish()
  endDragSession()
}

function applyRotation(d: DragState, type: SignType) {
  const allowed = allowedRotations(type.grain)
  if (allowed.length <= 1) {
    toast('info', `${type.name} 的纹向固定，不能旋转`)
    return
  }
  const rot = allowed[(allowed.indexOf(d.rot) + 1) % allowed.length]
  const oldSize = rotatedSize(type.w, type.h, d.rot)
  const newSize = rotatedSize(type.w, type.h, rot)
  d.x = round1(d.x + oldSize.w / 2 - newSize.w / 2)
  d.y = round1(d.y + oldSize.h / 2 - newSize.h / 2)
  d.w = newSize.w
  d.h = newSize.h
  d.rot = rot
}

function refreshValidation(d: DragState) {
  const frame = d.boardId ? frameOf(state.boards.find((b) => b.id === d.boardId)!) : null
  if (frame) {
    d.x = Math.min(Math.max(d.x, -1000), frame.board.w + 1000)
    d.y = Math.min(Math.max(d.y, -1000), frame.board.h + 1000)
  }
  const type = typesById.value.get(d.typeId)
  if (!type) return
  if (frame) revalidate(d, frame)
  else {
    d.boardId = null
    d.validation = null
  }
  updateStatus(d)
}

function onKeyDown(e: KeyboardEvent) {
  const d = drag.current
  if (!d) return
  if (e.key === 'Escape') {
    e.preventDefault()
    finish()
    drag.status = null
    endDragSession()
    toast('info', '已取消拖动，牌子回到原位')
    return
  }
  const step = e.shiftKey ? 5 : 0.5
  const type = typesById.value.get(d.typeId)
  if (!type) return
  if (e.key === 'ArrowLeft') d.x = round1(d.x - step)
  else if (e.key === 'ArrowRight') d.x = round1(d.x + step)
  else if (e.key === 'ArrowUp') d.y = round1(d.y - step)
  else if (e.key === 'ArrowDown') d.y = round1(d.y + step)
  else if (e.key === 'r' || e.key === 'R') applyRotation(d, type)
  else return
  e.preventDefault()
  if (d.moved === false) d.moved = true
  refreshValidation(d)
}

function finish() {
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('pointercancel', onPointerCancel)
  window.removeEventListener('keydown', onKeyDown)
  drag.current = null
}

export function beginDrag(e: PointerEvent, placementId: string, board: Board, type: SignType) {
  if (e.button !== 0) return
  const p = state.placements.find((q) => q.id === placementId)
  if (!p) return
  const frame = frameOf(board)
  if (!frame) return
  const localX = (e.clientX - frame.left) / frame.scale
  const localY = (e.clientY - frame.top) / frame.scale
  const size = rotatedSize(type.w, type.h, p.rot)
  drag.current = {
    placementId,
    typeId: type.id,
    fromBoardId: board.id,
    boardId: board.id,
    x: p.x,
    y: p.y,
    w: size.w,
    h: size.h,
    rot: p.rot,
    validation: validateAt(type, p.rot, p.x, p.y, board, p.id),
    grabOffsetX: localX - p.x,
    grabOffsetY: localY - p.y,
    startClientX: e.clientX,
    startClientY: e.clientY,
    startX: p.x,
    startY: p.y,
    pointerId: e.pointerId,
    moved: false,
    pointerClientX: e.clientX,
    pointerClientY: e.clientY,
  }
  drag.status = null
  selectPlacement(placementId)
  state.selectedBoardId = board.id
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerCancel)
  window.addEventListener('keydown', onKeyDown)
}
