export type TierName = 'compact' | 'comfy' | 'wide'

export interface Breakpoints {
  /** 容器宽度 >= b1 时从 compact 进入 comfy */
  b1: number
  /** 容器宽度 >= b2 时从 comfy 进入 wide（要求 b2 > b1） */
  b2: number
}

export type ContentSetId = 'normal' | 'large'

export interface CardContent {
  id: string
  imageLabel: string
  imageTone: string
  title: string
  note: string
  actionLabel: string
}

export type FrameId = 'outer' | 'inner' | 'viewport'

export interface OverflowReport {
  frame: FrameId
  cardId: string
  hasOverflow: boolean
  width: number
  tier: TierName
  contentSet: ContentSetId
}

export interface Scenario {
  name: string
  breakpoints: Breakpoints
  contentSet: ContentSetId
  outerWidth: number
  innerWidth: number
  iframeWidth: number
  note: string
  /** 预设场景自带的预期落档，用于验收时自动核对 */
  expectations?: {
    outer: TierName
    inner: TierName
  }
  /**
   * 载入后把指定边界吸附到某容器卡片的实测内容宽度，
   * 用来稳定复现“宽度刚好等于边界”，不受面板内边距影响。
   */
  snap?: {
    boundary: 'b1' | 'b2'
    frame: FrameId
  }
}

/** 导出 / 自动保存的工作台状态 */
export interface WorkbenchState {
  app: 'cq-workbench'
  version: 1
  breakpoints: Breakpoints
  contentSet: ContentSetId
  widths: {
    outer: number
    inner: number
    iframe: number
  }
}
