import { onBeforeUnmount } from 'vue'
import { anchorFromRange } from '../lib/selection'
import {
  openToolbar,
  hideToolbar,
  closeToolbar,
  toolbar,
  requestToolbarFocus
} from '../stores/toolbar'
import { annotateActive } from '../actions/session'
import { showToast } from '../stores/ui'

const TOOLBAR_SELECTOR = '#selection-toolbar'

const NAV_KEYS = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown'
])

function isInsideToolbar(node: EventTarget | null): boolean {
  if (!(node instanceof Element)) return false
  return !!node.closest(TOOLBAR_SELECTOR)
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  const el =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  return !!el?.closest(
    'button, a, input, textarea, select, [contenteditable="true"], [data-no-select]'
  )
}

/**
 * 全局选区捕获：
 * - 鼠标 / 触屏：指针手势结束（pointerup）后才提交选区并打开工具条，
 *   长按与拖动原生手柄的过程中不弹条；
 * - 键盘：Shift+方向键等选字动作在 keyup 后提交；
 * - 快捷键：Alt+T 唤起/聚焦工具条，Alt+A 直接标注，Esc 取消并归还焦点；
 * - 点到工具条以外的位置（含面板、折叠按钮、页面空白）立即收起旧工具条；
 * - 连续两次选区以最后一次提交的锚点为准（openToolbar 整体替换会话）。
 *
 * @param getRoot 选区所属的演示稿根元素（只有其中的选区才触发）
 */
export function setupSelectionCapture(getRoot: () => HTMLElement | null): void {
  let pointerActive = false
  let pointerOnControl = false
  let commitQueued = false

  /** 读取当前 Selection，转锚点并打开 / 替换工具条；返回是否成功 */
  function commitSelection(): boolean {
    const root = getRoot()
    const sel = window.getSelection()
    if (!root || !sel || sel.isCollapsed || sel.rangeCount === 0) return false
    const range = sel.getRangeAt(0)
    if (!root.contains(range.startContainer) && !root.contains(range.endContainer)) {
      return false
    }
    const anchor = anchorFromRange(range)
    if (!anchor) return false
    // 注意：传入 cloneRange，避免后续 Selection 变化影响定位读取
    openToolbar({
      anchor,
      range: range.cloneRange(),
      mode: 'selection',
      color: toolbar.color
    })
    return true
  }

  function scheduleCommit(): void {
    if (commitQueued) return
    commitQueued = true
    requestAnimationFrame(() => {
      commitQueued = false
      // 再延一个宏任务，确保 pointerup 后浏览器已落定最终选区
      setTimeout(commitSelection, 0)
    })
  }

  function onPointerDown(e: PointerEvent): void {
    if (isInsideToolbar(e.target)) return
    // 点击工具条以外的任何位置：旧工具条立即收起
    if (toolbar.visible) hideToolbar()
    pointerActive = true
    pointerOnControl = isInteractiveTarget(e.target)
  }

  function onPointerUp(): void {
    if (!pointerActive) return
    pointerActive = false
    if (pointerOnControl) return
    scheduleCommit()
  }

  function onPointerCancel(): void {
    pointerActive = false
  }

  function onKeyUp(e: KeyboardEvent): void {
    if (isInsideToolbar(e.target)) return
    if (isInteractiveTarget(e.target)) return
    if (e.key === 'Shift' || NAV_KEYS.has(e.key)) {
      scheduleCommit()
    }
  }

  function onKeyDown(e: KeyboardEvent): void {
    const targetEl = e.target instanceof Element ? e.target : null
    const typing = !!targetEl?.closest('input, textarea, select, [contenteditable="true"]')

    if (e.key === 'Escape' && toolbar.visible) {
      e.preventDefault()
      e.stopPropagation()
      closeToolbar(true)
      return
    }

    if (typing) return

    // Alt/Option + T：用当前选区唤起工具条，并把焦点送进主按钮
    if (e.code === 'KeyT' && e.altKey) {
      e.preventDefault()
      const ok = commitSelection()
      if (ok) requestToolbarFocus()
      else showToast('请先选中一段文字（鼠标拖选，或 Shift + 方向键）')
      return
    }

    // Alt/Option + A：对当前选区直接执行标注
    if (e.code === 'KeyA' && e.altKey) {
      e.preventDefault()
      if (!toolbar.visible || toolbar.mode !== 'selection') {
        commitSelection()
      }
      if (toolbar.visible && toolbar.mode === 'selection') {
        void annotateActive(toolbar.color)
      } else {
        showToast('请先选中一段文字再标注')
      }
    }
  }

  document.addEventListener('pointerdown', onPointerDown)
  document.addEventListener('pointerup', onPointerUp)
  document.addEventListener('pointercancel', onPointerCancel)
  document.addEventListener('keyup', onKeyUp)
  document.addEventListener('keydown', onKeyDown, true)

  onBeforeUnmount(() => {
    document.removeEventListener('pointerdown', onPointerDown)
    document.removeEventListener('pointerup', onPointerUp)
    document.removeEventListener('pointercancel', onPointerCancel)
    document.removeEventListener('keyup', onKeyUp)
    document.removeEventListener('keydown', onKeyDown, true)
  })
}
