// 可配置的五个 DOM 层（独立组件内部另有固定的内部监听，不在此列）
export type LayerId = 'window' | 'document' | 'stage' | 'card' | 'control'

// 阻止继续传递的三种策略
export type StopMode = 'none' | 'stop' | 'immediate'

export interface LayerConfig {
  /** 切换捕获阶段（先收到后处理）；关闭则在冒泡阶段处理 */
  capture: boolean
  /** 只收一次（addEventListener 的 once） */
  once: boolean
  /** 阻止默认动作（preventDefault） */
  preventDefault: boolean
  /** 阻止继续传递 */
  stop: StopMode
}

export type LayerConfigs = Record<LayerId, LayerConfig>

export type PhaseName = 'capture' | 'target' | 'bubble'

export type InputKind = 'pointer' | 'keyboard' | 'replay-pointer' | 'replay-keyboard'

export interface Invocation {
  /** 配置监听序号，从 1 开始，只统计实际运行的 DOM/emit 监听 */
  order: number
  layer: LayerId | 'component-internal' | 'business'
  /** 监听挂在哪个节点上（currentTarget） */
  currentTarget: string
  phase: PhaseName
  /** Vue 组件自定义事件（emit）通道，与原生 DOM 事件区分开 */
  kind: 'dom-listener' | 'vue-emit' | 'business-handler'
  note?: string
}

export interface PathNode {
  label: string
  layer: LayerId | 'component-internal' | null
  isTarget: boolean
  /** target 上的具体内部部件，例如 button 里的 span 文本 */
  part?: string
}

export interface BusinessAction {
  label: string
  detail: string
  /** 业务步骤序号，独立于监听序号 */
  at: number
}

export interface OperationRecord {
  id: number
  kind: InputKind
  at: number
  /** 最终激活的对象（event.target / click() 的接收者） */
  targetLabel: string
  /** 点到的内部部件（composedPath 最深处的元素） */
  innerPart: string
  /** 点击坐标（相对于舞台），键盘操作为 null */
  x: number | null
  y: number | null
  path: PathNode[]
  invocations: Invocation[]
  business: BusinessAction[]
  /** 锚点默认导航是否发生（hashchange 实证） */
  defaultNavHappened: boolean
  defaultNavPrevented: boolean
  defaultNavUrl: string | null
  /** stopPropagation 在哪一次调用处生效（用于流程图标注） */
  stoppedAtOrder: number | null
  /** 截断来源：配置层监听，还是组件/业务内部处理 */
  stoppedBy: 'layer' | 'internal' | null
  /** 重演所用的选择器 */
  replaySelector: string
  /** 重演标记 */
  isReplay: boolean
}

export interface ClickMark {
  opId: number
  x: number
  y: number
  kind: InputKind
}

export interface Preset {
  id: string
  name: string
  description: string
  configs: LayerConfigs
}

export const LAYER_ORDER: LayerId[] = ['window', 'document', 'stage', 'card', 'control']

export const LAYER_LABELS: Record<LayerId, string> = {
  window: 'window 层',
  document: 'document 层',
  stage: '舞台层',
  card: '卡片层',
  control: '控件层',
}

export function defaultLayerConfig(): LayerConfig {
  return { capture: false, once: false, preventDefault: false, stop: 'none' }
}

export function defaultLayerConfigs(): LayerConfigs {
  return {
    window: defaultLayerConfig(),
    document: defaultLayerConfig(),
    stage: defaultLayerConfig(),
    card: defaultLayerConfig(),
    control: defaultLayerConfig(),
  }
}

export function cloneConfigs(configs: LayerConfigs): LayerConfigs {
  return JSON.parse(JSON.stringify(configs)) as LayerConfigs
}

export const PRESETS: Preset[] = [
  {
    id: 'all-bubble',
    name: '全默认冒泡',
    description: '所有层都在冒泡阶段处理，观察从里到外的返回顺序',
    configs: defaultLayerConfigs(),
  },
  {
    id: 'capture-all',
    name: '全部先收到后处理',
    description: '所有层切到捕获阶段，观察从外到里的顺序',
    configs: {
      window: { capture: true, once: false, preventDefault: false, stop: 'none' },
      document: { capture: true, once: false, preventDefault: false, stop: 'none' },
      stage: { capture: true, once: false, preventDefault: false, stop: 'none' },
      card: { capture: true, once: false, preventDefault: false, stop: 'none' },
      control: { capture: true, once: false, preventDefault: false, stop: 'none' },
    },
  },
  {
    id: 'stop-at-card',
    name: '卡片层截断',
    description: '卡片层 stopPropagation，外层再也听不到按钮的点击',
    configs: {
      window: defaultLayerConfig(),
      document: defaultLayerConfig(),
      stage: defaultLayerConfig(),
      card: { capture: false, once: false, preventDefault: false, stop: 'stop' },
      control: defaultLayerConfig(),
    },
  },
  {
    id: 'link-blocked',
    name: '拦住链接默认动作',
    description: '控件层 preventDefault，链接不再跳转但监听照常运行',
    configs: {
      window: defaultLayerConfig(),
      document: defaultLayerConfig(),
      stage: defaultLayerConfig(),
      card: defaultLayerConfig(),
      control: { capture: false, once: false, preventDefault: true, stop: 'none' },
    },
  },
]
