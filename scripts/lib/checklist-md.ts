import type {
  Finding,
  LayoutPlan,
  ReportModel,
  WindowMeasurement,
} from '@/engine/types'
import { FALLBACK_LABEL, describePlacement, ruleSummary } from '@/engine/labels'

export interface ExtraScenario {
  key: string
  plan: LayoutPlan
  measurement: WindowMeasurement
  findings: Finding[]
}

export interface ChecklistMarkdownInput {
  report: ReportModel
  extras: ExtraScenario[]
}

function findingLine(finding: Finding): string {
  const tag = finding.severity === 'issue' ? '问题' : '说明'
  return `- **[${tag}] ${finding.title}**  \n  ${finding.detail}`
}

function blockTable(plan: LayoutPlan, measurement: WindowMeasurement): string {
  const rows = plan.blocks.map((item) => {
    const measured = measurement.blocks[item.block.id]
    const y = measured?.yPx ?? item.topPx
    const height = measured?.heightPx ?? item.heightPx
    const placement = describePlacement(
      item.visible
        ? item.placement
        : ({ status: 'hidden', reason: item.hiddenReason ?? '未展示' } as const),
    )
    const fallbacks =
      item.fallbacks.length > 0
        ? item.fallbacks.map((fallback) => FALLBACK_LABEL[fallback.kind]).join(' / ')
        : '—'
    return `| \`${item.block.id}\` | ${placement} | y=${y}px | ${item.widthPx}×${height}px | ${item.baseFontPx}px | ${fallbacks} |`
  })
  return [
    '| 版块 | 落位 | 位置 | 尺寸 | 字号 | 后备内容 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
  ].join('\n')
}

export function renderChecklistMarkdown(input: ChecklistMarkdownInput): string {
  const { report, extras } = input
  const lines: string[] = []
  lines.push(`# ${report.title}`)
  lines.push('')
  lines.push(
    `- 生成时间: ${report.generatedAt}`,
    `- 模式: ${report.modeLabel}`,
    `- 修改稿版本: r${report.revision}`,
    `- 文档: ${report.docId}`,
    '- 位置来源: 版式估算 (确定性折行模型; 网页端会用浏览器实测校正)',
  )
  lines.push('')

  for (const window of report.windows) {
    lines.push(`## ${window.windowLabel}`)
    lines.push('')
    lines.push(
      `- 内容来源: ${window.sourceLabel}`,
      `- 主题: ${window.themeLabel}`,
      `- 正文宽度: ${window.env.bodyWidthPx}px`,
      `- 阅读字号: ${window.env.baseFontSizePx}px`,
      `- 规则: ${window.rulesSummary}`,
    )
    lines.push('')
    lines.push(blockTable(window.plan, window.measurement))
    lines.push('')
    lines.push('### 问题与说明')
    lines.push('')
    if (window.findings.length === 0) lines.push('- 未发现折行/溢出类问题')
    else for (const finding of window.findings) lines.push(findingLine(finding))
    lines.push('')
  }

  lines.push('## 补充样例')
  lines.push('')
  for (const extra of extras) {
    lines.push(`### ${extra.key}`)
    lines.push('')
    lines.push(
      `- 正文宽度: ${extra.plan.bodyWidthPx}px`,
      `- 规则: ${ruleSummary(extra.plan.env.rules)}`,
      `- 横向溢出: ${extra.plan.columnOverflowPx}px`,
    )
    lines.push('')
    if (extra.findings.length === 0) lines.push('- 未发现折行/溢出类问题')
    else for (const finding of extra.findings) lines.push(findingLine(finding))
    lines.push('')
  }

  lines.push('## 两窗对照')
  lines.push('')
  lines.push('| 版块 | A 窗 | B 窗 |')
  lines.push('| --- | --- | --- |')
  for (const entry of report.comparison) {
    const fmt = (row: typeof entry.a) =>
      row
        ? `${describePlacement(row.placement)} y=${row.yPx}px, ${row.widthPx}×${row.heightPx}px`
        : '—'
    lines.push(`| \`${entry.blockId}\` | ${fmt(entry.a)} | ${fmt(entry.b)} |`)
  }
  lines.push('')
  lines.push(
    '> 主动关闭图片只是阅读选择, 不是版式故障; 核对单中记为"说明"。' +
      ' 自然折行同样属于可接受结果, 只有真正顶宽的替代文案才记为"问题"。',
  )
  lines.push('')
  return lines.join('\n')
}
