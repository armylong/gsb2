import { reactive } from 'vue'

/**
 * 全页唯一状态源：普通视觉栏与对照视觉栏渲染同一组示例组件，
 * 任意一栏操作都会修改这里，另一栏随即得到相同结果。
 */

export type StageMode = 'normal' | 'contrast'
export type ViewKey = 'workbench' | 'recipes' | 'source'

export interface DrillFlags {
  /** 状态同色预设：把选中/开启/焦点/悬停等状态色压成同一个墨色 */
  collision: boolean
  /** 关闭图标填充：实心图形退化为轮廓，检验轮廓/文字兜底 */
  iconFillOff: boolean
  /** 边框套用系统颜色：所有边框改用 CanvasText */
  systemBorders: boolean
}

export interface AcceptanceState {
  view: ViewKey
  /** 窄屏时轮换显示的栏；宽屏两栏同显，此值不影响布局 */
  stage: StageMode
  /** 示例 1：二态开关（主开关，可操作） */
  switchMain: boolean
  /** 示例 2：标记组选中集合；core 为禁用且常选的探针项 */
  markers: Record<string, boolean>
  /** 示例 3：警告字段（课程时长，字符串以便输入非数字） */
  duration: string
  /** 示例 4：短清单当前项 id */
  currentLessonId: string
  /** 页面演练开关（测试注入，不是课程页真实样式） */
  drills: DrillFlags
}

const DEFAULT_MARKERS: Record<string, boolean> = {
  vue: true,
  ts: true,
  a11y: false,
  css: false,
  workshop: false,
  core: true,
}

export function defaultState(): AcceptanceState {
  return {
    view: 'workbench',
    stage: 'normal',
    switchMain: false,
    markers: { ...DEFAULT_MARKERS },
    duration: '90',
    currentLessonId: 'l2',
    drills: { collision: false, iconFillOff: false, systemBorders: false },
  }
}

export const acceptance = reactive<AcceptanceState>(defaultState())

/** 一键回到仓库约定的初始组合（每类剧本的“从头复现”基线）。 */
export function resetAll() {
  Object.assign(acceptance, defaultState())
}

export function setView(view: ViewKey) {
  acceptance.view = view
}

export function setStage(stage: StageMode) {
  acceptance.stage = stage
}

export function toggleMarker(id: string) {
  acceptance.markers[id] = !acceptance.markers[id]
}

export function setDrill<K extends keyof DrillFlags>(key: K, value: boolean) {
  acceptance.drills[key] = value
}

/** 剧本起点补丁：精确恢复一组可复现的状态组合。 */
export interface RecipePatch {
  switchMain?: boolean
  markers?: Record<string, boolean>
  duration?: string
  currentLessonId?: string
  drills?: Partial<DrillFlags>
  view?: ViewKey
  stage?: StageMode
}

export function applyRecipe(patch: RecipePatch) {
  if (patch.switchMain !== undefined) acceptance.switchMain = patch.switchMain
  if (patch.markers) acceptance.markers = { ...patch.markers }
  if (patch.duration !== undefined) acceptance.duration = patch.duration
  if (patch.currentLessonId !== undefined) acceptance.currentLessonId = patch.currentLessonId
  if (patch.drills) Object.assign(acceptance.drills, patch.drills)
  if (patch.stage) acceptance.stage = patch.stage
  if (patch.view) acceptance.view = patch.view
  else acceptance.view = 'workbench'
}
