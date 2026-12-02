import { reactive } from 'vue'
import type { HighlightColor, SelectionAnchor, ToolbarMode } from '../types'

/**
 * 工具条会话状态。
 * Range 与焦点元素是 DOM 对象，不放进 reactive（避免被深度代理），
 * 用模块级变量持有；定位组件通过 getActiveRange() 读取。
 */
export const toolbar = reactive({
  visible: false,
  mode: 'selection' as ToolbarMode,
  /** 当前会话锚点（连续换选区时整体替换，永远以“这一刻”为准） */
  anchor: null as SelectionAnchor | null,
  /** annotation 模式下对应的标注 id */
  annId: null as string | null,
  /** 新标注默认颜色 */
  color: 'amber' as HighlightColor,
  /** 定位版本号：变化时 SelectionToolbar 重新计算位置 */
  version: 0,
  /** 请求聚焦主按钮的计数（Alt+T 唤起后把焦点送进工具条） */
  focusNonce: 0
})

let activeRange: Range | null = null
let returnFocusEl: HTMLElement | null = null

export function getActiveRange(): Range | null {
  return activeRange
}

export function getReturnFocusEl(): HTMLElement | null {
  return returnFocusEl
}

export interface OpenToolbarOptions {
  anchor: SelectionAnchor
  range: Range
  mode?: ToolbarMode
  annId?: string | null
  color?: HighlightColor
  /** 是否记录当前焦点元素，供 Esc / 完成后归还 */
  captureFocus?: boolean
}

/** 打开（或用新选区替换）工具条 */
export function openToolbar(opts: OpenToolbarOptions): void {
  if (opts.captureFocus !== false && !returnFocusEl) {
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== document.body) {
      returnFocusEl = active
    }
  }
  activeRange = opts.range
  toolbar.anchor = opts.anchor
  toolbar.mode = opts.mode ?? 'selection'
  toolbar.annId = opts.annId ?? null
  if (opts.color) toolbar.color = opts.color
  toolbar.visible = true
  toolbar.version += 1
}

/** 仅刷新定位（滚动 / 布局变化时由组件内部监听触发，这里也供外部调用） */
export function bumpToolbarPosition(): void {
  if (toolbar.visible) toolbar.version += 1
}

/** 请求把焦点移到工具条主按钮 */
export function requestToolbarFocus(): void {
  toolbar.focusNonce += 1
}

/**
 * 关闭工具条。
 * @param restoreFocus 是否把焦点还给打开前的元素（Esc / 取消场景）
 */
export function closeToolbar(restoreFocus = false): void {
  const el = returnFocusEl
  toolbar.visible = false
  toolbar.anchor = null
  toolbar.annId = null
  activeRange = null
  returnFocusEl = null
  if (restoreFocus && el && el.isConnected) {
    // 等一帧，确保 v-if 卸载后再聚焦
    requestAnimationFrame(() => el.focus({ preventScroll: true }))
  }
}

/** 不归还焦点的关闭（点击外部、动作完成后自行管理焦点） */
export function hideToolbar(): void {
  toolbar.visible = false
  toolbar.anchor = null
  toolbar.annId = null
  activeRange = null
  returnFocusEl = null
}
