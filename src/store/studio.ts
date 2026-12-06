import { computed, reactive } from 'vue'
import {
  alignmentOffset,
  cloneRings,
  findFreeSpot,
  frontMarkDeltaDeg,
  frontMarkShiftMm,
  itemLabel,
  itemSegments,
  offsetForShift,
  planCircumferenceChange,
  round1,
} from '../core/geometry'
import { DEFAULT_SAMPLE_ID, SAMPLE_BOXES, findSample } from '../core/samples'
import type { BoxSample, ItemKind, LayerMode, PaperLayer, PendingChange, RingBand, RingItem, Selection } from '../types'

interface Snapshot {
  circumference: number
  rings: RingBand[]
}

interface Toast {
  text: string
  tone: 'info' | 'warn'
}

interface State {
  sampleId: string
  sampleName: string
  note: string
  featured: boolean
  circumference: number
  rings: RingBand[]
  rotation: number
  back: boolean
  layerMode: LayerMode
  selection: Selection | null
  activeRingId: string
  pending: PendingChange | null
  pendingBase: Snapshot | null
  lastUndo: Snapshot | null
  toast: Toast | null
  tab: 'studio' | 'print'
  circMode: 'keep' | 'spread'
}

const boot = findSample(DEFAULT_SAMPLE_ID)

const state = reactive<State>({
  sampleId: boot.id,
  sampleName: boot.name,
  note: boot.note,
  featured: Boolean(boot.featured),
  circumference: boot.circumference,
  rings: cloneRings(boot.rings),
  rotation: 0,
  back: false,
  layerMode: 'normal',
  selection: null,
  activeRingId: boot.rings[0].id,
  pending: null,
  pendingBase: null,
  lastUndo: null,
  toast: null,
  tab: 'studio',
  circMode: 'keep',
})

let toastTimer: ReturnType<typeof setTimeout> | null = null

function say(text: string, tone: 'info' | 'warn' = 'info'): void {
  state.toast = { text, tone }
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    state.toast = null
  }, 3400)
}

const sample = computed<BoxSample>(() => ({
  id: state.sampleId,
  name: state.sampleName,
  subtitle: '',
  note: state.note,
  circumference: state.circumference,
  featured: state.featured,
  rings: state.rings,
}))

const displayRings = computed<RingBand[]>(() => (state.pending ? state.pending.rings : state.rings))
const displayCircumference = computed(() => (state.pending ? state.pending.newC : state.circumference))
const ghostRings = computed<RingBand[] | null>(() => (state.pending ? state.pendingBase?.rings ?? null : null))
const ghostCircumference = computed(() =>
  state.pending ? state.pendingBase?.circumference ?? state.circumference : state.circumference,
)

const activeRing = computed<RingBand | undefined>(
  () => displayRings.value.find((ring) => ring.id === state.activeRingId) ?? displayRings.value[0],
)

const selectedRing = computed<RingBand | undefined>(() => {
  if (!state.selection) return undefined
  return displayRings.value.find((ring) => ring.id === state.selection!.ringId)
})

const selectedItem = computed<RingItem | undefined>(() => {
  if (!state.selection || !selectedRing.value) return undefined
  return selectedRing.value.items.find((item) => item.id === state.selection!.itemId)
})

const selectedSegments = computed(() => {
  if (!selectedItem.value || !selectedRing.value) return null
  return itemSegments(selectedItem.value, displayCircumference.value, selectedRing.value.overlap)
})

const overlapMap = computed<Record<string, number>>(() => {
  const map: Record<string, number> = {}
  for (const ring of displayRings.value) {
    for (const item of ring.items) {
      const seg = itemSegments(item, displayCircumference.value, ring.overlap)
      const under = seg.baseUnder.reduce((sum, r) => sum + r.s1 - r.s0, 0)
      const flap = seg.flap.reduce((sum, r) => sum + r.s1 - r.s0, 0)
      map[item.id] = under + flap
    }
  }
  return map
})

const enteredIds = computed<Set<string>>(() => {
  const set = new Set<string>()
  if (state.pending) for (const row of state.pending.report.entered) set.add(row.itemId)
  return set
})

const shiftedIds = computed<Set<string>>(() => {
  const set = new Set<string>()
  if (state.pending && state.pending.report.mode === 'spread') {
    for (const row of state.pending.report.entered) set.add(row.itemId)
    for (const row of state.pending.report.exited) set.add(row.itemId)
  }
  return set
})

const markDelta = computed<number | null>(() => {
  if (displayRings.value.length < 2) return null
  return frontMarkDeltaDeg(displayRings.value[0], displayRings.value[1], displayCircumference.value)
})

const markShift = computed<number | null>(() => {
  if (displayRings.value.length < 2) return null
  return frontMarkShiftMm(displayRings.value[0], displayRings.value[1], displayCircumference.value)
})

function loadSample(id: string, options: { rotation?: number } = {}): void {
  const next = findSample(id)
  state.sampleId = next.id
  state.sampleName = next.name
  state.note = next.note
  state.featured = Boolean(next.featured)
  state.circumference = next.circumference
  state.rings = cloneRings(next.rings)
  state.activeRingId = next.rings[0].id
  state.selection = null
  state.pending = null
  state.pendingBase = null
  state.lastUndo = null
  state.rotation = options.rotation ?? 0
  state.back = false
  state.layerMode = 'normal'
  say(`已切换到「${next.name}」`)
}

function resetSample(): void {
  const next = findSample(state.sampleId)
  state.circumference = next.circumference
  state.rings = cloneRings(next.rings)
  state.activeRingId = next.rings[0].id
  state.selection = null
  state.pending = null
  state.pendingBase = null
  state.lastUndo = null
  state.rotation = 0
  state.back = false
  state.layerMode = 'normal'
  say('已恢复样品的初始纸面')
}

function previewCircumference(nextC: number, mode?: 'keep' | 'spread'): void {
  const effectiveMode = mode ?? state.circMode
  const base = state.pendingBase ?? { circumference: state.circumference, rings: cloneRings(state.rings) }
  const plan = planCircumferenceChange(base.rings, base.circumference, nextC, effectiveMode)
  if (Math.abs(nextC - base.circumference) < 0.5) {
    state.pending = null
    state.pendingBase = null
    return
  }
  state.pendingBase = base
  state.pending = plan.pending
}

function setPendingMode(mode: 'keep' | 'spread'): void {
  state.circMode = mode
  if (!state.pending || !state.pendingBase) return
  const plan = planCircumferenceChange(state.pendingBase.rings, state.pendingBase.circumference, state.pending.newC, mode)
  state.pending = plan.pending
}

function applyPending(): void {
  if (!state.pending) {
    say('当前没有待应用的改动', 'warn')
    return
  }
  state.lastUndo = state.pendingBase
    ? { circumference: state.pendingBase.circumference, rings: cloneRings(state.pendingBase.rings) }
    : null
  const newC = state.pending.newC
  state.circumference = newC
  state.rings = cloneRings(state.pending.rings)
  state.pending = null
  state.pendingBase = null
  say(`已应用：周长 ${newC} mm`)
}

function cancelPending(): void {
  if (!state.pending) return
  state.pending = null
  state.pendingBase = null
  say('已取消改动，纸面和预览恢复原来的对应')
}

function undoLast(): void {
  if (!state.lastUndo) {
    say('没有可撤销的周长改动', 'warn')
    return
  }
  state.circumference = state.lastUndo.circumference
  state.rings = cloneRings(state.lastUndo.rings)
  state.lastUndo = null
  state.pending = null
  state.pendingBase = null
  state.selection = null
  say(`已撤销，周长回到 ${state.circumference} mm`)
}

function editRing(ringId: string, patch: Partial<Pick<RingBand, 'name' | 'height' | 'overlap' | 'offset'>>): void {
  const ring = state.rings.find((band) => band.id === ringId)
  if (!ring) return
  if (patch.height !== undefined) patch = { ...patch, height: Math.max(12, Math.min(160, patch.height)) }
  if (patch.overlap !== undefined) patch = { ...patch, overlap: Math.max(0, Math.min(state.circumference - 20, patch.overlap)) }
  if (state.pending) {
    const pendingRing = state.pending.rings.find((band) => band.id === ringId)
    if (pendingRing && 'offset' in patch) {
      pendingRing.offset = patch.offset!
      ring.offset = patch.offset!
      return
    }
    say('先应用或取消周长预览，再改圈体尺寸', 'warn')
    return
  }
  Object.assign(ring, patch)
  if (patch.offset !== undefined) {
    const label = ring.items.length ? ring.name : ring.name
    say(`${label} 的安装偏开量改为 ${round1(patch.offset)} mm`)
  }
}

function setOffset(ringId: string, offset: number): void {
  editRing(ringId, { offset: round1(offset) })
}

function alignFrontMarks(ringId: string): void {
  const first = displayRings.value[0]
  if (!first) return
  editRing(ringId, { offset: alignmentOffset(first, displayRings.value.find((r) => r.id === ringId) ?? first, displayCircumference.value) })
  say('已把这一圈的正面标记与上圈对齐')
}

function setMarkShift(ringId: string, shiftMm: number): void {
  const first = displayRings.value[0]
  if (!first) return
  editRing(ringId, { offset: offsetForShift(first, shiftMm) })
  say(`这一圈正面标记相对上圈偏开 ${round1(shiftMm)} mm`)
}

function setActiveRing(ringId: string): void {
  state.activeRingId = ringId
}

function select(ringId: string, itemId: string, origin: Selection['origin'], layer?: PaperLayer): void {
  state.selection = { ringId, itemId, origin, layer }
  state.activeRingId = ringId
}

function clearSelection(): void {
  state.selection = null
}

function editItem(ringId: string, itemId: string, patch: Partial<RingItem>): void {
  const apply = (rings: RingBand[]): void => {
    const ring = rings.find((band) => band.id === ringId)
    const item = ring?.items.find((it) => it.id === itemId)
    if (!ring || !item) return
    Object.assign(item, patch)
    // 保证图案不出纸面、不出圈高
    const total = state.circumference + ring.overlap
    item.w = Math.min(Math.max(4, item.w), total)
    item.h = Math.min(Math.max(3, item.h), ring.height)
    item.s = Math.min(Math.max(0, item.s), Math.max(0, total - item.w))
    item.t = Math.min(Math.max(0, item.t), Math.max(0, ring.height - item.h))
  }
  apply(state.rings)
  if (state.pending) apply(state.pending.rings)
}

let itemSeq = 0

function addItem(kind: ItemKind, ringId?: string): void {
  const rings = displayRings.value
  const ring = rings.find((band) => band.id === (ringId ?? state.activeRingId)) ?? rings[0]
  if (!ring) return
  itemSeq += 1
  const id = `${ring.id}-n${Date.now().toString(36)}${itemSeq}`
  const C = displayCircumference.value
  const item: RingItem =
    kind === 'text'
      ? {
          id,
          kind,
          s: findFreeSpot(ring, C, ring.overlap, 54),
          t: Math.max(2, round1(ring.height * 0.45)),
          w: 54,
          h: Math.min(12, Math.max(6, round1(ring.height * 0.24))),
          text: 'NEW 01',
          color: '#22313f',
        }
      : kind === 'arrow'
        ? {
            id,
            kind,
            s: findFreeSpot(ring, C, ring.overlap, 32),
            t: Math.max(2, round1(ring.height * 0.34)),
            w: 32,
            h: Math.min(11, Math.max(5, round1(ring.height * 0.2))),
            color: '#c2410c',
            dir: 1,
          }
        : {
            id,
            kind,
            s: findFreeSpot(ring, C, ring.overlap, 26),
            t: Math.max(2, round1(ring.height * 0.2)),
            w: 26,
            h: Math.min(18, Math.max(8, round1(ring.height * 0.35))),
            color: '#0f766e',
          }
  ring.items.push(item)
  state.activeRingId = ring.id
  state.selection = { ringId: ring.id, itemId: id, origin: 'flat' }
  say(`在${ring.name}上加了一段${kind === 'text' ? '短字' : kind === 'arrow' ? '方向箭头' : '色块'}`)
}

function removeItem(ringId: string, itemId: string): void {
  for (const rings of [state.rings, state.pending?.rings]) {
    if (!rings) continue
    const ring = rings.find((band) => band.id === ringId)
    if (ring) ring.items = ring.items.filter((item) => item.id !== itemId)
  }
  if (state.selection?.itemId === itemId) state.selection = null
  say('已删除这段图案')
}

function moveItem(ringId: string, itemId: string, s: number, t: number, w?: number): void {
  const patch: Partial<RingItem> = { s: round1(s), t: round1(t) }
  if (w !== undefined) patch.w = round1(Math.max(4, w))
  editItem(ringId, itemId, patch)
}

function setRotation(deg: number): void {
  let next = ((deg + 180) % 360 + 360) % 360 - 180
  state.rotation = round1(next)
}

function rotateBy(delta: number): void {
  setRotation(state.rotation + delta)
}

function setBack(value: boolean): void {
  state.back = value
}

function setLayerMode(mode: LayerMode): void {
  state.layerMode = mode
  // 切层显示时取消“某一段”的焦点，避免两种高亮打架
  if (state.selection?.layer) state.selection = { ...state.selection, layer: undefined }
}

/** 把物体所在角度转到镜头正前；背面观察时相位差 180°，转动角相应加 180 */
function rotationForAngle(angleDeg: number, back: boolean): number {
  return angleDeg - (back ? 0 : 180)
}

function focusItem(ringId: string, itemId: string): void {
  const ring = displayRings.value.find((band) => band.id === ringId)
  const item = ring?.items.find((it) => it.id === itemId)
  if (!ring || !item) return
  const C = displayCircumference.value
  const center = item.s + item.w / 2
  const angleDeg = ((center - ring.offset) / C) * 360
  setRotation(rotationForAngle(angleDeg, state.back))
  state.selection = { ringId, itemId, origin: 'box' }
  say(`已把「${itemLabel(item)}」转到正对镜头的位置`)
}

function focusSeam(ringId?: string): void {
  const ring = displayRings.value.find((band) => band.id === (ringId ?? state.activeRingId)) ?? displayRings.value[0]
  if (!ring) return
  const C = displayCircumference.value
  // 纸尾边（s=C）与纸头边（s=0）落在同一个角度，把它转到镜头正前
  const angleDeg = ((0 - ring.offset) / C) * 360
  setRotation(rotationForAngle(angleDeg, state.back))
  state.layerMode = 'xray'
  say('接缝已转到镜头正前，透视下可以检查跨缝的两段')
}

function gotoLeadMark(ringId?: string): void {
  const ring = displayRings.value.find((band) => band.id === (ringId ?? state.activeRingId)) ?? displayRings.value[0]
  if (!ring) return
  const C = displayCircumference.value
  const angleDeg = ((0 - ring.offset) / C) * 360
  setRotation(rotationForAngle(angleDeg, state.back))
  say(state.back ? '打头标记已转到镜头正前（背面观察）' : '打头标记已转到正面正前')
}

function setTab(tab: 'studio' | 'print'): void {
  state.tab = tab
}

export function useStudio() {
  return {
    state,
    sample,
    displayRings,
    displayCircumference,
    ghostRings,
    ghostCircumference,
    activeRing,
    selectedRing,
    selectedItem,
    selectedSegments,
    overlapMap,
    enteredIds,
    shiftedIds,
    markDelta,
    markShift,
    loadSample,
    resetSample,
    previewCircumference,
    setPendingMode,
    applyPending,
    cancelPending,
    undoLast,
    editRing,
    setOffset,
    alignFrontMarks,
    setMarkShift,
    setActiveRing,
    select,
    clearSelection,
    editItem,
    addItem,
    removeItem,
    moveItem,
    setRotation,
    rotateBy,
    setBack,
    setLayerMode,
    focusItem,
    focusSeam,
    gotoLeadMark,
    setTab,
    say,
  }
}

export const SAMPLE_LIST = SAMPLE_BOXES
