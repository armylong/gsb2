/**
 * 焦点工具: 焦点圈与关闭后还原共用。
 */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([disabled]):not([tabindex="-1"])',
].join(',')

/** 容器内当前真正可聚焦的元素, 按 DOM 顺序 */
export function getFocusable(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  )
}

/**
 * 关闭对话框后按优先级找落点:
 * 1. 记录的入口元素仍在页面里且可聚焦 -> 回入口
 * 2. 入口被选项收掉了 -> 调用方给的「还能继续操作」的兜底元素
 * 3. 都不行 -> 打开它的按钮
 *
 * inert 会沿祖先链继承且 element.inert 不反映继承状态, 无法靠读属性预判,
 * 因此对每个候选直接尝试 focus() 并验证 activeElement, 失败再试下一个。
 * 返回是否成功落地(用于调用方跨帧重试)。
 */
export function restoreFocus(
  entry: HTMLElement | null,
  fallback: HTMLElement | null,
  opener: HTMLElement | null,
): boolean {
  const candidates = [entry, fallback, opener]
  for (const el of candidates) {
    if (el && el.isConnected && isFocusable(el)) {
      // preventScroll: 自动聚焦不应触发浏览器的「滚入视图」,
      // 否则会在滚动锁生效前把页面拉回顶部, 破坏阅读位置
      el.focus({ preventScroll: true })
      if (document.activeElement === el) return true
    }
  }
  return false
}

function isFocusable(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled')) return false
  if (!el.isConnected) return false
  return el.matches(FOCUSABLE_SELECTOR) || el.tabIndex >= 0
}
