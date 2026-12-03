import { nextTick, onBeforeUnmount, onMounted } from 'vue'
import { audition } from '../audio/manager'

interface ListKeyboardOptions {
  /** 当前页面按顺序排列的可切换样音 id */
  getIds: () => string[]
  /** 切换前的页面联动（例如例句页先展开目标段落所在的组） */
  beforeSwitch?: (id: string) => void
}

/**
 * 列表键盘切换：↑ / ↓ 在本页词句之间移动，等价于点击对应条目的播放按钮，
 * 并把焦点移到该条目的控件上（焦点环 + 屏幕阅读器可感知）。
 * 输入控件（如进度条、文本框）聚焦时不拦截方向键，保留原生拖动。
 */
export function useListKeyboard(options: ListKeyboardOptions): void {
  async function onKeydown(e: KeyboardEvent): Promise<void> {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return

    const target = e.target as HTMLElement | null
    const tag = target?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return

    const ids = options.getIds()
    if (ids.length === 0) return
    e.preventDefault()

    const current = audition.state.activeId
    let idx = current ? ids.indexOf(current) : -1
    if (idx === -1) idx = e.key === 'ArrowDown' ? -1 : ids.length

    const nextIdx =
      e.key === 'ArrowDown' ? Math.min(ids.length - 1, idx + 1) : Math.max(0, idx - 1)
    const id = ids[nextIdx]
    options.beforeSwitch?.(id)
    await audition.play(id)
    await nextTick()
    document
      .querySelector<HTMLButtonElement>(`[data-audition-button="${CSS.escape(id)}"]`)
      ?.focus()
  }

  onMounted(() => window.addEventListener('keydown', onKeydown))
  onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
}
