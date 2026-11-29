import type {
  Block,
  BlockKind,
  FallbackUse,
  Placement,
  ReadingRules,
} from './types'

export const KIND_LABEL: Record<BlockKind, string> = {
  header: '抬头',
  note: '便签',
  'invite-card': '邀请函单栏',
  hero: '主视觉',
  button: '行动按钮',
  footer: '页脚',
}

/** 版块的稳定短标题, 用于编辑器、窗口角标和核对单。 */
export function blockLabel(block: Block): string {
  const value = (() => {
    switch (block.kind) {
      case 'header':
        return block.sender
      case 'note':
        return block.title || block.eyebrow
      case 'invite-card':
        return block.title || `第 ${block.column} 栏`
      case 'hero':
        return block.caption || '主视觉图'
      case 'button':
        return block.label
      case 'footer':
        return block.lines[0] || '页脚'
    }
  })()
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : KIND_LABEL[block.kind]
}

/** 位置角标: 编辑器里显示 "便签 #2" 这类稳定编号。 */
export function blockOrdinal(blocks: readonly Block[], blockId: string): number {
  return blocks.findIndex((block) => block.id === blockId) + 1
}

export function describePlacement(placement: Placement): string {
  switch (placement.status) {
    case 'rendered':
      return '正常显示'
    case 'pushed':
      return '下移至下方'
    case 'hidden':
      return '未展示'
  }
}

export function placementTag(placement: Placement): string {
  switch (placement.status) {
    case 'rendered':
      return '原位'
    case 'pushed':
      return '下移'
    case 'hidden':
      return '未展示'
  }
}

export const FALLBACK_LABEL: Record<FallbackUse['kind'], string> = {
  'alt-text': '替代文案',
  background: '背景色后备',
  'font-size': '字号后备',
  'image-omitted': '图片省略',
}

export const BACKGROUND_SOURCE_LABEL: Record<
  ReadingRules['backgroundSource'],
  string
> = {
  'inline-first': '行内优先',
  'inline-only': '只读行内',
  'outer-only': '只认外层',
}

export const IMAGE_POLICY_LABEL: Record<ReadingRules['images'], string> = {
  show: '显示图片',
  'hide-active': '主动关闭图片',
}

/** 一条规则的人话说明, 规则指南和核对单共用。 */
export interface RuleDoc {
  key: keyof ReadingRules
  title: string
  detail: string
}

export const RULE_DOCS: RuleDoc[] = [
  {
    key: 'trustOuterFontSize',
    title: '外层字号',
    detail:
      '关闭时, 邮件容器上声明的字号被忽略, 由窗口字号决定; 开启时, 外层字号覆盖窗口字号。',
  },
  {
    key: 'backgroundSource',
    title: '背景色来源',
    detail:
      '行内优先: 块内行内底色优先, 缺失时用外层背景; 只读行内: 没有行内底色就按透明; 只认外层: 忽略块内行内底色。',
  },
  {
    key: 'images',
    title: '图片',
    detail:
      '显示图片, 或模拟收件人主动关闭图片。关闭图片本身只是阅读选择, 不算版式故障。',
  },
  {
    key: 'stackColumnsOnNarrow',
    title: '窄栏双栏',
    detail:
      '窄栏放不下双栏时改为上下堆叠 (第二栏会下移); 关闭后保持并排, 可能出现横向溢出。',
  },
  {
    key: 'narrowMinFontScale',
    title: '最低字号',
    detail:
      '模拟部分客户端在窄栏下把正文提升到 16px, 会让折行位置发生变化。',
  },
  {
    key: 'showImageAltWhenHidden',
    title: '替代文案',
    detail:
      '图片关闭时是否用 alt 文案占位。关闭后, 仅靠图片传达信息的版块会完全消失。',
  },
]

export function ruleSummary(rules: ReadingRules): string {
  return [
    rules.trustOuterFontSize ? '认外层字号' : '认窗口字号',
    BACKGROUND_SOURCE_LABEL[rules.backgroundSource],
    IMAGE_POLICY_LABEL[rules.images],
    rules.stackColumnsOnNarrow ? '窄栏堆叠' : '双栏并排',
    rules.narrowMinFontScale ? '16px 最低字号' : '无最低字号',
    rules.showImageAltWhenHidden ? '显示替代文案' : '不显示替代文案',
  ].join(' · ')
}
