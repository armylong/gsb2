import type { Finding, LayoutPlan } from '@/engine/types'
import { FALLBACK_LABEL, blockLabel, describePlacement } from '@/engine/labels'

export interface StaticSampleInput {
  title: string
  note: string
  plan: LayoutPlan
  findings: Finding[]
  mailCss: string
  signature: string
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderBlocks(plan: LayoutPlan): string {
  const blocks = plan.blocks
  const out: string[] = []
  let i = 0
  while (i < blocks.length) {
    const item = blocks[i]!
    if (item.placement.status === 'hidden') {
      i += 1
      continue
    }
    const next = blocks[i + 1]
    const pair =
      item.layoutHint === 'side-by-side' &&
      next?.layoutHint === 'side-by-side' &&
      next.placement.status !== 'hidden'
    const render = (block: (typeof blocks)[number]): string => {
      const style = [
        `font-size:${block.baseFontPx}px`,
        `color:${block.textColor}`,
        `background:${block.background}`,
        block.layoutHint === 'side-by-side'
          ? `flex:0 0 ${block.widthPx}px;width:${block.widthPx}px`
          : '',
      ]
        .filter(Boolean)
        .join(';')
      return `<article class="mail-block" data-kind="${item.block.kind}" style="${style}">
        <span class="badge">${escapeHtml(block.block.id)} · ${escapeHtml(describePlacement(block.placement))}</span>
        ${renderBody(block)}
        ${renderFallbacks(block)}
      </article>`
    }
    out.push(
      pair
        ? `<div class="mail-row">${render(item)}${render(next!)}</div>`
        : render(item),
    )
    i += pair ? 2 : 1
  }
  return out.join('\n')
}

type Planned = LayoutPlan['blocks'][number]

function renderBody(item: Planned): string {
  const block = item.block
  switch (block.kind) {
    case 'header':
      return `<div class="mail-header-sender">${escapeHtml(block.sender)}</div><div class="mail-header-meta">${escapeHtml(block.meta)}</div>`
    case 'note':
    case 'invite-card': {
      const eyebrow =
        block.kind === 'note'
          ? `<div class="mail-eyebrow">${escapeHtml(block.eyebrow)}</div>`
          : ''
      const image =
        item.imageMode === 'shown' && block.image
          ? `<img class="mail-image" src="${block.image.dataUri}" alt="${escapeHtml(block.imageAlt)}">`
          : item.imageMode === 'alt'
            ? `<div class="mail-alt">${escapeHtml(item.imageAlt)}</div>`
            : ''
      return `${eyebrow}<h3 class="mail-title" style="text-align:${block.align}">${escapeHtml(block.title)}</h3>
        <p class="mail-text" style="text-align:${block.align}">${escapeHtml(block.body)}</p>${image}`
    }
    case 'hero': {
      const image =
        item.imageMode === 'shown'
          ? `<img class="mail-hero-image" src="${block.image.dataUri}" alt="${escapeHtml(block.imageAlt)}">`
          : item.imageMode === 'alt'
            ? `<div class="mail-alt">${escapeHtml(item.imageAlt)}</div>`
            : ''
      return `${image}<div class="mail-caption">${escapeHtml(block.caption)}</div>`
    }
    case 'button':
      return `<div class="mail-button-wrap" style="text-align:${block.align}"><span class="mail-button" style="background:${item.background};color:${item.textColor};width:${item.buttonWidthPx ?? block.minWidthPx}px">${escapeHtml(block.label)}</span></div>`
    case 'footer':
      return `<div class="mail-footer">${block.lines
        .map((line) => `<div class="mail-footer-line">${escapeHtml(line)}</div>`)
        .join('')}</div>`
  }
}

function renderFallbacks(item: Planned): string {
  if (item.fallbacks.length === 0) return ''
  // 静态样例里的邮件本体应当像读者看到的邮件, 所以只挂一个紧凑角标;
  // 完整说明在上方 "用到后备内容的版块" 面板。
  const labels = [...new Set(item.fallbacks.map((fallback) => FALLBACK_LABEL[fallback.kind]))]
  return `<span class="fallback-tag" title="${escapeHtml(
    item.fallbacks.map((fallback) => fallback.detail).join(' / '),
  )}">后备 · ${escapeHtml(labels.join(' / '))}</span>`
}

export function renderStaticSampleHtml(input: StaticSampleInput): string {
  const { plan, findings, mailCss } = input
  const issues = findings.filter((item) => item.severity === 'issue')
  const notes = findings.filter((item) => item.severity === 'note')
  const fallbackBlocks = plan.blocks.filter((item) => item.fallbacks.length > 0)
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(input.title)}</title>
<style>
*{box-sizing:border-box}
body{margin:0;padding:32px 20px 64px;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Hiragino Sans GB','Microsoft YaHei','Noto Sans SC','Segoe UI',sans-serif;font-size:14px;line-height:1.55;color:#1c2127;background:#eef0f3}
main{max-width:${plan.bodyWidthPx + 80}px;margin:0 auto}
h1{margin:0 0 6px;font-size:19px}
.lede{margin:0 0 14px;color:#4b5563}
.panel{background:#fff;border:1px solid #d7dbe1;border-radius:12px;padding:14px 16px;margin-bottom:14px}
.panel h2{margin:0 0 6px;font-size:13px}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px}
.chip{padding:2px 9px;border-radius:999px;font-size:11.5px;border:1px solid transparent}
.chip.issue{background:#fdeee8;color:#b4451f;border-color:#f0cdbf}
.chip.note{background:#fbf5dc;color:#7a6a1f;border-color:#eadfb0}
.chip.ok{background:#e4f3ec;color:#216e4e}
.finding-list{margin:0;padding-left:18px;font-size:12.5px}
.finding-list li{margin:4px 0}
.mail-block{position:relative;overflow:visible}
.badge{position:absolute;top:6px;right:6px;font-family:ui-monospace,Menlo,monospace;font-size:9px;padding:1px 5px;border-radius:4px;background:rgba(20,24,31,.75);color:#fff}
.fallback-tag{position:absolute;bottom:-9px;right:10px;font-size:9px;line-height:16px;padding:0 6px;border-radius:999px;background:#fbf5dc;color:#7a6a1f;border:1px solid #eadfb0;white-space:nowrap}
.badge-signature{font-family:ui-monospace,Menlo,monospace;font-size:10.5px;color:#6b7280;word-break:break-all}
.mail-frame{background:#fff;border:1px solid #d7dbe1;border-radius:12px;padding:14px;overflow:auto;display:flex;justify-content:center}
${mailCss}
</style></head>
<body><main>
  <h1>${escapeHtml(input.title)}</h1>
  <p class="lede">${escapeHtml(input.note)}</p>
  <div class="chips">
    <span class="chip issue">问题 ${issues.length}</span>
    <span class="chip note">说明 ${notes.length}</span>
    <span class="chip ok">正文宽 ${plan.bodyWidthPx}px</span>
    <span class="chip ${plan.columnOverflowPx > 0 ? 'issue' : 'ok'}">横向溢出 ${plan.columnOverflowPx}px</span>
  </div>
  <section class="panel">
    <h2>问题与说明</h2>
    <ul class="finding-list">${
      findings.length === 0
        ? '<li>无</li>'
        : findings
            .map(
              (finding) =>
                `<li><strong>[${finding.severity === 'issue' ? '问题' : '说明'}] ${escapeHtml(finding.title)}</strong><br>${escapeHtml(finding.detail)}</li>`,
            )
            .join('')
    }</ul>
  </section>
  <section class="panel">
    <h2>用到后备内容的版块 (${fallbackBlocks.length})</h2>
    <ul class="finding-list">${
      fallbackBlocks.length === 0
        ? '<li>无</li>'
        : fallbackBlocks
            .map(
              (item) =>
                `<li><code>${escapeHtml(item.block.id)}</code> ${escapeHtml(blockLabel(item.block))}: ${item.fallbacks
                  .map((fallback) => escapeHtml(fallback.detail))
                  .join('; ')}</li>`,
            )
            .join('')
    }</ul>
  </section>
  <div class="mail-frame">
    <div class="mail-canvas" style="width:${plan.bodyWidthPx}px;background:${plan.bodyBackground}">
      <div class="mail-body" data-mail-body>
        ${renderBlocks(plan)}
      </div>
    </div>
  </div>
  <p class="badge-signature">环境签名 ${escapeHtml(input.signature)}</p>
</main></body></html>`
}
