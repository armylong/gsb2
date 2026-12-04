import type { CardContent, ContentSetId, FrameId, TierName } from '../types'

export interface CardRuntime {
  frame: FrameId
  cardId: string
  hasOverflow: boolean
  width: number
  tier: TierName
  contentSet: ContentSetId
}

export interface CardRegistry {
  report(report: CardRuntime): void
  locate(frame: FrameId, cardId: string): void
}

export const normalContent: CardContent[] = [
  {
    id: 'normal-card',
    imageLabel: '插画 01',
    imageTone: '#6d7fff',
    title: '季度运营简报：活动转化率连续三周回升',
    note: '附注 · 更新于 2 小时前 · 数据口径见附录',
    actionLabel: '查看详情',
  },
]

export const largeContent: CardContent[] = [
  {
    id: 'large-card',
    imageLabel: '插画 01（大字版）',
    imageTone: '#b065e8',
    title:
      '【大字版·超长标题】季度运营简报专题：活动转化率连续三周回升，新增跨渠道归因口径与逐渠道拆解明细',
    note: '附注（偏大字号）：更新于 2 小时前 · 数据口径、抽样规则与复核人详见附录 A.1 至 A.4',
    actionLabel: '查看完整季度运营简报并进入逐渠道明细',
  },
]

export function contentFor(set: ContentSetId): CardContent[] {
  return set === 'large' ? largeContent : normalContent
}
