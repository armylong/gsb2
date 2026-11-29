/**
 * 核对单导出: 生成一个自带样式、内联图片、离线可看的 HTML 文件。
 * 内容包含: 生成时间、模式、两个窗口的完整条件 (规则/宽度/字号/主题)、
 * 每个版块的窗口内位置与落位状态、用到后备内容的说明, 以及问题清单。
 */

import { createSSRApp, h } from 'vue'
import { renderToString } from '@vue/server-renderer'
import type { ReportModel, ReportWindow, ReportBlockRow } from '@/engine/types'
import { FALLBACK_LABEL, describePlacement } from '@/engine/labels'
import MailSnapshot from '@/components/MailSnapshot.vue'
import { WIDTH_PRESETS } from '@/engine/themes'

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function renderRow(row: ReportBlockRow): string {
  const placement = describePlacement(row.placement)
  const fallbackList =
    row.fallbacks.length > 0
      ? row.fallbacks
          .map((item) => `<li>${escapeHtml(FALLBACK_LABEL[item.kind])} — ${escapeHtml(item.detail)}</li>`)
          .join('')
      : '<li class="none">未用到后备内容</li>'
  const findings =
    row.findings.length > 0
      ? row.findings
          .map(
            (finding) =>
              `<li class="finding ${finding.severity}">${escapeHtml(finding.title)}<br><span>${escapeHtml(finding.detail)}</span></li>`,
          )
          .join('')
      : ''
  return `
    <tr>
      <td class="cell-id"><code>${escapeHtml(row.blockId)}</code><br><span class="ordinal">#${row.ordinal}</span></td>
      <td class="cell-title"><strong>${escapeHtml(row.label)}</strong><br><span class="kind">${escapeHtml(row.kindLabel)}</span></td>
      <td class="cell-status status-${row.placement.status}">${escapeHtml(placement)}</td>
      <td class="cell-geom"><code>${row.xPx}, ${row.yPx}</code><br><span>${row.widthPx}×${row.heightPx}px</span></td>
      <td class="cell-font"><code>${row.effectiveFontPx}px</code></td>
      <td class="cell-img">${imageModeLabel(row)}<br><span>${row.imageAlt ? escapeHtml(row.imageAlt) : '—'}</span></td>
      <td class="cell-fallback"><ul>${fallbackList}</ul></td>
      <td class="cell-findings">${findings ? `<ul>${findings}</ul>` : '<span class="none">—</span>'}</td>
    </tr>`
}

function imageModeLabel(row: ReportBlockRow): string {
  switch (row.imageMode) {
    case 'shown':
      return '显示图片'
    case 'alt':
      return '替代文案'
    case 'omitted':
      return '无图片'
  }
}

async function renderWindowSnapshot(window: ReportWindow): Promise<string> {
  const plan = window.plan
  const app = createSSRApp({
    render: () =>
      h(MailSnapshot, {
        blocks: plan.blocks,
      }),
  })
  const inner = await renderToString(app)
  return `<div class="snapshot" style="width:${plan.bodyWidthPx}px;background:${escapeHtml(plan.bodyBackground)}">${inner}</div>`
}

export interface ChecklistAssets {
  /** 由 Vite 注入的邮件内容 CSS 文本。 */
  mailCss: string
}

export async function renderChecklistHtml(
  report: ReportModel,
  assets: ChecklistAssets,
): Promise<string> {
  const windowSections: string[] = []
  for (const window of report.windows) {
    const snapshot = await renderWindowSnapshot(window)
    const rows = window.rows.map(renderRow).join('')
    const findings = window.findings.length
      ? window.findings
          .map(
            (finding) =>
              `<li class="finding ${finding.severity}"><strong>${escapeHtml(finding.title)}</strong><br><span>${escapeHtml(finding.detail)}</span></li>`,
          )
          .join('')
      : '<li class="none">未发现折行/溢出类问题</li>'
    const preset = WIDTH_PRESETS.find((item) => item.widthPx === window.env.bodyWidthPx)
    windowSections.push(`
      <section class="window-block">
        <h2>${escapeHtml(window.windowLabel)}</h2>
        <table class="meta-table">
          <tr><th>内容来源</th><td>${escapeHtml(window.sourceLabel)}</td>
              <th>主题</th><td>${escapeHtml(window.themeLabel)}</td></tr>
          <tr><th>正文宽度</th><td>${window.env.bodyWidthPx}px${preset ? ` (${escapeHtml(preset.label)})` : ''}</td>
              <th>阅读字号</th><td>${window.env.baseFontSizePx}px</td></tr>
          <tr><th>规则</th><td colspan="3">${escapeHtml(window.rulesSummary)}</td></tr>
          <tr><th>位置来源</th><td colspan="3">${window.measurement.source === 'dom' ? '浏览器实测 (DOM)' : '版式估算'}</td></tr>
        </table>

        <h3>版块位置清单</h3>
        <table class="block-table">
          <thead>
            <tr>
              <th>版块 ID</th><th>标题</th><th>落位</th><th>位置 x,y / 尺寸</th>
              <th>字号</th><th>图片</th><th>后备内容</th><th>问题</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>

        <h3>问题与说明</h3>
        <ul class="finding-list">${findings}</ul>

        <h3>静态快照</h3>
        <p class="hint">快照按导出时的规则重排, 不依赖原页面; 角标标注版块 ID 与落位。</p>
        <div class="snapshot-frame">${snapshot}</div>
      </section>`)
  }

  const comparisonRows = report.comparison
    .map((entry) => {
      const fmt = (row: ReportBlockRow | null) =>
        row
          ? `${escapeHtml(describePlacement(row.placement))} · y=${row.yPx}px · ${row.widthPx}×${row.heightPx}px · ${row.effectiveFontPx}px`
          : '—'
      const diverged =
        entry.a &&
        entry.b &&
        (entry.a.placement.status !== entry.b.placement.status ||
          Math.abs(entry.a.yPx - entry.b.yPx) > 1 ||
          entry.a.heightPx !== entry.b.heightPx)
      return `<tr class="${diverged ? 'diverged' : ''}">
        <td><code>${escapeHtml(entry.blockId)}</code></td>
        <td>${escapeHtml(entry.label)}</td>
        <td>${fmt(entry.a)}</td>
        <td>${fmt(entry.b)}</td>
        <td>${diverged ? '两窗不同' : '一致'}</td>
      </tr>`
    })
    .join('')

  const issueTotal = report.windows.reduce(
    (sum, window) => sum + window.findings.filter((item) => item.severity === 'issue').length,
    0,
  )
  const noteTotal = report.windows.reduce(
    (sum, window) => sum + window.findings.filter((item) => item.severity === 'note').length,
    0,
  )

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(report.title)}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 32px 28px 64px;
    font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', 'Segoe UI', sans-serif;
    font-size: 14px;
    line-height: 1.55;
    color: #1c2127;
    background: #eef0f3;
  }
  main { max-width: 1180px; margin: 0 auto; }
  header.doc-head {
    background: #fff;
    border: 1px solid #d7dbe1;
    border-radius: 14px;
    padding: 20px 24px;
    margin-bottom: 20px;
  }
  header.doc-head h1 { margin: 0 0 6px; font-size: 20px; }
  .head-meta { display: flex; flex-wrap: wrap; gap: 6px 18px; font-size: 12px; color: #5b6470; }
  .head-meta strong { color: #1c2127; font-weight: 600; }
  .summary-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  .summary-chips span { padding: 3px 10px; border-radius: 999px; font-size: 12px; border: 1px solid transparent; }
  .chip-issue { background: #fdeee8; color: #b4451f; border-color: #f0cdbf; }
  .chip-note { background: #fbf5dc; color: #7a6a1f; border-color: #eadfb0; }
  .chip-ok { background: #e4f3ec; color: #216e4e; }
  section.window-block {
    background: #fff;
    border: 1px solid #d7dbe1;
    border-radius: 14px;
    padding: 20px 24px 24px;
    margin-bottom: 20px;
  }
  section.window-block h2 { margin: 0 0 12px; font-size: 17px; }
  section.window-block h3 { margin: 22px 0 8px; font-size: 14px; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  table.meta-table { margin-bottom: 8px; }
  table.meta-table th, table.meta-table td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #eef0f3; vertical-align: top; }
  table.meta-table th { width: 88px; color: #5b6470; font-weight: 600; }
  table.block-table th, table.block-table td {
    border: 1px solid #e3e6ea; padding: 6px 8px; text-align: left; vertical-align: top;
  }
  table.block-table thead th { background: #f6f7f9; font-size: 11.5px; color: #5b6470; }
  table.block-table ul { margin: 0; padding-left: 16px; }
  table.block-table li { margin: 1px 0; }
  .cell-geom code, .cell-font code, .cell-id code { font-size: 11.5px; }
  .cell-id .ordinal, .cell-title .kind, .cell-geom span, .cell-img span { font-size: 11px; color: #6b7280; }
  .status-rendered { color: #216e4e; font-weight: 600; }
  .status-pushed { color: #a0521a; font-weight: 600; }
  .status-hidden { color: #b4451f; font-weight: 600; }
  .none { color: #9aa4b0; }
  .finding-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .finding { padding: 8px 10px; border-radius: 8px; font-size: 12.5px; }
  .finding.issue { background: #fdeee8; color: #8f3515; }
  .finding.note { background: #fbf5dc; color: #6b5c15; }
  .finding span { color: #444c56; }
  .snapshot-frame { margin-top: 8px; padding: 14px; border: 1px solid #e3e6ea; border-radius: 10px; background: #f6f7f9; overflow: auto; }
  .snapshot { margin: 0 auto; border-radius: 10px; box-shadow: 0 0 0 1px rgba(0,0,0,.08); overflow: hidden; }
  .hint { margin: 0; font-size: 12px; color: #5b6470; }
  table.compare-table th, table.compare-table td { border: 1px solid #e3e6ea; padding: 6px 8px; text-align: left; font-size: 12px; }
  table.compare-table thead th { background: #f6f7f9; color: #5b6470; }
  tr.diverged td { background: #fff8e8; }
  .foot-note { font-size: 11.5px; color: #6b7280; margin-top: 10px; }
  @media print {
    body { background: #fff; padding: 0; }
    section.window-block, header.doc-head { border: none; padding: 12px 0; break-inside: avoid; }
    .snapshot-frame { break-inside: avoid; }
  }
  ${assets.mailCss}
</style>
</head>
<body>
<main>
  <header class="doc-head">
    <h1>${escapeHtml(report.title)}</h1>
    <div class="head-meta">
      <span>生成时间 <strong>${escapeHtml(formatDate(report.generatedAt))}</strong></span>
      <span>模式 <strong>${escapeHtml(report.modeLabel)}</strong></span>
      <span>修改稿版本 <strong>r${report.revision}</strong></span>
      <span>文档 <strong>${escapeHtml(report.docId)}</strong></span>
    </div>
    <div class="summary-chips">
      <span class="chip-issue">需要确认的问题 ${issueTotal}</span>
      <span class="chip-note">说明 (非故障) ${noteTotal}</span>
      <span class="chip-ok">窗口 ${report.windows.length}</span>
    </div>
  </header>

  ${windowSections.join('\n')}

  <section class="window-block">
    <h2>两窗对照</h2>
    <p class="hint">同一版块在两个窗口里的落位。标黄的表示两窗结果不同 (下移 / 未展示 / 尺寸差)。</p>
    <table class="compare-table">
      <thead>
        <tr><th>版块 ID</th><th>标题</th><th>A 窗</th><th>B 窗</th><th>对照</th></tr>
      </thead>
      <tbody>${comparisonRows}</tbody>
    </table>
  </section>

  <p class="foot-note">
    核对单由校样页导出。所有位置数据来自导出时的同一份排版计划;
    标注 "浏览器实测" 的窗口使用了真实 DOM 行数与溢出量, 标注 "版式估算" 的窗口使用确定性折行模型。
    图片为内联 data URI, 文件离线可看, 不包含任何外部请求。
  </p>
</main>
</body>
</html>`
}

export function checklistFileName(report: ReportModel): string {
  const stamp = report.generatedAt.replace(/[:.]/g, '-').slice(0, 19)
  return `邮件核对单-${report.docId}-${stamp}.html`
}

export type { ReportModel }
