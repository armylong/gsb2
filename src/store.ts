// 全局编辑状态（单例 composable）
import { computed, reactive, ref } from 'vue'
import type { ProofSettings, Pt, RepeatParams, Shape, TileRef, ToolId, UnitDef } from './types'
import { buildPreset, UNIT_SIZE } from './presets'
import { clampToUnit, pairAcrossEdges, snapshot } from './geometry'

let uid = 100
const nextId = () => `u${++uid}`

const unit = reactive<UnitDef>(buildPreset('mismatch'))

const repeat = reactive<RepeatParams>({
  pitchX: UNIT_SIZE,
  pitchY: UNIT_SIZE,
  rule: 'none',
})

const proof = reactive<ProofSettings>({
  width: 640,
  height: 480,
  originX: 0,
  originY: 0,
  showSeams: true,
})

const tool = ref<ToolId>('select')
const selectedShapeId = ref<string | null>(null)
const selectedPoint = ref<{ shapeId: string; index: number } | null>(null)
/** 预览里点选的某片 */
const selectedTile = ref<TileRef | null>(null)
/** 接缝表中选中的边 */
const highlightedEdge = ref<{ edge: 'left' | 'right' | 'top' | 'bottom'; at: number } | null>(null)
const showAdjacency = ref(false)

/** 预览某片时，该片来自单元的哪个形状（反查高亮） */
const hoverShapeId = ref<string | null>(null)

const newShapeStroke = ref('#2f3a45')
const newShapeWidth = ref(3)
const newShapeFill = ref('#3d7eae')

/** 叠看用两版快照：A=上次参数，B=本次；各自保留翻面规则 */
export interface ParamSnapshot {
  repeat: RepeatParams
  label: string
}
const snapA = ref<ParamSnapshot | null>(null)
const snapB = ref<ParamSnapshot | null>(null)
const compareOn = ref(false)

const selectedShape = computed<Shape | null>(
  () => unit.shapes.find((s) => s.id === selectedShapeId.value) ?? null,
)

const seamPairs = computed(() => pairAcrossEdges(unit))

export function useEditor() {
  function loadPreset(id: string) {
    const fresh = buildPreset(id)
    unit.size = fresh.size
    unit.markerColor = fresh.markerColor
    unit.shapes.splice(0, unit.shapes.length, ...fresh.shapes)
    selectedShapeId.value = null
    selectedPoint.value = null
    selectedTile.value = null
  }

  function selectShape(id: string | null) {
    selectedShapeId.value = id
    if (id === null) selectedPoint.value = null
  }

  function addShape(shape: Shape) {
    unit.shapes.push(shape)
    selectedShapeId.value = shape.id
  }

  function removeShape(id: string) {
    const i = unit.shapes.findIndex((s) => s.id === id)
    if (i >= 0) unit.shapes.splice(i, 1)
    if (selectedShapeId.value === id) {
      selectedShapeId.value = null
      selectedPoint.value = null
    }
  }

  function beginShape(closed: boolean, p: Pt): Shape {
    const shape: Shape = {
      id: nextId(),
      points: [clampToUnit(p, unit.size)],
      closed,
      stroke: newShapeStroke.value,
      strokeWidth: newShapeWidth.value,
      fill: closed ? newShapeFill.value : null,
    }
    addShape(shape)
    return shape
  }

  function appendPoint(shape: Shape, p: Pt) {
    shape.points.push(clampToUnit(p, unit.size))
  }

  function movePoint(shapeId: string, index: number, p: Pt) {
    const sh = unit.shapes.find((s) => s.id === shapeId)
    if (!sh) return
    sh.points[index] = clampToUnit(p, unit.size)
  }

  function deletePoint(shapeId: string, index: number) {
    const sh = unit.shapes.find((s) => s.id === shapeId)
    if (!sh) return
    if (sh.points.length <= (sh.closed ? 3 : 2)) {
      removeShape(shapeId)
      return
    }
    sh.points.splice(index, 1)
    if (selectedPoint.value?.shapeId === shapeId && selectedPoint.value.index === index) {
      selectedPoint.value = null
    }
  }

  function captureSnapshot(which: 'A') {
    snapA.value = { repeat: snapshot(repeat), label: labelOf(repeat) }
  }
  function refreshSnapshotB() {
    snapB.value = { repeat: snapshot(repeat), label: labelOf(repeat) }
  }
  function clearSnapshots() {
    snapA.value = null
    snapB.value = null
    compareOn.value = false
  }

  return {
    unit,
    repeat,
    proof,
    tool,
    selectedShapeId,
    selectedShape,
    selectedPoint,
    selectedTile,
    highlightedEdge,
    showAdjacency,
    hoverShapeId,
    newShapeStroke,
    newShapeWidth,
    newShapeFill,
    snapA,
    snapB,
    compareOn,
    seamPairs,
    loadPreset,
    selectShape,
    addShape,
    removeShape,
    beginShape,
    appendPoint,
    movePoint,
    deletePoint,
    captureSnapshot,
    refreshSnapshotB,
    clearSnapshots,
  }
}

function labelOf(r: RepeatParams): string {
  const ruleName: Record<string, string> = {
    none: '正放',
    half: '错半格',
    flipH: '水平翻面',
    flipV: '垂直翻面',
  }
  return `${ruleName[r.rule]} / 横距${r.pitchX} 纵距${r.pitchY}`
}
