import { reactive } from 'vue'

export type LayerId = 'panel' | 'card' | 'shell' | 'control'

export const LAYER_ORDER: LayerId[] = ['panel', 'card', 'shell', 'control']

export const LAYER_LABEL: Record<LayerId, string> = {
  panel: '面板容器',
  card: '卡片层',
  shell: '组件外壳',
  control: '内部控件',
}

export interface LayerConfig {
  /** 捕获：外层先收到再往里传 */
  capture: boolean
  /** 只收一次 */
  once: boolean
  /** 阻止继续传递 stopPropagation */
  stop: boolean
  /** 阻止默认动作 preventDefault */
  prevent: boolean
}

export interface StepRecord {
  order: number
  phase: '捕获' | '目标' | '冒泡'
  layerId: LayerId
  cardName: string
  notes: string[]
}

export interface Operation {
  id: number
  time: string
  input: string
  cardName: string
  targetDesc: string
  pathDesc: string[]
  /** 这次事件经过的层（外 → 里） */
  chain: LayerId[]
  steps: StepRecord[]
  defaultActions: string[]
  activated: string
  clickPos: { x: number; y: number } | null
}

function defaultConfigs(): Record<LayerId, LayerConfig> {
  const blank = (): LayerConfig => ({ capture: false, once: false, stop: false, prevent: false })
  return { panel: blank(), card: blank(), shell: blank(), control: blank() }
}

function describeNode(n: unknown): string {
  if (n instanceof Window) return 'window'
  if (n instanceof Document) return 'document'
  if (n instanceof Element) {
    const tag = n.tagName.toLowerCase()
    const layer = (n as HTMLElement).dataset?.layer
    const text = (n.textContent ?? '').trim().slice(0, 10)
    let s = `<${tag}>`
    if (layer) s += `（${LAYER_LABEL[layer as LayerId] ?? layer}）`
    if (text && (tag === 'button' || tag === 'a')) s += `「${text}」`
    return s
  }
  return String(n)
}

export function createPanelStore(panelName: string) {
  const configs = reactive(defaultConfigs())

  const state = reactive({
    operations: [] as Operation[],
    /** 曾经消耗过 once 的层（key: 层@卡片），元素重挂后监听器会重新注册，这里留档说明 */
    consumedEver: [] as string[],
    resetToken: 0,
    locked: false,
    cardPresent: true,
    clickMarks: {} as Record<string, { x: number; y: number }>,
    openCounts: {} as Record<string, number>,
    selectedOpId: 0,
  })

  let rootEl: HTMLElement | null = null
  let currentEvent: Event | null = null
  let currentOp: Operation | null = null
  let stepOrder = 0
  let opId = 0
  let lastInput = '指针'

  function setRoot(el: HTMLElement | null) {
    rootEl = el
  }

  function noteInput(t: string) {
    lastInput = t
  }

  function markConsumed(key: string) {
    if (!state.consumedEver.includes(key)) state.consumedEver.push(key)
  }

  function recordStep(e: Event, layerId: LayerId, cardName: string, notes: string[]) {
    if (e !== currentEvent) beginOperation(e)
    const op = currentOp!
    const phase = e.eventPhase === 1 ? '捕获' : e.eventPhase === 2 ? '目标' : '冒泡'
    const step: StepRecord = { order: ++stepOrder, phase, layerId, cardName, notes: [...notes] }
    // 模拟真实页面的 bug：事件冒泡到卡片层 = 卡片被连带打开
    if (layerId === 'card' && e.eventPhase === 3) {
      step.notes.push('→ 卡片被连带打开 ✦')
      state.openCounts[cardName] = (state.openCounts[cardName] ?? 0) + 1
    }
    op.steps.push(step)
  }

  function beginOperation(e: Event) {
    currentEvent = e
    const path = (e.composedPath ? e.composedPath() : []) as unknown[]
    const cardEl = path.find((n): n is HTMLElement => n instanceof HTMLElement && !!n.dataset.card)
    const cardName = cardEl?.dataset.card ?? '（卡片外）'
    let clickPos: { x: number; y: number } | null = null
    // detail > 0 区分指针点击与键盘触发的 click
    if (e instanceof MouseEvent && e.detail > 0 && cardEl) {
      const r = cardEl.getBoundingClientRect()
      clickPos = { x: Math.round(e.clientX - r.left), y: Math.round(e.clientY - r.top) }
      state.clickMarks[cardName] = clickPos
    }
    const op: Operation = {
      id: ++opId,
      time:
        new Date().toLocaleTimeString('zh-CN', { hour12: false }) +
        '.' +
        String(Date.now() % 1000).padStart(3, '0'),
      input: lastInput,
      cardName,
      targetDesc: describeNode(e.target),
      pathDesc: path.map(describeNode),
      chain: LAYER_ORDER.filter((l) =>
        path.some((n) => n instanceof HTMLElement && n.dataset.layer === l),
      ),
      steps: [],
      defaultActions: [],
      activated: '',
      clickPos,
    }
    currentOp = op
    state.operations.unshift(op)
    if (state.operations.length > 50) state.operations.pop()
    state.selectedOpId = op.id
    setTimeout(() => finalize(op, e, path), 0)
  }

  function finalize(op: Operation, e: Event, path: unknown[]) {
    const acts: string[] = []
    const anchor = path.find((n): n is HTMLAnchorElement => n instanceof HTMLAnchorElement)
    const btn = path.find((n): n is HTMLButtonElement => n instanceof HTMLButtonElement)
    if (btn) acts.push(`按钮被激活：${describeNode(btn)}`)
    if (anchor) {
      acts.push(
        e.defaultPrevented
          ? `链接默认跳转被阻止（href="${anchor.getAttribute('href')}"）`
          : `链接默认跳转发生：地址栏 hash → ${anchor.getAttribute('href')}`,
      )
    }
    op.activated = btn ? describeNode(btn) : anchor ? describeNode(anchor) : op.targetDesc
    const stopped = op.steps.find((s) => s.notes.some((n) => n.includes('阻止继续传递')))
    if (stopped) acts.push(`事件在「${LAYER_LABEL[stopped.layerId]}」被截断，更外层未收到`)
    if (!op.steps.length) acts.push('没有任何层收到这次事件')
    op.defaultActions = acts
  }

  /** 重演上一次操作：对同一个控件再触发一次同样的点击 */
  function replay() {
    const last = state.operations[0]
    if (!last || !rootEl) return
    const ctrl = rootEl.querySelector(`[data-card="${last.cardName}"] [data-layer="control"]`)
    if (ctrl instanceof HTMLElement) {
      lastInput = '重演'
      ctrl.click()
    }
  }

  function toggleCard() {
    state.cardPresent = !state.cardPresent
  }

  function reset() {
    Object.assign(configs, defaultConfigs())
    state.operations = []
    state.consumedEver = []
    state.resetToken++
    state.locked = false
    state.cardPresent = true
    state.clickMarks = {}
    state.openCounts = {}
    state.selectedOpId = 0
    currentEvent = null
    currentOp = null
  }

  return {
    panelName,
    configs,
    state,
    setRoot,
    noteInput,
    markConsumed,
    recordStep,
    replay,
    toggleCard,
    reset,
  }
}

export type PanelStore = ReturnType<typeof createPanelStore>
