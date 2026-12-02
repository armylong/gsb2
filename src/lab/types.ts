/** 实验室共享类型 */

export type PositionMode = 'static' | 'relative' | 'absolute' | 'fixed' | 'sticky'
export type OverflowMode = 'visible' | 'hidden' | 'auto' | 'scroll' | 'clip'
export type AdjustProp = 'zIndex' | 'position' | 'opacity' | 'transform' | 'overflow'

/** 变换状态：enabled=false 时输出 transform: none */
export interface TransformState {
  enabled: boolean
  tx: number
  ty: number
  scale: number
  rotate: number
}

/** 每个样例元素可被调整的层叠相关样式（全部通过内联样式即时生效） */
export interface LayerStyle {
  zIndex: number | 'auto'
  position: PositionMode
  opacity: number
  transform: TransformState
  overflow: OverflowMode
}

export interface LayerMeta {
  id: string
  /** 样例里显示的名字，同时出现在参照列表 */
  name: string
  /** 角色说明，如「浮层 / 提示框」「裁切容器」 */
  role: string
  /** 主题色 key，用于徽标与选中描边 */
  accent: 'indigo' | 'rose' | 'emerald' | 'amber' | 'sky' | 'violet' | 'slate'
  defaultStyle: LayerStyle
}

export interface LogEntry {
  id: number
  time: string
  targetId: string
  targetName: string
  prop: AdjustProp
  from: string
  to: string
  kind: 'context' | 'order' | 'clip' | 'none' | 'layout'
  title: string
  body: string
}

/** 参照列表里每一行 = 从选中元素往外的一层 */
export interface ChainRow {
  id: string
  name: string
  role: string
  isStage: boolean
  tag: string
  position: string
  zIndex: string
  opacity: string
  transform: string
  overflow: string
  isolation: string
  createsContext: boolean
  contextReasons: string[]
  /** 是否具备裁切后代的能力（overflow 非 visible） */
  clips: boolean
  /** 计算样式里实际的 overflow 值 */
  overflowUsed: string
  el: HTMLElement
}

export type Fate = 'top' | 'above' | 'behind' | 'clipped' | 'outside' | 'none'

export interface ProbeLayerState {
  id: string
  name: string
  accent: LayerMeta['accent']
  rectContains: boolean
  paintedOrder: number | null
  fate: Fate
  /** 压住它的最前层 id（叠在后面时） */
  blockerId?: string
  blockerName?: string
  /** 裁掉它的祖先 id */
  clipperId?: string
  clipperName?: string
  detail: string
}

export interface ProbeResult {
  /** 客户端坐标（滚动后依然准确） */
  clientX: number
  clientY: number
  /** 相对舞台左上角的坐标（用于十字准星） */
  stageX: number
  stageY: number
  topId: string | null
  topName: string | null
  /** 该点实际命中的样例层，按绘制顺序从前到后 */
  stack: { id: string; name: string }[]
  states: ProbeLayerState[]
  /** 一句话结论 */
  summary: string
  /** 探测点在视口外（页面/容器未滚动到位），此时不做胜负判定 */
  offscreen?: boolean
}

export interface CheckVerdict {
  pass: boolean | null
  topId: string | null
  topName: string | null
  detail: string
}

export interface CheckStep {
  label: string
  hint: string
  /** 执行这一步（通常是选中 + 改一个属性） */
  apply: () => void
  /** 该步骤是否已经达成（用于步骤打勾） */
  done: () => boolean
}

export interface CheckTask {
  title: string
  goal: string
  steps: CheckStep[]
  /** 判定用的锚点 data-anchor 值 */
  anchor: string
  /** 检查通过时，锚点处最前的样例层 id；不指定则只汇报 */
  expectTopId?: string
  passText: string
  failText: string
}
