// 全局画板状态：当前文档、视图、选择、撤销/重做、所有编辑动作
import { reactive } from 'vue'
import { SCENE_PRESETS, getPreset } from './scenes'
import { applyPlan, type CorrectPlan } from './geometry'
import type {
  DocSnapshot,
  GroupId,
  Selection,
  ToolId,
  ViewTransform,
} from './types'

export interface WorkingDoc extends DocSnapshot {
  paper: { w: number; h: number }
}

export interface EndpointLoc {
  pointId?: string
  x: number
  y: number
}

interface HistoryState {
  past: DocSnapshot[]
  future: DocSnapshot[]
}

let uidSeq = 1
export function newId(prefix: string): string {
  uidSeq += 1
  return `${prefix}${Date.now().toString(36)}${uidSeq.toString(36)}`
}

function snapshotDoc(d: WorkingDoc): DocSnapshot {
  return {
    horizonY: d.horizonY,
    vpX: { ...d.vpX },
    points: d.points.map((p) => ({ ...p })),
    edges: d.edges.map((e) => ({ ...e })),
  }
}

function docFromPreset(id: string): WorkingDoc {
  const p = getPreset(id)
  return {
    paper: { ...p.paper },
    horizonY: p.horizonY,
    vpX: { ...p.vpX },
    points: p.points.map((pt) => ({ ...pt })),
    edges: p.edges.map((e) => ({ ...e })),
  }
}

export const board = reactive({
  sceneId: SCENE_PRESETS[0].id,
  sceneName: SCENE_PRESETS[0].name,
  sceneBrief: SCENE_PRESETS[0].brief,
  doc: docFromPreset(SCENE_PRESETS[0].id) as WorkingDoc,
  /** 当前样稿的原始快照，用于重叠对照与一键重置 */
  original: snapshotDoc(SCENE_PRESETS[0]),
  view: { k: 1, ox: 0, oy: 0 } as ViewTransform,
  viewport: { w: 1100, h: 760 },
  tool: 'select' as ToolId,
  snap: true,
  showOriginal: true,
  showExtensions: true,
  groupOn: { A: true, B: true } as Record<GroupId, boolean>,
  selection: null as Selection,
  /** 鼠标在世界坐标中的位置（HUD） */
  cursorWorld: null as { x: number; y: number } | null,
  history: { past: [] as DocSnapshot[], future: [] as DocSnapshot[] } as HistoryState,
  toastMsg: '',
  toastTimer: 0 as ReturnType<typeof setTimeout> | 0,
  /** 加线工具的第一个端点（世界坐标或已吸附点） */
  lineFirst: null as EndpointLoc | null,
})

let gestureBefore: DocSnapshot | null = null

export function showToast(msg: string): void {
  board.toastMsg = msg
  if (board.toastTimer) clearTimeout(board.toastTimer)
  board.toastTimer = setTimeout(() => {
    board.toastMsg = ''
  }, 2800)
}

// ---------- 历史 ----------

function pushPast(snap: DocSnapshot): void {
  board.history.past.push(snap)
  if (board.history.past.length > 80) board.history.past.shift()
  board.history.future = []
}

function restoreSnapshot(snap: DocSnapshot): void {
  board.doc.horizonY = snap.horizonY
  board.doc.vpX = { ...snap.vpX }
  board.doc.points = snap.points.map((p) => ({ ...p }))
  board.doc.edges = snap.edges.map((e) => ({ ...e }))
}

/** 离散操作（分组、删除、修正、坐标输入提交等）：立即入栈 */
export function runHistory(mutate: (d: WorkingDoc) => void): void {
  pushPast(snapshotDoc(board.doc))
  mutate(board.doc)
}

/** 拖拽手势开始：记录操作前快照，移动过程中不入栈 */
export function beginGesture(): void {
  gestureBefore = snapshotDoc(board.doc)
}

/** 拖拽手势结束：只有文档真的变化才产生一条撤销记录 */
export function endGesture(): void {
  if (!gestureBefore) return
  const after = snapshotDoc(board.doc)
  const changed =
    after.horizonY !== gestureBefore.horizonY ||
    after.vpX.A !== gestureBefore.vpX.A ||
    after.vpX.B !== gestureBefore.vpX.B ||
    JSON.stringify(after.points) !== JSON.stringify(gestureBefore.points) ||
    JSON.stringify(after.edges) !== JSON.stringify(gestureBefore.edges)
  if (changed) pushPast(gestureBefore)
  gestureBefore = null
}

export function cancelGesture(): void {
  gestureBefore = null
}

export function undo(): void {
  const prev = board.history.past.pop()
  if (!prev) return
  board.history.future.push(snapshotDoc(board.doc))
  restoreSnapshot(prev)
  board.selection = null
  showToast('已撤销')
}

export function redo(): void {
  const next = board.history.future.pop()
  if (!next) return
  board.history.past.push(snapshotDoc(board.doc))
  restoreSnapshot(next)
  board.selection = null
  showToast('已重做')
}

export const canUndo = (): boolean => board.history.past.length > 0
export const canRedo = (): boolean => board.history.future.length > 0

// ---------- 样稿与对照 ----------

export function loadScene(id: string): void {
  const preset = getPreset(id)
  board.sceneId = id
  board.sceneName = preset.name
  board.sceneBrief = preset.brief
  board.doc = docFromPreset(id)
  board.original = snapshotDoc(preset)
  board.history.past = []
  board.history.future = []
  board.selection = null
  board.lineFirst = null
  requestAnimationFrame(() => fitView())
  showToast(`已载入样稿：${preset.name}`)
}

export function resetToOriginal(): void {
  if (JSON.stringify(snapshotDoc(board.doc)) === JSON.stringify(board.original)) {
    showToast('当前调整与原始样稿一致')
    return
  }
  runHistory((d) => {
    d.horizonY = board.original.horizonY
    d.vpX = { ...board.original.vpX }
    d.points = board.original.points.map((p) => ({ ...p }))
    d.edges = board.original.edges.map((e) => ({ ...e }))
  })
  board.selection = null
  showToast('已恢复为该样稿的原始草图（可撤销）')
}

// ---------- 视图 ----------

export function setViewport(w: number, h: number): void {
  board.viewport.w = w
  board.viewport.h = h
}

export function fitView(): void {
  const { w, h } = board.viewport
  const paper = board.doc.paper
  const pad = 84
  const k = Math.min((w - pad * 2) / paper.w, (h - pad * 2) / paper.h)
  board.view.k = Math.max(0.12, Math.min(3, k))
  board.view.ox = (w - paper.w * board.view.k) / 2
  board.view.oy = (h - paper.h * board.view.k) / 2 + 8
}

export function zoomAtScreen(sx: number, sy: number, factor: number): void {
  const v = board.view
  const wx = (sx - v.ox) / v.k
  const wy = (sy - v.oy) / v.k
  const k2 = Math.max(0.12, Math.min(10, v.k * factor))
  v.k = k2
  v.ox = sx - wx * k2
  v.oy = sy - wy * k2
}

export function zoomCenter(factor: number): void {
  zoomAtScreen(board.viewport.w / 2, board.viewport.h / 2, factor)
}

export function panBy(dx: number, dy: number): void {
  board.view.ox += dx
  board.view.oy += dy
}

export function screenToWorld(sx: number, sy: number): { x: number; y: number } {
  return {
    x: (sx - board.view.ox) / board.view.k,
    y: (sy - board.view.oy) / board.view.k,
  }
}

// ---------- 文档编辑动作 ----------

export function setTool(t: ToolId): void {
  board.tool = t
  board.lineFirst = null
}

export function select(sel: Selection): void {
  board.selection = sel
}

export function setHorizonY(y: number): void {
  board.doc.horizonY = Math.round(y * 100) / 100
}

export function commitHorizonY(y: number): void {
  const v = Math.max(-2000, Math.min(2000, y))
  if (Math.abs(v - board.doc.horizonY) < 1e-6) return
  runHistory((d) => {
    d.horizonY = Math.round(v * 100) / 100
  })
}

export function setVPX(g: GroupId, x: number): void {
  board.doc.vpX[g] = Math.round(x * 100) / 100
}

export function commitVPX(g: GroupId, x: number): void {
  const v = Math.max(-5000, Math.min(5000, x))
  if (Math.abs(v - board.doc.vpX[g]) < 1e-6) return
  runHistory((d) => {
    d.vpX[g] = Math.round(v * 100) / 100
  })
}

export function movePoint(id: string, x: number, y: number): void {
  const p = board.doc.points.find((pt) => pt.id === id)
  if (p) {
    p.x = Math.round(x * 10) / 10
    p.y = Math.round(y * 10) / 10
  }
}

export function assignEdgeGroup(edgeId: string, group: GroupId | null): void {
  const e = board.doc.edges.find((x) => x.id === edgeId)
  if (!e || e.group === group) return
  runHistory((d) => {
    const target = d.edges.find((x) => x.id === edgeId)
    if (target) target.group = group
  })
  showToast(group ? `边 ${edgeId} 已归入方向组 ${group}` : `边 ${edgeId} 已设为自由线`)
}

export function toggleForceCheck(edgeId: string): void {
  runHistory((d) => {
    const e = d.edges.find((x) => x.id === edgeId)
    if (e) e.forceCheck = !e.forceCheck
  })
}

export function deleteEdge(edgeId: string): void {
  const e = board.doc.edges.find((x) => x.id === edgeId)
  if (!e) return
  runHistory((d) => {
    d.edges = d.edges.filter((x) => x.id !== edgeId)
    const used = new Set<string>()
    for (const ed of d.edges) {
      used.add(ed.a)
      used.add(ed.b)
    }
    d.points = d.points.filter((p) => used.has(p.id))
  })
  if (board.selection?.kind === 'edge' && board.selection.id === edgeId) {
    board.selection = null
  }
  showToast(`已删除边 ${edgeId}（可撤销）`)
}

/** 加线工具：完成一条边；两端可引用已存在的吸附点 */
export function addLineEdge(a: EndpointLoc, b: EndpointLoc): boolean {
  const samePoint =
    a.pointId && b.pointId && a.pointId === b.pointId
  const tooClose =
    !a.pointId && !b.pointId && Math.hypot(a.x - b.x, a.y - b.y) < 6
  if (samePoint || tooClose) {
    showToast('两个端点重合，未创建线段')
    return false
  }
  runHistory((d) => {
    const resolve = (loc: EndpointLoc): string => {
      if (loc.pointId && d.points.some((p) => p.id === loc.pointId)) {
        return loc.pointId
      }
      const id = newId('pt')
      d.points.push({ id, x: Math.round(loc.x * 10) / 10, y: Math.round(loc.y * 10) / 10 })
      return id
    }
    const aid = resolve(a)
    const bid = resolve(b)
    if (aid === bid) return
    const id = newId('e')
    d.edges.push({ id, a: aid, b: bid, group: null, label: '新画直线' })
    board.selection = { kind: 'edge', id }
  })
  return true
}

export function applyCorrection(plan: CorrectPlan): void {
  if (plan.moves.length === 0) {
    showToast('没有需要移动的角点')
    return
  }
  runHistory((d) => {
    const next = applyPlan(snapshotDoc(d), plan)
    d.horizonY = next.horizonY
    d.vpX = { ...next.vpX }
    d.points = next.points
    d.edges = next.edges
  })
  showToast(`已按参照修正 ${plan.moves.length} 个角点（可撤销）`)
}
