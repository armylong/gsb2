import { reactive } from 'vue'

/** 演示页全局 UI 状态 */
export const ui = reactive({
  /** 右侧标注 / 控制面板是否打开 */
  panelOpen: true,
  /** 稿面宽度（px）；CSS 上 width: min(100%, draftWidth) */
  draftWidth: 880,
  /** 是否显示当前栏 / 裁剪边界的调试描边 */
  debugBounds: false,
  /** 展开的折叠说明 id 集合（Vue reactive Set 可用） */
  expandedFolds: new Set<string>(),
  /** 刚通过列表跳转定位的标注 id（驱动高亮脉冲） */
  flashAnnotationId: null as string | null,
  /** 列表中当前悬停 / 选中的标注 id */
  activeAnnotationId: null as string | null,
  /** 轻提示 */
  toast: '' as string
})

let toastTimer: ReturnType<typeof setTimeout> | null = null

export function showToast(message: string, duration = 2200): void {
  ui.toast = message
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    ui.toast = ''
    toastTimer = null
  }, duration)
}

export function toggleFold(foldId: string): void {
  if (ui.expandedFolds.has(foldId)) ui.expandedFolds.delete(foldId)
  else ui.expandedFolds.add(foldId)
}

/** 确保折叠已展开；返回是否发生了“从关闭到展开”的变化 */
export function ensureFoldOpen(foldId?: string): boolean {
  if (!foldId) return false
  if (ui.expandedFolds.has(foldId)) return false
  ui.expandedFolds.add(foldId)
  return true
}

let flashTimer: ReturnType<typeof setTimeout> | null = null

export function flashAnnotation(id: string, duration = 2000): void {
  ui.flashAnnotationId = id
  ui.activeAnnotationId = id
  if (flashTimer) clearTimeout(flashTimer)
  flashTimer = setTimeout(() => {
    if (ui.flashAnnotationId === id) ui.flashAnnotationId = null
  }, duration)
}
