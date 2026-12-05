import { nextTick } from 'vue'

/** 把键盘焦点送到左侧目录中某一行（页或章），并在长目录里就近滚动可见 */
export function focusRow(id: string | null | undefined): void {
  if (!id) return
  nextTick(() => {
    const el = document.getElementById(`toc-row-${id}`)
    if (el instanceof HTMLElement) {
      el.focus({ preventScroll: true })
      el.scrollIntoView({ block: 'nearest' })
    }
  })
}

/** 查询目录容器内当前所有可见行（按 DOM 顺序），用于方向键移动焦点 */
export function queryTreeRows(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-row-id]'))
}
