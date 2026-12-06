/**
 * 全局退出键（Esc / 安卓返回键在桌面浏览器里的等价按键）层级栈。
 *
 * 任何“最上层覆盖物”（底部弹层、弹层内确认层）打开时注册一个 onEscape；
 * 按下 Escape 时只调用栈顶那一个，保证：
 *   确认层打开时 → 先关确认层；
 *   确认层关掉后再按 → 才关底部弹层。
 */

export interface EscapeLayer {
  id: number
  onEscape: () => void
}

const stack: EscapeLayer[] = []
let listenerBound = false
let layerSeq = 0

function handleKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' && event.key !== 'Esc') return
  const top = stack[stack.length - 1]
  if (!top) return
  event.preventDefault()
  event.stopPropagation()
  top.onEscape()
}

function ensureListener(): void {
  if (listenerBound || typeof document === 'undefined') return
  // capture 阶段优先于组件内可能存在的其它监听
  document.addEventListener('keydown', handleKeydown, true)
  listenerBound = true
}

/** 注册一层退出处理，返回注销函数。 */
export function pushEscapeLayer(onEscape: () => void): () => void {
  ensureListener()
  const layer: EscapeLayer = { id: ++layerSeq, onEscape }
  stack.push(layer)
  let removed = false
  return () => {
    if (removed) return
    removed = true
    const index = stack.findIndex((item) => item.id === layer.id)
    if (index >= 0) stack.splice(index, 1)
  }
}

/** 仅供测试 / 调试查看当前栈深度。 */
export function escapeStackDepth(): number {
  return stack.length
}
