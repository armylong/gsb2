/**
 * 核对单数据模型。屏幕上的核对单预览、下载的 HTML 文件和
 * node 脚本输出都从这一个 buildReport 结果出发, 三处口径一致。
 */

import type {
  Finding,
  LayoutPlan,
  ReportBlockRow,
  ReportModel,
  ReportWindow,
  WindowMeasurement,
} from '@/engine/types'
import { computeFindings } from './findings'
import { blockLabel, blockOrdinal, KIND_LABEL, ruleSummary } from './labels'
import { themeFor, widthPresetLabel } from './themes'
import type { EmailDoc } from './types'

export interface ReportWindowInput {
  windowId: 'A' | 'B'
  sourceLabel: string
  plan: LayoutPlan
  measurement: WindowMeasurement
  hiddenBlockIds: ReadonlySet<string>
}

export interface BuildReportArgs {
  title: string
  modeLabel: string
  revision: number
  doc: EmailDoc
  windows: ReportWindowInput[]
  generatedAt?: string
}

export function buildReport(args: BuildReportArgs): ReportModel {
  const windows: ReportWindow[] = args.windows.map((input) => {
    const { plan, measurement } = input
    const windowLabel = `${input.windowId} 窗 · ${input.sourceLabel} · ${widthPresetLabel(plan.bodyWidthPx)} · ${plan.env.baseFontSizePx}px`
    const findings = computeFindings({
      windowId: input.windowId,
      windowLabel,
      plan,
      measurement,
    })
    const rows: ReportBlockRow[] = plan.blocks.map((item) => {
      const blockFindings = findings.filter((finding) => finding.blockId === item.block.id)
      const measured = measurement.blocks[item.block.id]
      const placement = item.visible
        ? item.placement
        : ({ status: 'hidden', reason: item.hiddenReason ?? '未展示' } as const)
      return {
        blockId: item.block.id,
        label: blockLabel(item.block),
        kindLabel: KIND_LABEL[item.block.kind],
        ordinal: blockOrdinal(args.doc.blocks, item.block.id),
        placement,
        xPx: item.xPx,
        yPx: measured?.yPx ?? item.topPx,
        widthPx: item.widthPx,
        heightPx: measured?.heightPx ?? item.heightPx,
        effectiveFontPx: item.baseFontPx,
        imageMode: item.imageMode,
        imageAlt: item.imageAlt,
        fallbacks: item.fallbacks,
        findings: blockFindings,
        hiddenInPreview: input.hiddenBlockIds.has(item.block.id),
        positionSource: measurement.source,
      }
    })
    return {
      windowId: input.windowId,
      windowLabel,
      sourceLabel: input.sourceLabel,
      env: plan.env,
      rulesSummary: ruleSummary(plan.env.rules),
      themeLabel: themeFor(plan.env.theme).label,
      plan,
      measurement,
      rows,
      findings,
      hiddenBlockIds: [...input.hiddenBlockIds],
    }
  })

  const comparison = args.doc.blocks.map((block) => {
    const find = (window: ReportWindow | undefined): ReportBlockRow | null =>
      window?.rows.find((row) => row.blockId === block.id) ?? null
    return {
      blockId: block.id,
      label: blockLabel(block),
      a: find(windows[0]),
      b: find(windows[1]),
    }
  })

  return {
    title: args.title,
    generatedAt: args.generatedAt ?? new Date().toISOString(),
    modeLabel: args.modeLabel,
    revision: args.revision,
    docId: args.doc.id,
    docVariant: args.doc.variant,
    originalLabel: '原稿',
    draftLabel: '修改稿',
    windows,
    comparison,
  }
}

/** 未测量时的兜底: 直接使用规划结果, 保证核对单永远有位置。 */
export function fallbackMeasurement(plan: LayoutPlan): WindowMeasurement {
  const blocks: WindowMeasurement['blocks'] = {}
  for (const item of plan.blocks) {
    blocks[item.block.id] = { ...item.estimated }
  }
  return {
    signature: plan.signature,
    source: 'estimate',
    blocks,
    columnOverflowPx: plan.columnOverflowPx,
  }
}



export type { Finding, LayoutPlan, ReportBlockRow, ReportWindow }
