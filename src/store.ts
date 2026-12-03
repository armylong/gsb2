/**
 * 全局轻量状态（reactive + computed），不引入 Pinia。
 * 排版结果、选区反查都由这里的 computed 派生，组件只负责渲染与发动作。
 */
import { computed, reactive } from 'vue'
import { computeLayout, traceSelection } from './lib/layout'
import { DEFAULT_SETTINGS, type LayoutSettings, type SourceRange } from './lib/types'
import { DEFAULT_TEXT, EXAMPLES, type ExampleText } from './lib/examples'

export interface AppState {
  text: string
  exampleId: string | null
  settings: LayoutSettings
  /** 是否启用 DP 自动避头尾挪格 */
  autoFix: boolean
  /** 主预览当前显示的帖（0 起） */
  activePage: number
  /** 最近定位的原稿字 raw offset（点格子 / 选区跳转时设置） */
  focusOffset: number | null
  focusNonce: number
  /** 原稿 textarea 框选区间 */
  sourceRange: SourceRange | null
  selectionNonce: number
  /** 打开的违规检查弹窗 key（Violation.key） */
  inspectKey: string | null
  printOpen: boolean
  /** 范字浅墨（描红）模式 */
  inkLight: boolean
}

export const state = reactive<AppState>({
  text: DEFAULT_TEXT,
  exampleId: EXAMPLES[0].id,
  settings: structuredClone(DEFAULT_SETTINGS),
  autoFix: false,
  activePage: 0,
  focusOffset: null,
  focusNonce: 0,
  sourceRange: null,
  selectionNonce: 0,
  inspectKey: null,
  printOpen: false,
  inkLight: false,
})

/** 当前排法（文本 / 设置 / 自动调整任一变化都会重算） */
export const layout = computed(() => computeLayout(state.text, state.settings, state.autoFix))

/** 原稿选区 -> 跨列反查 */
export const selectionTrace = computed(() => traceSelection(layout.value, state.sourceRange))

/** 检查弹窗里的违规（自动调整后可能已消失 -> 组件展示「已解决」） */
export const inspectViolation = computed(() =>
  state.inspectKey ? layout.value.violations.find((v) => v.key === state.inspectKey) ?? null : null,
)

export function loadExample(ex: ExampleText): void {
  state.text = ex.text
  state.exampleId = ex.id
  state.sourceRange = null
  state.focusOffset = null
  state.activePage = 0
  state.inspectKey = null
}

export function updateText(text: string): void {
  state.text = text
  state.exampleId = null
}

/** 点格子 / 反查跳转：把焦点字记下来，并切到它所在的帖 */
export function setFocusOffset(offset: number | null): void {
  state.focusOffset = offset
  state.focusNonce += 1
  if (offset != null) {
    const loc = layout.value.offsetMap.get(offset)
    if (loc) state.activePage = loc.pageIndex
  }
}

export function setSourceRange(range: SourceRange | null): void {
  state.sourceRange = range
  state.selectionNonce += 1
  if (range && range.end > range.start) {
    const trace = traceSelection(layout.value, range)
    if (trace && trace.pages.length > 0) state.activePage = trace.pages[0]
  }
}

export function openViolation(key: string): void {
  state.inspectKey = key
}

export function closeInspector(): void {
  state.inspectKey = null
}

export function jumpToPage(page: number): void {
  const max = layout.value.pages.length - 1
  state.activePage = Math.min(Math.max(0, page), Math.max(0, max))
}

export function toggleAutoFix(force?: boolean): void {
  state.autoFix = force ?? !state.autoFix
}

export function setMerge(key: keyof LayoutSettings['merges'], value: boolean): void {
  state.settings.merges[key] = value
}

export function resetSettings(): void {
  state.settings = structuredClone(DEFAULT_SETTINGS)
}

export function openPrint(): void {
  state.printOpen = true
}

export function closePrint(): void {
  state.printOpen = false
}
