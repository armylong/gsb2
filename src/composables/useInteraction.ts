import { ref } from 'vue'

/**
 * 追踪一个示例区块内的键盘焦点与指针悬停，
 * 供 StateReadout 文字读数使用（状态不依赖颜色）。
 */
export function useInteraction() {
  const root = ref<HTMLElement | null>(null)
  const focused = ref(false)
  const hovered = ref(false)

  function onFocusIn() {
    focused.value = true
  }
  function onFocusOut(e: FocusEvent) {
    const next = e.relatedTarget as Node | null
    if (!root.value || !next || !root.value.contains(next)) {
      focused.value = false
    }
  }
  function onMouseEnter() {
    hovered.value = true
  }
  function onMouseLeave() {
    hovered.value = false
  }

  const handlers = {
    onFocusin: onFocusIn,
    onFocusout: onFocusOut,
    onMouseenter: onMouseEnter,
    onMouseleave: onMouseLeave,
  }

  return { root, focused, hovered, handlers }
}
