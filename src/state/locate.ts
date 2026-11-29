import type {
  Block,
  EditableField,
  EmailDoc,
  LayoutPlan,
  PlannedBlock,
  ReadingEnv,
} from '@/engine/types'
import { blockLabel, KIND_LABEL, placementTag, FALLBACK_LABEL } from '@/engine/labels'
import { widthPresetLabel } from '@/engine/themes'

export interface FieldSpec {
  key: EditableField
  label: string
  multiline: boolean
  /** 一行说明这个字段影响什么。 */
  hint: string
}

/** 每种块允许编辑的字段。没有列出的字段在 UI 里保持只读。 */
export function editableFields(block: Block): FieldSpec[] {
  switch (block.kind) {
    case 'header':
      return [
        { key: 'sender', label: '发件人', multiline: false, hint: '抬头第一行' },
        { key: 'meta', label: '时间/备注', multiline: false, hint: '抬头第二行' },
      ]
    case 'note':
      return [
        { key: 'eyebrow', label: '小标', multiline: false, hint: '便签顶部的小字' },
        { key: 'title', label: '标题', multiline: false, hint: '块标题' },
        { key: 'body', label: '正文', multiline: true, hint: '正文会按窗口宽度折行' },
        {
          key: 'imageAlt',
          label: '图片替代文案',
          multiline: true,
          hint: '关闭图片时用它占位; 太长会折行或超宽',
        },
      ]
    case 'invite-card':
      return [
        { key: 'title', label: '标题', multiline: false, hint: '栏目标题' },
        { key: 'body', label: '正文', multiline: true, hint: '正文会按栏宽折行' },
        {
          key: 'imageAlt',
          label: '图片替代文案',
          multiline: true,
          hint: '关闭图片时用它占位; 含长串会顶宽',
        },
      ]
    case 'hero':
      return [
        { key: 'caption', label: '图注', multiline: false, hint: '图片下方说明' },
        {
          key: 'imageAlt',
          label: '图片替代文案',
          multiline: true,
          hint: '关闭图片且不显示替代文案时整块会消失',
        },
      ]
    case 'button':
      return [
        { key: 'label', label: '按钮文案', multiline: false, hint: '窄栏下可能在按钮内换行' },
      ]
    case 'footer':
      return [{ key: 'lines', label: '页脚行', multiline: true, hint: '每行一条' }]
  }
}

export function fieldValue(block: Block, field: EditableField): string {
  const record = block as unknown as Record<string, unknown>
  const value = record[field]
  if (Array.isArray(value)) return value.join('\n')
  return typeof value === 'string' ? value : ''
}

export function canEditImage(block: Block): boolean {
  return block.kind === 'note' || block.kind === 'invite-card' || block.kind === 'hero'
}

export interface LocationSummary {
  windowId: 'A' | 'B'
  label: string
  sourceLabel: string
  envLabel: string
  placementText: string
  status: 'rendered' | 'pushed' | 'hidden'
  yPx: number | null
  heightPx: number | null
  source: 'dom' | 'estimate'
  /** 该块在本窗口用到的后备内容。 */
  fallbacks: string[]
}

export interface BlockLocation {
  block: Block
  title: string
  kindLabel: string
  ordinal: number
  windowA: LocationSummary
  windowB: LocationSummary
  /** 两窗落位是否不同 (下移/未展示/高度差)。 */
  diverged: boolean
}

export interface WindowContext {
  windowId: 'A' | 'B'
  label: string
  sourceLabel: string
  env: ReadingEnv
  plan: LayoutPlan
  /** 该窗口的实测; 未测量或签名过期时为 null。 */
  measurement: import('@/engine/types').WindowMeasurement | null
}

function summarize(
  context: WindowContext,
  blockId: string,
): LocationSummary {
  const planned: PlannedBlock | undefined = context.plan.blocks.find(
    (item) => item.block.id === blockId,
  )
  const measured = context.measurement?.blocks[blockId]
  if (!planned) {
    return {
      windowId: context.windowId,
      label: context.label,
      sourceLabel: context.sourceLabel,
      envLabel: widthPresetLabel(context.env.bodyWidthPx),
      placementText: '不在当前文档',
      status: 'hidden',
      yPx: null,
      heightPx: null,
      source: context.measurement?.source ?? 'estimate',
      fallbacks: [],
    }
  }
  const placement = planned.visible
    ? planned.placement
    : ({ status: 'hidden', reason: planned.hiddenReason ?? '未展示' } as const)
  const fallbackText = planned.fallbacks.map(
    (item) => `${FALLBACK_LABEL[item.kind]}: ${item.detail}`,
  )
  return {
    windowId: context.windowId,
    label: context.label,
    sourceLabel: context.sourceLabel,
    envLabel: widthPresetLabel(context.env.bodyWidthPx),
    placementText:
      placement.status === 'pushed'
        ? `下移到 ${Math.round(measured?.yPx ?? planned.topPx)}px`
        : placement.status === 'hidden'
          ? `未展示 (${placement.reason})`
          : placementTag(placement),
    status: placement.status,
    yPx: Math.round(measured?.yPx ?? planned.topPx),
    heightPx: Math.round(measured?.heightPx ?? planned.heightPx),
    source: context.measurement?.source ?? 'estimate',
    fallbacks: fallbackText,
  }
}

export function locateBlock(
  doc: EmailDoc,
  blockId: string,
  contextA: WindowContext,
  contextB: WindowContext,
): BlockLocation | null {
  const block = doc.blocks.find((item) => item.id === blockId)
  if (!block) return null
  const windowA = summarize(contextA, blockId)
  const windowB = summarize(contextB, blockId)
  const diverged =
    windowA.status !== windowB.status ||
    Math.abs((windowA.yPx ?? -1) - (windowB.yPx ?? -2)) > 1 ||
    (windowA.heightPx ?? 0) !== (windowB.heightPx ?? 0)
  return {
    block,
    title: blockLabel(block),
    kindLabel: KIND_LABEL[block.kind],
    ordinal: doc.blocks.findIndex((item) => item.id === blockId) + 1,
    windowA,
    windowB,
    diverged,
  }
}
