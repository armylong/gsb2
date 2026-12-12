// 把一次回放的结构化 trace 写成 <case>.json 与人工对照报告 <case>.md。
import fs from 'node:fs'
import path from 'node:path'
import { tracesDir } from './harness.mjs'

function fmtReq(r) {
  if (!r) return '—'
  const scene = r.sceneId ?? 'program'
  const lang = r.lang ? `/${r.lang}` : ''
  const status = r.status ?? r.state
  const ms = r.ms != null ? `${r.ms}ms` : ''
  return `#${r.seq} ${scene}${lang} → ${status} ${ms}`.trim()
}

export function writeTraceArtifacts(trace) {
  const jsonPath = path.join(tracesDir, `${trace.caseId}.json`)
  fs.writeFileSync(jsonPath, JSON.stringify(trace, null, 2) + '\n')

  const passed = trace.assertions.filter((a) => a.pass).length
  const total = trace.assertions.length
  const icon = trace.fatal || passed < total ? '❌' : '✅'
  const lines = []
  lines.push(`# ${icon} 回放样例：${trace.title ?? trace.caseId}`)
  lines.push('')
  lines.push(`- 样例 id：\`${trace.caseId}\``)
  lines.push(`- 运行时间：${trace.startedAt}`)
  lines.push(`- 真实页面：${trace.base}/rehearsal/（系统 Chrome · 1440×900 · 生产构建 dist/）`)
  lines.push(`- 场景注入：${trace.scenarioTitle ?? trace.caseId}`)
  if (trace.goal) lines.push(`- 验证目标：${trace.goal}`)
  lines.push(`- 断言结果：**${passed}/${total} 通过**${trace.fatal ? `；脚本异常：${trace.fatal}` : ''}`)
  lines.push(`- 原始数据：[\`${trace.caseId}.json\`](./${trace.caseId}.json) · 网络 HAR：[\`${trace.caseId}.har\`](./${trace.caseId}.har)`)
  lines.push('')

  lines.push('## 请求 ↔ 场次/语言 ↔ 当前可见行 ↔ 保存的复核位置')
  lines.push('')
  lines.push('| 阶段 | 真实请求（场次/语言/状态/耗时） | 当前可见行 | 保存的复核位置 |')
  lines.push('| --- | --- | --- | --- |')
  for (const c of trace.correlation ?? []) {
    const req = c.request ? fmtReq(c.request).replace(/\|/g, '\\|') : '—'
    const vis = c.visibleLine
      ? `${c.visibleLine.lineId}${c.visibleLine.offsetY != null ? `（顶偏移 ${c.visibleLine.offsetY}px）` : ''}`
      : '—'
    const rev = c.savedReview ? `${c.savedReview.sceneId} / ${c.savedReview.lang} / ${c.savedReview.lineId}` : '（无）'
    lines.push(`| ${c.phase} | ${req} | ${vis} | ${rev} |`)
  }
  lines.push('')

  lines.push('## 断言明细')
  lines.push('')
  for (const a of trace.assertions) {
    lines.push(`- ${a.pass ? '✅' : '❌'} **${a.name}**${a.detail ? ` — ${String(a.detail).replace(/\n/g, ' ').slice(0, 260)}` : ''}`)
  }
  lines.push('')

  if (trace.measurements && Object.keys(trace.measurements).length) {
    lines.push('## 关键测量')
    lines.push('')
    for (const [k, v] of Object.entries(trace.measurements)) {
      lines.push(`- **${k}**: \`${JSON.stringify(v)}\``)
    }
    lines.push('')
  }

  const dataReqs = (trace.network ?? []).filter((r) => r.path.startsWith('/data/'))
  if (dataReqs.length) {
    lines.push('## 数据请求瀑布（真实浏览器记录）')
    lines.push('')
    lines.push('| # | 路径 | 场次 | 语言 | 状态 | 耗时 | 失败 |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- |')
    for (const r of dataReqs) {
      lines.push(`| ${r.seq} | \`${r.path}\` | ${r.sceneId ?? ''} | ${r.lang ?? ''} | ${r.status ?? r.state} | ${r.ms ?? ''}ms | ${r.failure ?? ''} |`)
    }
    lines.push('')
  }

  if (trace.consoleErrors?.length) {
    lines.push('## 页面控制台错误')
    lines.push('')
    for (const e of trace.consoleErrors.slice(0, 20)) lines.push(`- ${String(e).slice(0, 300)}`)
    lines.push('')
  }

  const mdPath = path.join(tracesDir, `${trace.caseId}.md`)
  fs.writeFileSync(mdPath, lines.join('\n') + '\n')
  return { jsonPath, mdPath, passed, total }
}
