import type { BlockResult, Snapshot } from './types'
import { rgbToHex } from './contrast'

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function resultRows(results: BlockResult[]): string {
  return results
    .map(
      (r) => `<tr class="${r.pass ? '' : 'fail'}">
  <td>${esc(r.name)}</td>
  <td>${esc(r.text)}</td>
  <td class="num">${r.worstScore}</td>
  <td class="num">${r.avgScore}</td>
  <td class="num">(${Math.round(r.worst.x)}, ${Math.round(r.worst.y)})</td>
  <td><span class="sw" style="background:${rgbToHex(r.readings.bg)}"></span>${rgbToHex(r.readings.bg)}</td>
  <td><span class="sw" style="background:${rgbToHex(r.readings.effective)}"></span>${rgbToHex(r.readings.effective)}</td>
  <td><span class="sw" style="background:${rgbToHex(r.readings.text)}"></span>${rgbToHex(r.readings.text)}</td>
  <td>${r.pass ? '达标' : '低于线'}</td>
</tr>`,
    )
    .join('\n')
}

function table(results: BlockResult[]): string {
  return `<table>
<thead><tr>
  <th>文字组</th><th>内容</th><th>最差点评分</th><th>平均分</th><th>最差处坐标</th>
  <th>底图颜色</th><th>叠加后底色</th><th>文字颜色</th><th>结论</th>
</tr></thead>
<tbody>
${resultRows(results)}
</tbody>
</table>`
}

/** 生成一页自查稿 HTML（含当前布置图与量测结果） */
export function buildReport(opts: {
  image: string
  results: BlockResult[]
  threshold: number
  snapshots: Snapshot[]
}): string {
  const now = new Date().toLocaleString('zh-CN')
  const snapSections = opts.snapshots
    .map(
      (s, i) => `<section>
  <h2>固定样张 ${i + 1}（${esc(s.time)}，当时分数线 ${s.threshold}）</h2>
  <img src="${s.image}" alt="固定样张 ${i + 1}" />
  ${table(s.results)}
</section>`,
    )
    .join('\n')

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>展签明暗核对 · 自查稿</title>
<style>
  body { font-family: "Songti SC", "Noto Serif SC", serif; max-width: 900px; margin: 24px auto; padding: 0 16px; color: #222; }
  h1 { font-size: 22px; border-bottom: 2px solid #222; padding-bottom: 8px; }
  h2 { font-size: 17px; margin-top: 28px; }
  img { max-width: 100%; border: 1px solid #999; }
  table { border-collapse: collapse; width: 100%; font-size: 13px; margin-top: 10px; }
  th, td { border: 1px solid #999; padding: 4px 8px; text-align: left; }
  th { background: #eee; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; }
  tr.fail td { background: #fde8e8; }
  .sw { display: inline-block; width: 12px; height: 12px; border: 1px solid #666; vertical-align: -2px; margin-right: 6px; }
  .note { background: #fff8e1; border: 1px solid #d8b84e; padding: 10px 14px; font-size: 13px; margin: 16px 0; }
  .meta { color: #555; font-size: 13px; }
</style>
</head>
<body>
<h1>展签明暗核对 · 自查稿</h1>
<p class="meta">导出时间：${esc(now)} ｜ 本课最低分数线：${opts.threshold} 分</p>
<div class="note"><strong>说明：</strong>本稿所用评分为<strong>演示用方法</strong>——以 WCAG 相对亮度对比度比值做 0~100 的简化线性换算（1:1 为 0 分，7:1 及以上为 100 分），仅用于课堂讨论展签可读性，不作为正式无障碍验收或印刷标准。</div>
<section>
  <h2>当前布置</h2>
  <img src="${opts.image}" alt="当前展签布置" />
  ${table(opts.results)}
</section>
${snapSections}
</body>
</html>`
}

export function downloadReport(html: string) {
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `展签明暗自查稿-${new Date().toISOString().slice(0, 10)}.html`
  a.click()
  URL.revokeObjectURL(url)
}
