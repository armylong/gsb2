/**
 * 把目标元素滚动到指定滚动容器的可视区域内（带留白）。
 * 用手工计算而不是 scrollIntoView：弹层里只有 .sheet-body 是滚动容器，
 * 操作区（footer）是 flex 兄弟节点，手工计算可以避免任何祖先容器被连带滚动，
 * 也能保证焦点行上下都有呼吸空间。
 */
export function revealElementWithin(
  scroller: HTMLElement,
  target: HTMLElement,
  padding = 16,
): void {
  const scrollRect = scroller.getBoundingClientRect()
  const targetRect = target.getBoundingClientRect()
  if (targetRect.width === 0 && targetRect.height === 0) return

  if (targetRect.top < scrollRect.top + padding) {
    scroller.scrollTop -= scrollRect.top + padding - targetRect.top
  } else if (targetRect.bottom > scrollRect.bottom - padding) {
    scroller.scrollTop += targetRect.bottom - (scrollRect.bottom - padding)
  }
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/** 找到元素自身或其内部第一个可聚焦控件。 */
export function findFocusable(root: HTMLElement): HTMLElement | null {
  if (root.matches(FOCUSABLE_SELECTOR)) return root
  return root.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
}

/** 简单的 Tab 焦点圈禁：把 Tab 限制在 dialog 根节点内。 */
export function trapTab(event: KeyboardEvent, root: HTMLElement): void {
  if (event.key !== 'Tab') return
  const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  )
  if (items.length === 0) return
  const first = items[0]!
  const last = items[items.length - 1]!
  const active = document.activeElement
  if (event.shiftKey && (active === first || !root.contains(active))) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && active === last) {
    event.preventDefault()
    first.focus()
  }
}
