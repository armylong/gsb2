import { computed, reactive, watch } from 'vue'
import type {
  Board,
  ChangeSession,
  CutDirection,
  CutPreview,
  CutSession,
  Issue,
  Orientation,
  Placement,
  Rect,
  SignType,
  Snapshot,
  ToastMessage,
  Validation,
} from './types'
import {
  allowedRotations,
  clamp,
  computeCut,
  findSpot,
  formatMm,
  grainOk,
  notchRect,
  placementRect,
  rectInside,
  rotatedSize,
  validatePlacement,
} from './geometry'

const STORAGE_KEY = 'woodcut-board-layout-v1'
const PRESET_KEY = 'preset-a'

export interface AppState {
  boards: Board[]
  types: SignType[]
  placements: Placement[]
  kerf: number
  selectedId: string | null
  selectedBoardId: string | null
  cut: CutSession | null
  session: ChangeSession | null
  toasts: ToastMessage[]
  zoom: number
  presetKey: string
  showAllMargins: boolean
}

let pid = 0
function nextPlacementId(): string {
  pid += 1
  return `p${pid}`
}

export const state = reactive<AppState>({
  boards: [],
  types: [],
  placements: [],
  kerf: 4,
  selectedId: null,
  selectedBoardId: null,
  cut: null,
  session: null,
  toasts: [],
  zoom: 0.55,
  presetKey: PRESET_KEY,
  showAllMargins: false,
})

export const typesById = computed(() => new Map(state.types.map((t) => [t.id, t])))

export const selectedPlacement = computed(() => {
  if (!state.selectedId) return null
  return state.placements.find((p) => p.id === state.selectedId) ?? null
})

export const selectedType = computed(() => {
  const p = selectedPlacement.value
  return p ? typesById.value.get(p.typeId) ?? null : null
})

export const selectedBoard = computed(() => {
  if (!state.selectedBoardId) return null
  return state.boards.find((b) => b.id === state.selectedBoardId) ?? null
})

export const cutPreview = computed<CutPreview | null>(() => {
  if (!state.cut) return null
  const board = state.boards.find((b) => b.id === state.cut!.boardId)
  if (!board) return null
  return computeCut(board, state.placements, typesById.value, state.cut)
})

export const placedCountByType = computed(() => {
  const m = new Map<string, number>()
  for (const p of state.placements) m.set(p.typeId, (m.get(p.typeId) ?? 0) + 1)
  return m
})

export function remainingCount(type: SignType): number {
  return Math.max(0, type.count - (placedCountByType.value.get(type.id) ?? 0))
}

export const affectedPlacements = computed(() => {
  if (!state.session) return []
  return state.session.affectedIds
    .map((id) => state.placements.find((p) => p.id === id))
    .filter((p): p is Placement => Boolean(p))
})

export function issuesOf(
  p: Placement,
  override?: { boardId?: string; x?: number; y?: number; rot?: Orientation },
): Issue[] {
  const type = typesById.value.get(p.typeId)
  if (!type) return []
  const boardId = override?.boardId ?? p.boardId
  const board = state.boards.find((b) => b.id === boardId)
  if (!board) return []
  const rot = override?.rot ?? p.rot
  const x = override?.x ?? p.x
  const y = override?.y ?? p.y
  const rect: Rect = { x, y, ...rotatedSize(type.w, type.h, rot) }
  return validatePlacement(rect, type, rot, board, {
    otherPlacements: state.placements,
    typesById: typesById.value,
    kerf: state.kerf,
    skipId: p.id,
  }).issues
}

export function validateAt(
  type: SignType,
  rot: Orientation,
  x: number,
  y: number,
  board: Board,
  skipId?: string,
): Validation {
  return validatePlacement({ x, y, ...rotatedSize(type.w, type.h, rot) }, type, rot, board, {
    otherPlacements: state.placements,
    typesById: typesById.value,
    kerf: state.kerf,
    skipId,
  })
}

export function allIssues(): Map<string, Issue[]> {
  const map = new Map<string, Issue[]>()
  for (const p of state.placements) {
    const issues = issuesOf(p)
    if (issues.length) map.set(p.id, issues)
  }
  return map
}

/* ------------------------------ 快照 / 历史 ------------------------------ */

export function snapshot(): Snapshot {
  return {
    boards: JSON.parse(JSON.stringify(state.boards)),
    types: JSON.parse(JSON.stringify(state.types)),
    placements: JSON.parse(JSON.stringify(state.placements)),
    kerf: state.kerf,
  }
}

function applySnapshot(s: Snapshot) {
  state.boards = JSON.parse(JSON.stringify(s.boards))
  state.types = JSON.parse(JSON.stringify(s.types))
  state.placements = JSON.parse(JSON.stringify(s.placements))
  state.kerf = s.kerf
  if (state.selectedId && !state.placements.some((p) => p.id === state.selectedId)) {
    state.selectedId = null
  }
  if (state.selectedBoardId && !state.boards.some((b) => b.id === state.selectedBoardId)) {
    state.selectedBoardId = state.boards[0]?.id ?? null
  }
}

function issueSignature(issues: Issue[]): string {
  return issues
    .map((i) => `${i.kind}:${i.message}`)
    .sort()
    .join('|')
}

function baselineSignatures(): Record<string, string> {
  const map: Record<string, string> = {}
  for (const p of state.placements) map[p.id] = issueSignature(issuesOf(p))
  return map
}

function refreshAffected() {
  if (!state.session) return
  const before = state.session.affectedIds.length
  const baseline = state.session.baseline
  const ids: string[] = []
  for (const p of state.placements) {
    const issues = issuesOf(p)
    if (!issues.length) continue
    // 修改前就坏、且坏法没变的牌不算“受影响”
    if (baseline[p.id] === issueSignature(issues)) continue
    ids.push(p.id)
  }
  state.session.affectedIds = ids
  if (before > 0 && ids.length === 0) {
    toast('success', '受影响的牌已全部修正，可结束本次修改或退回修改前')
  }
}

function beginChange(label: string) {
  if (!state.session) {
    state.session = {
      id: `s${Date.now()}`,
      label,
      affectedIds: [],
      snapshot: snapshot(),
      baseline: baselineSignatures(),
    }
  } else {
    state.session.label = label
  }
}

/* --------------------------------- Toast --------------------------------- */

let toastSeq = 0
export function toast(kind: ToastMessage['kind'], text: string) {
  const id = ++toastSeq
  state.toasts.push({ id, kind, text })
  window.setTimeout(() => {
    const i = state.toasts.findIndex((t) => t.id === id)
    if (i >= 0) state.toasts.splice(i, 1)
  }, 4200)
}

/* -------------------------------- 选择 / 板 ------------------------------- */

export function selectPlacement(id: string | null) {
  state.selectedId = id
  if (id) {
    const p = state.placements.find((x) => x.id === id)
    if (p) state.selectedBoardId = p.boardId
  }
}

export function selectBoard(id: string | null) {
  state.selectedBoardId = id
}

/* -------------------------------- 摆放动作 ------------------------------- */

export function addPlacement(typeId: string): boolean {
  const type = typesById.value.get(typeId)
  if (!type) return false
  if (remainingCount(type) <= 0) {
    toast('info', `${type.name} 的所需数量已排满，可先调大数量`)
    return false
  }
  const ordered = [...state.boards].sort((a, b) => {
    if (a.id === state.selectedBoardId) return -1
    if (b.id === state.selectedBoardId) return 1
    return 0
  })
  for (const rot of allowedRotations(type.grain)) {
    for (const board of ordered) {
      const spot = firstSpot(type, rot, board)
      if (spot) {
        const p: Placement = {
          id: nextPlacementId(),
          typeId,
          boardId: board.id,
          x: spot.x,
          y: spot.y,
          rot,
        }
        state.placements.push(p)
        state.selectedId = p.id
        state.selectedBoardId = board.id
        if (state.session) refreshAffected()
        return true
      }
    }
  }
  toast('error', `所有纸板都放不下 ${type.name}，试试减小裁条宽度或换一块板`)
  return false
}

export function removePlacement(id: string): boolean {
  const i = state.placements.findIndex((p) => p.id === id)
  if (i < 0) return false
  const p = state.placements[i]
  const type = typesById.value.get(p.typeId)
  state.placements.splice(i, 1)
  if (state.selectedId === id) state.selectedId = null
  if (state.session) refreshAffected()
  toast('info', `已取回 ${type?.name ?? '牌子'}`)
  return true
}

export function tryMove(
  id: string,
  boardId: string,
  x: number,
  y: number,
  rot: Orientation,
  silent = false,
): boolean {
  const p = state.placements.find((q) => q.id === id)
  if (!p) return false
  const type = typesById.value.get(p.typeId)
  const board = state.boards.find((b) => b.id === boardId)
  if (!type || !board) return false
  const issues = issuesOf(p, { boardId, x, y, rot })
  if (issues.length) {
    if (!silent) toast('error', `放不下：${issues[0].message}`)
    return false
  }
  p.boardId = boardId
  p.x = x
  p.y = y
  p.rot = rot
  state.selectedId = id
  state.selectedBoardId = boardId
  if (state.session) refreshAffected()
  return true
}

export function rotatePlacement(id: string, direction: 1 | -1 = 1): boolean {
  const p = state.placements.find((q) => q.id === id)
  if (!p) return false
  const type = typesById.value.get(p.typeId)
  if (!type) return false
  const allowed = allowedRotations(type.grain)
  const idx = allowed.indexOf(p.rot)
  const rot = allowed[(idx + (direction === 1 ? 1 : allowed.length - 1)) % allowed.length]
  if (allowed.length === 1) {
    toast('info', `${type.name} 的纹向固定，不能旋转`)
    return false
  }
  const oldSize = rotatedSize(type.w, type.h, p.rot)
  const newSize = rotatedSize(type.w, type.h, rot)
  const cx = p.x + oldSize.w / 2
  const cy = p.y + oldSize.h / 2
  const board = state.boards.find((b) => b.id === p.boardId)
  if (!board) return false
  let x = Math.round((cx - newSize.w / 2) * 10) / 10
  let y = Math.round((cy - newSize.h / 2) * 10) / 10
  // 越界时先尝试推回板内
  if (x < 0) x = 0
  if (y < 0) y = 0
  if (x + newSize.w > board.w) x = Math.round((board.w - newSize.w) * 10) / 10
  if (y + newSize.h > board.h) y = Math.round((board.h - newSize.h) * 10) / 10
  if (!tryMove(id, p.boardId, Math.max(0, x), Math.max(0, y), rot)) {
    return false
  }
  return true
}

export function nudgePlacement(id: string, dx: number, dy: number): boolean {
  const p = state.placements.find((q) => q.id === id)
  if (!p) return false
  return tryMove(id, p.boardId, Math.round((p.x + dx) * 10) / 10, Math.round((p.y + dy) * 10) / 10, p.rot)
}

/** 拖放结束后调用：成功返回 true，失败保留原位 */
export function dropPlacement(
  id: string,
  boardId: string | null,
  x: number,
  y: number,
  rot: Orientation,
): boolean {
  if (!boardId) {
    toast('error', '放手位置不在任何纸板上，牌子已回到原位')
    return false
  }
  const ok = tryMove(id, boardId, x, y, rot)
  if (ok) {
    const board = state.boards.find((b) => b.id === boardId)
    toast('success', `已放到 ${board?.name ?? '纸板'} (${formatMm(x)}, ${formatMm(y)})`)
  }
  return ok
}

/** 从左到右、从上到下找第一个能放下的位置（用于「+」自动摆放） */
function firstSpot(
  type: SignType,
  rot: Orientation,
  board: Board,
): { x: number; y: number } | null {
  const size = rotatedSize(type.w, type.h, rot)
  const others = state.placements.filter((p) => p.boardId === board.id)
  const xsOther: number[] = []
  const ysOther: number[] = []
  for (const p of others) {
    const t = typesById.value.get(p.typeId)
    if (!t) continue
    const os = rotatedSize(t.w, t.h, p.rot)
    xsOther.push(p.x, p.x + os.w)
    ysOther.push(p.y, p.y + os.h)
  }
  for (const n of board.notches) {
    if (n.corner === 'tl' || n.corner === 'bl') xsOther.push(n.w)
    else xsOther.push(board.w - n.w)
    if (n.corner === 'tl' || n.corner === 'tr') ysOther.push(n.h)
    else ysOther.push(board.h - n.h)
  }
  const xs = candidateAxis(size.w, board.w, xsOther, state.kerf).sort((a, b) => a - b)
  const ys = candidateAxis(size.h, board.h, ysOther, state.kerf).sort((a, b) => a - b)
  for (const y of ys) {
    for (const x of xs) {
      if (validateAt(type, rot, x, y, board).valid) return { x, y }
    }
  }
  return null
}

/** 把压在刀线上的牌挪到不跨线的合法位置（同板优先，再换板） */
export function moveOffCutLine(id: string): boolean {
  const p = state.placements.find((q) => q.id === id)
  if (!p) return false
  const type = typesById.value.get(p.typeId)
  const preview = cutPreview.value
  if (!type || !preview || !state.cut) return false
  const line = preview.line
  const crosses = (x: number, y: number): boolean => {
    const size = rotatedSize(type.w, type.h, p.rot)
    return line.vertical
      ? x < line.at - 0.01 && x + size.w > line.at + 0.01
      : y < line.at - 0.01 && y + size.h > line.at + 0.01
  }
  const tryBoard = (board: Board): boolean => {
    const size = rotatedSize(type.w, type.h, p.rot)
    const others = state.placements.filter((q) => q.boardId === board.id && q.id !== p.id)
    const xsOther: number[] = []
    const ysOther: number[] = []
    for (const q of others) {
      const t = typesById.value.get(q.typeId)
      if (!t) continue
      const os = rotatedSize(t.w, t.h, q.rot)
      xsOther.push(q.x, q.x + os.w)
      ysOther.push(q.y, q.y + os.h)
    }
    for (const n of board.notches) {
      if (n.corner === 'tl' || n.corner === 'bl') xsOther.push(n.w)
      else xsOther.push(board.w - n.w)
      if (n.corner === 'tl' || n.corner === 'tr') ysOther.push(n.h)
      else ysOther.push(board.h - n.h)
    }
    const xs = candidateAxis(size.w, board.w, xsOther, state.kerf)
    const ys = candidateAxis(size.h, board.h, ysOther, state.kerf)
    for (const y of ys) {
      for (const x of xs) {
        if (crosses(x, y)) continue
        if (validateAt(type, p.rot, x, y, board, p.id).valid) {
          p.boardId = board.id
          p.x = x
          p.y = y
          state.selectedId = p.id
          state.selectedBoardId = board.id
          return true
        }
      }
    }
    return false
  }
  const own = state.boards.find((b) => b.id === p.boardId)
  if (own && tryBoard(own)) return true
  for (const b of state.boards) {
    if (b.id === p.boardId) continue
    if (tryBoard(b)) return true
  }
  return false
}

/* -------------------------------- 纸板编辑 ------------------------------- */

export function setBoardName(id: string, name: string) {
  const b = state.boards.find((x) => x.id === id)
  if (b) b.name = name.trim() || b.name
}

/** 改纸板尺寸后，超出的牌保留下来，由校验标红提示 */
export function setBoardDims(id: string, w: number, h: number) {
  const b = state.boards.find((x) => x.id === id)
  if (!b) return
  const nw = Math.max(40, Math.round(w * 10) / 10)
  const nh = Math.max(40, Math.round(h * 10) / 10)
  if (nw === b.w && nh === b.h) return
  b.w = nw
  b.h = nh
  if (state.session) refreshAffected()
}

export function addBoardNotch(id: string, notch: { corner: Board['notches'][number]['corner']; w: number; h: number }) {
  const b = state.boards.find((x) => x.id === id)
  if (!b) return
  b.notches.push({
    corner: notch.corner,
    w: Math.max(1, Math.min(b.w, Math.round(notch.w * 10) / 10)),
    h: Math.max(1, Math.min(b.h, Math.round(notch.h * 10) / 10)),
  })
  if (state.session) refreshAffected()
}

export function updateBoardNotch(
  id: string,
  index: number,
  notch: { corner: Board['notches'][number]['corner']; w: number; h: number },
) {
  const b = state.boards.find((x) => x.id === id)
  if (!b || !b.notches[index]) return
  b.notches[index] = { ...notch, w: Math.min(b.w, notch.w), h: Math.min(b.h, notch.h) }
  if (state.session) refreshAffected()
}

export function removeBoardNotch(id: string, index: number) {
  const b = state.boards.find((x) => x.id === id)
  if (!b) return
  b.notches.splice(index, 1)
  if (state.session) refreshAffected()
}

export function addBoardHole(id: string, hole: Rect) {
  const b = state.boards.find((x) => x.id === id)
  if (!b) return
  b.holes.push({
    x: Math.max(0, hole.x),
    y: Math.max(0, hole.y),
    w: Math.max(1, hole.w),
    h: Math.max(1, hole.h),
  })
  if (state.session) refreshAffected()
}

export function updateBoardHole(id: string, index: number, hole: Rect) {
  const b = state.boards.find((x) => x.id === id)
  if (!b || !b.holes[index]) return
  b.holes[index] = { ...hole, w: Math.max(1, hole.w), h: Math.max(1, hole.h) }
  if (state.session) refreshAffected()
}

export function removeBoardHole(id: string, index: number) {
  const b = state.boards.find((x) => x.id === id)
  if (!b) return
  b.holes.splice(index, 1)
  if (state.session) refreshAffected()
}

export function addBoard(): string {
  let n = state.boards.length + 1
  while (state.boards.some((b) => b.id === `b${n}`)) n += 1
  const id = `b${n}`
  state.boards.push({ id, name: `新纸板 ${n}`, w: 400, h: 300, notches: [], holes: [] })
  state.selectedBoardId = id
  return id
}

export function setKerf(value: number) {
  const v = Math.max(0, Math.round(value * 10) / 10)
  if (v === state.kerf) return
  beginChange('裁条宽度')
  state.kerf = v
  refreshAffected()
}

/** 拖动结束后的收尾：位置要么已经成功落位，要么原样保留 */
export function endDragSession() {
  if (!state.session) return
  refreshAffected()
}

export function setZoom(z: number) {
  state.zoom = clampZoom(z)
}

export function setTypeSize(id: string, w: number, h: number) {
  const type = typesById.value.get(id)
  if (!type) return
  const nw = Math.max(5, Math.round(w * 10) / 10)
  const nh = Math.max(5, Math.round(h * 10) / 10)
  if (nw === type.w && nh === type.h) return
  beginChange(`牌子尺寸 · ${type.name}`)
  type.w = nw
  type.h = nh
  refreshAffected()
}

export function setTypeCount(id: string, count: number) {
  const type = typesById.value.get(id)
  if (!type) return
  type.count = Math.max(0, Math.round(count))
}

export function setTypeName(id: string, name: string) {
  const type = typesById.value.get(id)
  if (type) type.name = name.trim() || type.name
}

export function setTypeGrain(id: string, grain: SignType['grain']) {
  const type = typesById.value.get(id)
  if (!type || type.grain === grain) return
  beginChange(`纹向 · ${type.name}`)
  type.grain = grain
  // 已有摆放一律保留原方向；不符合新纹向的牌由校验标出来，交给逐块修正
  refreshAffected()
}

const TYPE_COLORS = ['#b7653f', '#3f6b63', '#6b5a8e', '#a8763e', '#8a4f5f', '#4f6f8a']

export function addType(): string {
  let n = state.types.length + 1
  while (state.types.some((t) => t.id === `t${n}`)) n += 1
  const id = `t${n}`
  state.types.push({
    id,
    name: `自定义牌 ${n}`,
    w: 60,
    h: 60,
    grain: 'none',
    color: TYPE_COLORS[state.types.length % TYPE_COLORS.length],
    count: 1,
  })
  return id
}

export function removeType(id: string) {
  const type = typesById.value.get(id)
  if (!type) return
  state.placements = state.placements.filter((p) => p.typeId !== id)
  state.types = state.types.filter((t) => t.id !== id)
  if (state.session) refreshAffected()
}

/* ------------------------------- 修改会话 -------------------------------- */

export function revertSession() {
  if (!state.session) return
  applySnapshot(state.session.snapshot)
  state.session = null
  state.cut = null
  toast('info', '已退回到修改前')
}

export function canRevert(): boolean {
  return Boolean(state.session)
}

export function endSession() {
  state.session = null
  toast('success', '修改已完成')
}

export function focusAffected(id: string) {
  selectPlacement(id)
  const el = document.querySelector<HTMLElement>(`[data-placement-id="${id}"]`)
  el?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' })
}

export function focusNextAffected() {
  const list = affectedPlacements.value
  if (!list.length) return
  const i = list.findIndex((p) => p.id === state.selectedId)
  const next = list[(i + 1) % list.length]
  focusAffected(next.id)
}

/** 逐块修正：就近寻找一个合法位置，找不到再换板 */
export function autoFix(id: string): boolean {
  const p = state.placements.find((q) => q.id === id)
  if (!p) return false
  const type = typesById.value.get(p.typeId)
  if (!type) return false
  if (issuesOf(p).length === 0) {
    toast('info', '这块牌当前没有问题')
    return false
  }
  // 保留原方向优先；纹向不允许时再按允许的方向试
  const rotations = [p.rot, ...allowedRotations(type.grain).filter((r) => r !== p.rot)]
  // 先在本板找最近点，再在其他板上找
  const boards = [...state.boards].sort((a, b) =>
    a.id === p.boardId ? -1 : b.id === p.boardId ? 1 : 0,
  )
  for (const rot of rotations) {
    for (const b of boards) {
      const spot = nearestSpot(type, rot, b, p.x, p.y, p.id, 1)
      if (spot) {
        const ok = tryMove(id, b.id, spot.x, spot.y, rot)
        if (ok) {
          if (b.id !== p.boardId || rot !== p.rot) {
            toast('info', `已把 ${type.name} 调到 ${b.name}${rot !== p.rot ? ` · ${rot}°` : ''}`)
          }
          return true
        }
      }
    }
  }
  toast('error', `${type.name} 暂时找不到合法位置，可以换方向或先挪开相邻的牌`)
  return false
}

function candidateAxis(size: number, boardLength: number, others: number[], kerf: number): number[] {
  const out = new Set<number>([0, Math.round((boardLength - size) * 10) / 10])
  for (const v of others) {
    out.add(Math.round(v * 10) / 10)
    out.add(Math.round((v - size) * 10) / 10)
    out.add(Math.round((v + kerf) * 10) / 10)
    out.add(Math.round((v - size - kerf) * 10) / 10)
  }
  return [...out].filter((v) => v >= -0.01 && v + size <= boardLength + 0.01)
}

/** 只在“贴边 / 贴牌”的候选坐标上找，结果对齐且足够快 */
function nearestSpot(
  type: SignType,
  rot: Orientation,
  board: Board,
  nearX: number,
  nearY: number,
  skipId: string,
  _step: number,
): { x: number; y: number } | null {
  const size = rotatedSize(type.w, type.h, rot)
  const others = state.placements.filter((p) => p.boardId === board.id && p.id !== skipId)
  const xsOther: number[] = []
  const ysOther: number[] = []
  for (const p of others) {
    const t = typesById.value.get(p.typeId)
    if (!t) continue
    const os = rotatedSize(t.w, t.h, p.rot)
    xsOther.push(p.x, p.x + os.w)
    ysOther.push(p.y, p.y + os.h)
  }
  for (const n of board.notches) {
    if (n.corner === 'tl' || n.corner === 'bl') xsOther.push(n.w)
    else xsOther.push(board.w - n.w)
    if (n.corner === 'tl' || n.corner === 'tr') ysOther.push(n.h)
    else ysOther.push(board.h - n.h)
  }
  const xs = candidateAxis(size.w, board.w, xsOther, state.kerf)
  const ys = candidateAxis(size.h, board.h, ysOther, state.kerf)
  let best: { x: number; y: number; d: number } | null = null
  for (const y of ys) {
    for (const x of xs) {
      const d = Math.abs(x - nearX) + Math.abs(y - nearY)
      if (best && d >= best.d) continue
      if (validateAt(type, rot, x, y, board, skipId).valid) best = { x, y, d }
    }
  }
  return best ? { x: best.x, y: best.y } : null
}

/* --------------------------------- 余料 --------------------------------- */

export function openCut(boardId: string, direction: CutDirection = 'right') {
  const board = state.boards.find((b) => b.id === boardId)
  if (!board) return
  state.selectedBoardId = boardId
  state.selectedId = null
  const suggest = Math.min(60, Math.round(Math.min(board.w, board.h) / 4))
  state.cut = { boardId, direction, thickness: Math.max(10, suggest) }
}

export function closeCut() {
  state.cut = null
}

export function setCutDirection(direction: CutDirection) {
  if (state.cut) state.cut.direction = direction
}

export function setCutThickness(v: number) {
  if (state.cut) state.cut.thickness = Math.max(1, Math.round(v * 10) / 10)
}

function translateRect(r: Rect, dx: number, dy: number): Rect {
  return { x: Math.round((r.x + dx) * 10) / 10, y: Math.round((r.y + dy) * 10) / 10, w: r.w, h: r.h }
}

function notchForRect(r: Rect, bw: number, bh: number): Board['notches'][number] {
  // 缺角在旧板上贴着某个角，平移到新区域后依然贴着某个角；
  // 用「距哪边最近」判断，避免尺寸相等时猜错角落。
  const leftFlush = Math.abs(r.x)
  const rightFlush = Math.abs(bw - (r.x + r.w))
  const topFlush = Math.abs(r.y)
  const bottomFlush = Math.abs(bh - (r.y + r.h))
  const atLeft = leftFlush <= rightFlush
  const atTop = topFlush <= bottomFlush
  const corner: Board['notches'][number]['corner'] = atLeft
    ? atTop
      ? 'tl'
      : 'bl'
    : atTop
      ? 'tr'
      : 'br'
  const w = atLeft ? r.x + r.w : bw - r.x
  const h = atTop ? r.y + r.h : bh - r.y
  return {
    corner,
    w: Math.max(0, Math.round(w * 10) / 10),
    h: Math.max(0, Math.round(h * 10) / 10),
  }
}

function featuresInRegion(board: Board) {
  return {
    notches: board.notches.map((n) => ({ r: notchRect(board, n) })),
    holes: board.holes,
  }
}

export function confirmCut(): boolean {
  const preview = cutPreview.value
  const cut = state.cut
  if (!preview || !cut) return false
  if (!preview.valid) {
    toast(
      'error',
      preview.error ??
        preview.featureConflicts[0] ??
        `这条刀线会经过 ${preview.crossed.length} 块已放好的牌，先挪开再切`,
    )
    return false
  }
  const board = state.boards.find((b) => b.id === cut.boardId)
  if (!board) return false
  const { offcut, remaining } = preview
  const newId = `b${Date.now().toString(36)}`
  const sideName = { left: '左侧', right: '右侧', top: '上侧', bottom: '下侧' }[cut.direction]

  const { notches, holes } = featuresInRegion(board)
  const remainingNotches: Board['notches'] = []
  const remainingHoles: Board['holes'] = []
  const offcutNotches: Board['notches'] = []
  const offcutHoles: Board['holes'] = []

  for (const { r } of notches) {
    const inOffcut = rectInside(r, offcut)
    const inRemaining = rectInside(r, remaining)
    if (inOffcut) {
      offcutNotches.push(notchForRect(translateRect(r, -offcut.x, -offcut.y), offcut.w, offcut.h))
    } else if (inRemaining) {
      remainingNotches.push(notchForRect(translateRect(r, -remaining.x, -remaining.y), remaining.w, remaining.h))
    }
    // 被刀线从中间切开的缺角在预览阶段就已被拦下，这里不再保留
  }
  for (const h of holes) {
    if (rectInside(h, offcut)) {
      offcutHoles.push(translateRect(h, -offcut.x, -offcut.y))
    } else if (rectInside(h, remaining)) {
      remainingHoles.push(translateRect(h, -remaining.x, -remaining.y))
    }
  }

  // 移动牌子到新的坐标系
  for (const p of state.placements) {
    if (p.boardId !== board.id) continue
    const type = typesById.value.get(p.typeId)
    if (!type) continue
    const r = placementRect(p, type)
    if (rectInside(r, offcut)) {
      p.boardId = newId
      p.x = Math.round((p.x - offcut.x) * 10) / 10
      p.y = Math.round((p.y - offcut.y) * 10) / 10
    } else {
      p.x = Math.round((p.x - remaining.x) * 10) / 10
      p.y = Math.round((p.y - remaining.y) * 10) / 10
    }
  }

  const oldBoardName = board.name
  board.w = remaining.w
  board.h = remaining.h
  board.notches = remainingNotches
  board.holes = remainingHoles
  board.cutNotes = [...(board.cutNotes ?? []), `${sideName}切出 ${formatMm(preview.thickness)} mm 余料`]

  const newBoard: Board = {
    id: newId,
    name: `${oldBoardName} · ${sideName}余料`,
    w: offcut.w,
    h: offcut.h,
    notches: offcutNotches,
    holes: offcutHoles,
    derivedFrom: {
      boardId: board.id,
      boardName: oldBoardName,
      direction: cut.direction,
      thickness: preview.thickness,
    },
  }
  state.boards.push(newBoard)
  state.cut = null
  state.selectedBoardId = newId
  if (state.session) refreshAffected()
  toast('success', `已切出 ${formatMm(offcut.w)}×${formatMm(offcut.h)} mm 余料，可继续排牌`)
  return true
}

/* -------------------------------- 预设板 -------------------------------- */

type PresetBoardSpec = Omit<Board, 'id'>
interface Preset {
  key: string
  name: string
  boards: PresetBoardSpec[]
  types: Omit<SignType, 'id'>[]
}

export const PRESETS: Preset[] = [
  {
    key: 'preset-a',
    name: '练习板 A · 旧书箱隔板',
    boards: [
      {
        name: '旧箱隔板 A',
        w: 600,
        h: 400,
        notches: [{ corner: 'tr', w: 100, h: 80 }],
        holes: [{ x: 440, y: 250, w: 110, h: 90 }],
      },
      {
        name: '旧箱隔板 B',
        w: 520,
        h: 360,
        notches: [{ corner: 'bl', w: 90, h: 70 }],
        holes: [],
      },
    ],
    types: [
      { name: '方「木」牌', w: 80, h: 80, grain: 'none', color: '#b7653f', count: 6 },
      { name: '课名牌', w: 120, h: 40, grain: 'horizontal', color: '#3f6b63', count: 6 },
      { name: '藏书签', w: 40, h: 150, grain: 'vertical', color: '#6b5a8e', count: 4 },
      { name: '小方印', w: 55, h: 55, grain: 'none', color: '#a8763e', count: 5 },
    ],
  },
  {
    key: 'preset-b',
    name: '练习板 B · 工作台边料',
    boards: [
      {
        name: '工作台边板',
        w: 750,
        h: 480,
        notches: [{ corner: 'br', w: 120, h: 90 }],
        holes: [{ x: 60, y: 60, w: 150, h: 100 }],
      },
      {
        name: '短边板',
        w: 480,
        h: 300,
        notches: [{ corner: 'tl', w: 70, h: 70 }],
        holes: [],
      },
      {
        name: '窄长条',
        w: 320,
        h: 180,
        notches: [],
        holes: [],
      },
    ],
    types: [
      { name: '长条课牌', w: 180, h: 45, grain: 'horizontal', color: '#3f6b63', count: 6 },
      { name: '方牌', w: 70, h: 70, grain: 'none', color: '#b7653f', count: 8 },
      { name: '竖纹签', w: 45, h: 140, grain: 'vertical', color: '#6b5a8e', count: 6 },
      { name: '小名牌', w: 100, h: 35, grain: 'horizontal', color: '#a8763e', count: 4 },
    ],
  },
]

export function loadPreset(key: string) {
  const preset = PRESETS.find((p) => p.key === key) ?? PRESETS[0]
  pid = 0
  const boards: Board[] = preset.boards.map((b, i) => ({
    ...JSON.parse(JSON.stringify(b)),
    id: `b${i + 1}`,
  }))
  const types: SignType[] = preset.types.map((t, i) => ({
    ...JSON.parse(JSON.stringify(t)),
    id: `t${i + 1}`,
  }))
  const placements: Placement[] = []
  const typesByIdLocal = new Map(types.map((t) => [t.id, t]))
  let boardCursor = 0
  for (const t of types) {
    const rot = allowedRotations(t.grain)[0]
    for (let i = 0; i < t.count; i++) {
      let spot: { x: number; y: number; board: Board } | null = null
      for (let k = 0; k < boards.length; k++) {
        const b = boards[(boardCursor + k) % boards.length]
        const s = findSpot(t, rot, b, placements, typesByIdLocal, 4, 2)
        if (s) {
          spot = { ...s, board: b }
          boardCursor = (boardCursor + k + 1) % boards.length
          break
        }
      }
      if (!spot) break
      placements.push({
        id: nextPlacementId(),
        typeId: t.id,
        boardId: spot.board.id,
        x: spot.x,
        y: spot.y,
        rot,
      })
    }
  }
  state.boards = boards
  state.types = types
  state.placements = placements
  state.kerf = 4
  state.selectedId = null
  state.selectedBoardId = boards[0]?.id ?? null
  state.cut = null
  state.session = null
  state.presetKey = preset.key
  toast('info', `已载入${preset.name}，共 ${placements.length} 块牌`)
}

export function resetToPreset() {
  loadPreset(state.presetKey)
}

/* -------------------------------- 持久化 -------------------------------- */

export function restore() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return false
    const data = JSON.parse(raw) as Partial<Snapshot> & { presetKey?: string; pid?: number }
    if (!data.boards?.length || !data.types?.length) return false
    state.boards = data.boards
    state.types = data.types
    state.placements = data.placements ?? []
    state.kerf = data.kerf ?? 4
    state.presetKey = data.presetKey ?? PRESET_KEY
    state.selectedBoardId = state.boards[0]?.id ?? null
    pid = data.pid ?? state.placements.length + 10
    return true
  } catch {
    return false
  }
}

function persist() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        boards: state.boards,
        types: state.types,
        placements: state.placements,
        kerf: state.kerf,
        presetKey: state.presetKey,
        pid,
      }),
    )
  } catch {
    /* 忽略隐私模式等存储失败 */
  }
}

let persistTimer: number | undefined
function schedulePersist() {
  window.clearTimeout(persistTimer)
  persistTimer = window.setTimeout(persist, 250)
}

watch(
  () => [state.boards, state.types, state.placements, state.kerf, state.presetKey],
  schedulePersist,
  { deep: true },
)

/* ------------------------------ 展示小工具 ------------------------------ */

export function typeLabel(t: SignType): string {
  return `${t.name}`
}

export function boardSummary(board: Board): string {
  const signs = state.placements.filter((p) => p.boardId === board.id).length
  return `${formatMm(board.w)} × ${formatMm(board.h)} mm · ${signs} 块牌`
}

export function boardOriginLabel(board: Board): string | null {
  if (!board.derivedFrom) return null
  const d = board.derivedFrom
  const side = { left: '左侧', right: '右侧', top: '上侧', bottom: '下侧' }[d.direction]
  return `由「${d.boardName}」${side}切出 ${formatMm(d.thickness)} mm`
}

export function issueSummary(issues: Issue[]): string {
  return issues.map((i) => i.message).join('；')
}

export function grainHint(g: SignType['grain']): string {
  if (g === 'none') return '无纹向，四个方向都能放'
  if (g === 'horizontal') return '横纹，只能 0° / 180°'
  return '竖纹，只能 90° / 270°'
}

export function grainBadge(t: SignType): string {
  return t.grain === 'none' ? '无纹向' : t.grain === 'horizontal' ? '横纹' : '竖纹'
}

export function clampZoom(z: number): number {
  return clamp(Math.round(z * 100) / 100, 0.25, 1.2)
}

export function grainOkFor(rot: Orientation, t: SignType): boolean {
  return grainOk(rot, t.grain)
}
