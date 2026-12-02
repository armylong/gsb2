/** 导出一份浏览器直接可读的、带 ruby 读音的自包含 HTML 稿件 */
import type { Problem, ScriptDoc } from './types'
import { buildSegments, escapeHtml } from './marks'

const KIND_LABEL: Record<string, string> = {
  cast: '角色名单',
  dialogue: '台词',
  narration: '旁白',
  scene: '场景说明',
}

function renderRubyHtml(text: string, annotations: ScriptDoc['paragraphs'][number]['annotations']): string {
  const segs = buildSegments(text, annotations)
  return segs
    .map((seg) => {
      const body = escapeHtml(seg.text)
      if (seg.reading) {
        return `<ruby class="mk">${body}<rt>${escapeHtml(seg.reading)}</rt></ruby>`
      }
      return body
    })
    .join('')
}

export function buildExportHtml(doc: ScriptDoc, problems: Problem[]): string {
  const open = problems.filter((p) => p.status === 'open' && p.docId === doc.id)
  const now = new Date()
  const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`

  const sections = doc.paragraphs
    .map((p) => {
      const body = renderRubyHtml(p.text, p.annotations)
      const orphanNote = p.orphans.length
        ? `<p class="orphan-note">另有 ${p.orphans.length} 条标注因原文删改未能定位，见文末「待确认」。</p>`
        : ''
      return `
      <section class="para kind-${p.kind}">
        <div class="p-label"><span class="kind-badge">${KIND_LABEL[p.kind] ?? '段落'}</span>${escapeHtml(p.label)}</div>
        <p class="p-text">${body}</p>
        ${orphanNote}
      </section>`
    })
    .join('\n')

  const problemSection = open.length
    ? `
    <section class="problems">
      <h2>待确认位置（${open.length}）</h2>
      <ul>
        ${open
          .map((p) => {
            const para = doc.paragraphs.find((x) => x.id === p.paragraphId)
            return `<li><span class="p-loc">${escapeHtml(para?.label ?? p.paragraphId)}</span>：原标注读音 <b>${escapeHtml(p.reading)}</b> 的字「${escapeHtml(p.lostText)}」${p.reason === 'replaced' ? '被替换' : '被删除'}。附近文字：${escapeHtml(p.context)}</li>`
          })
          .join('\n')}
      </ul>
    </section>`
    : ''

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(doc.title)} · 带读音稿</title>
<style>
  :root { --ink:#2b2620; --paper:#fffdf8; --accent:#b45309; --accent-soft:#fef3c7; --line:#e7ddcb; }
  * { box-sizing: border-box; }
  body { margin:0; background:#f3ece0; color:var(--ink); font-family:"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif; line-height:1.9; }
  .page { max-width: 860px; margin: 0 auto; padding: 48px 28px 80px; }
  header.doc-head { border-bottom: 3px double var(--line); padding-bottom: 22px; margin-bottom: 28px; }
  h1 { font-size: 30px; margin: 0 0 8px; letter-spacing: .02em; }
  .subtitle { color:#6b6152; margin:0 0 10px; font-size:15px; }
  .meta { color:#948874; font-size:13px; }
  .para { background:var(--paper); border:1px solid var(--line); border-radius:14px; padding:18px 22px; margin:16px 0; box-shadow:0 1px 2px rgba(80,60,30,.05); }
  .p-label { font-size:13px; color:#8a7d68; margin-bottom:8px; display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
  .kind-badge { background:var(--accent-soft); color:var(--accent); border-radius:999px; padding:1px 10px; font-size:12px; font-weight:600; }
  .p-text { margin:0; font-size:19px; white-space:pre-wrap; word-break:break-word; }
  ruby.mk { ruby-position: over; margin: 0 1px; }
  ruby.mk rt { font-size: 0.52em; color:var(--accent); font-weight:600; letter-spacing:.02em; line-height:1.2; }
  ruby.mk { text-decoration: underline dotted rgba(180,83,9,.45); text-underline-offset: 4px; }
  .orphan-note { font-size:13px; color:#b45309; margin:10px 0 0; }
  .problems { margin-top:36px; border:1px solid #f0c9a0; background:#fff7ed; border-radius:14px; padding:20px 24px; }
  .problems h2 { font-size:18px; margin:0 0 12px; color:#9a3412; }
  .problems li { margin:8px 0; font-size:14px; }
  .p-loc { color:#9a3412; font-weight:600; }
  footer { margin-top:40px; text-align:center; color:#a79a83; font-size:12px; }
  @media print { body { background:#fff; } .page { max-width:none; padding:0; } .para { box-shadow:none; break-inside:avoid; } }
</style>
</head>
<body>
<div class="page">
  <header class="doc-head">
    <h1>${escapeHtml(doc.title)}</h1>
    <p class="subtitle">${escapeHtml(doc.subtitle ?? '')}</p>
    <div class="meta">戏剧社读音标注台导出 · 生成于 ${dateStr} · 读音以 ruby 注音显示，可直接在浏览器打开或打印</div>
  </header>
  ${sections}
  ${problemSection}
  <footer>本稿由「戏社读音标注台」生成 · 标注数据保存在本地浏览器</footer>
</div>
</body>
</html>
`
}

/** 触发浏览器下载 */
export function downloadExportHtml(doc: ScriptDoc, problems: Problem[]): void {
  const html = buildExportHtml(doc, problems)
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  const safeTitle = doc.title.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40)
  a.href = url
  a.download = `${safeTitle}-带读音稿.html`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
