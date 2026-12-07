import { nextTick, reactive, readonly, watch } from 'vue'

/**
 * 对话框层栈。
 * 全局只有一个栈: 最后一个元素永远是当前最上层。
 * - 打开时注册、关闭时注销
 * - 栈变化后, 除最上层之外的所有层以及页面主体都打 `inert`,
 *   下层既不能点击也不能被 Tab 键访问
 */
export interface DialogLayer {
  id: number
  title: string
  kind: string
}

const layers = reactive<DialogLayer[]>([])
let seq = 0

/** 取一个本页生命周期内唯一的层 id */
export function nextLayerId(): number {
  seq += 1
  return seq
}

export function registerLayer(layer: DialogLayer): void {
  layers.push(layer)
  applyInert()
}

export function unregisterLayer(id: number): void {
  const idx = layers.findIndex((l) => l.id === id)
  if (idx !== -1) layers.splice(idx, 1)
  applyInert()
}

export function isTopLayer(id: number): boolean {
  return layers.length > 0 && layers[layers.length - 1].id === id
}

/**
 * 供对话框在 Teleport 面板真正挂载后的下一帧调用。
 * 面板的 data-dialog-layer 属性在 post watcher 之后才绑定,
 * 注册当下的 applyInert 拿不到正确的新面板, 需要挂载后补一次。
 */
export function syncInert(): void {
  applyInert()
}

/** 对话框演示提示区只读地观察栈状态, 不做任何写入 */
export function useDialogStack() {
  return { layers: readonly(layers) }
}

/**
 * 同步 inert 状态。
 * 打开/关闭/换层都会重算一遍, 保证任意时刻只有最上层是可交互的。
 * inert 是标准属性(HTMLElement), 同时屏蔽点击、Tab 焦点和辅助技术访问。
 */
function applyInert(): void {
  const page = document.querySelector<HTMLElement>('[data-app-root]')
  const panels = Array.from(
    document.querySelectorAll<HTMLElement>('[data-dialog-layer]'),
  )
  const topId = layers.length > 0 ? layers[layers.length - 1].id : null

  for (const panel of panels) {
    const active = Number(panel.dataset.dialogLayer) === topId
    panel.inert = !active
  }

  if (page) page.inert = layers.length > 0
}

/**
 * 注册/注销发生在 Teleport 面板实际挂载之前, 首次 applyInert 时
 * 新面板还不在 DOM 里; 等这一轮 DOM 更新完再同步一次,
 * 防止面板带着继承来的 inert 挂载导致焦点落不进去。
 */
watch(
  () => layers.length,
  () => {
    void nextTick(applyInert)
  },
  { flush: 'post' },
)
