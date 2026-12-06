// 导出：可在浏览器独立打开的静态小样（内联样式、零依赖）与阅读顺序清单
import type { CourseCard, ImageAsset } from '../types.ts'
import { SOURCE_LABEL } from '../types.ts'
import { buildTranscript, danglingName, detectIssues } from './engine.ts'

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function download(filename: string, mime: string, content: string): void {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

const STYLE = `
:root { --line:#d7deea; --ink:#1f2733; --muted:#667085; --accent:#2f6fdb; --warn:#b54708; --bad:#b42318; --ok:#067647; }
* { box-sizing: border-box; }
body { font-family: "PingFang SC","Microsoft YaHei",system-ui,sans-serif; margin:0; color:var(--ink); background:#f6f8fb; line-height:1.6; }
header { padding:24px 28px 16px; background:#fff; border-bottom:1px solid var(--line); }
h1 { margin:0 0 6px; font-size:20px; }
h2 { font-size:16px; margin:24px 0 10px; }
main { max-width:980px; margin:0 auto; padding:0 20px 48px; }
.note { background:#fff8e6; border:1px solid #f2d499; border-radius:8px; padding:12px 16px; margin-top:14px; font-size:14px; }
.note b { color:var(--warn); }
.cards { display:grid; grid-template-columns:repeat(auto-fill,minmax(280px,1fr)); gap:14px; }
.card { background:#fff; border:1px solid var(--line); border-radius:10px; padding:14px; }
.card h3 { margin:0 0 8px; font-size:15px; }
.imgbox { background:#f0f3f8; border:1px dashed #b9c4d4; border-radius:8px; min-height:120px; display:flex; align-items:center; justify-content:center; overflow:hidden; }
.imgbox img { max-width:100%; height:auto; display:block; }
.broken { color:var(--bad); font-size:13px; padding:12px; text-align:center; }
figcaption, .cap { margin-top:8px; font-size:13px; color:#344054; }
.tag { display:inline-block; font-size:12px; color:var(--accent); border:1px solid #b7cdf3; border-radius:999px; padding:1px 10px; margin-bottom:8px; }
a.mock-link, button.mock-btn { display:inline-flex; align-items:center; gap:8px; border:1px solid var(--accent); color:var(--accent); background:#eef4ff; border-radius:8px; padding:8px 12px; font-size:14px; cursor:pointer; text-decoration:none; }
ol.reading { background:#fff; border:1px solid var(--line); border-radius:10px; padding:16px 16px 16px 36px; margin:0; }
ol.reading li { padding:6px 8px; border-bottom:1px dashed #e4e9f2; font-size:14px; }
ol.reading li:last-child { border-bottom:none; }
.role { color:var(--muted); font-size:12px; margin-right:6px; }
.src { color:var(--accent); font-size:12px; margin-left:6px; }
.empty { color:var(--bad); font-weight:600; }
.skip { color:var(--muted); font-style:italic; }
.dup { background:#fef3f2; border-radius:6px; }
.meta { color:var(--muted); font-size:12px; margin-top:4px; }
footer { color:var(--muted); font-size:12px; text-align:center; padding:20px; }
@media (max-width:560px){ .cards{grid-template-columns:1fr;} header{padding:18px 16px;} main{padding:0 12px 32px;} }
`

function imgTag(card: CourseCard, assets: ImageAsset[], alt: string, decorative: boolean): string {
  const asset = assets.find((a) => a.id === card.assetId)
  const broken = !asset || asset.forceBroken
  const src = asset?.src ?? ''
  const altAttr = decorative ? '' : ` alt="${esc(alt)}"`
  if (broken) {
    const label = asset ? src.split('/').pop() ?? '未知文件' : danglingName(card.assetId)
    return `<div class="imgbox"><div class="broken">⚠ 图片加载失败：${esc(
      label,
    )}${!decorative && alt === '' ? '（且无替代说明，只能听到文件名）' : ''}</div></div>`
  }
  return `<div class="imgbox"><img src="${esc(src)}"${altAttr}
    onerror="this.outerHTML='&lt;div class=&quot;broken&quot;&gt;⚠ 图片加载失败&lt;/div&gt;'"/></div>`
}

function renderCard(card: CourseCard, assets: ImageAsset[]): string {
  const asset = assets.find((a) => a.id === card.assetId)
  const effectiveAlt = card.localAlt.trim() || asset?.sharedAlt || ''
  let body = ''
  switch (card.purpose) {
    case 'decorative':
      body = `${imgTag(card, assets, '', true)}<p class="cap">装饰图：alt 为空，朗读跳过</p>`
      break
    case 'captioned': {
      const captionOn = card.captionVisible && card.caption.trim() !== ''
      if (captionOn) {
        const altPart =
          card.localAlt.trim() !== ''
            ? imgTag(card, assets, card.localAlt, false)
            : imgTag(card, assets, '', true)
        body = `<figure style="margin:0">${altPart}<figcaption>${esc(card.caption)}</figcaption></figure>`
      } else {
        body = `${imgTag(card, assets, effectiveAlt, false)}<p class="cap">图注未进入阅读顺序（只在别处出现）</p>`
      }
      break
    }
    case 'linked': {
      const name = card.linkText.trim() || effectiveAlt
      const inner =
        asset && !asset.forceBroken
          ? `<img src="${esc(asset.src)}" alt="${esc(name)}" onerror="this.outerHTML='⚠ 图片加载失败'"/>`
          : `⚠ 图片加载失败`
      body = card.asButton
        ? `<button class="mock-btn" type="button">${inner}<span>${
            esc(name) || '<span class="empty">（按钮没有名字）</span>'
          }</span></button>`
        : `<a class="mock-link" href="${esc(card.href || '#')}">${inner}<span>${
            esc(name) || '<span class="empty">（链接没有名字）</span>'
          }</span></a>`
      break
    }
    default:
      body = imgTag(card, assets, effectiveAlt, false)
  }
  return `<section class="card" data-card="${esc(card.id)}"><h3>${esc(card.title)}</h3>
    <span class="tag">${esc(card.purpose)}</span>${body}
    ${card.note ? `<p class="meta">${esc(card.note)}</p>` : ''}</section>`
}

/** 生成独立小样的完整 HTML（纯函数，便于测试） */
export function buildStandaloneHtml(cards: CourseCard[], assets: ImageAsset[]): string {
  const entries = buildTranscript(cards, assets)
  const issueList = detectIssues(cards, assets, entries)
  const spokenCount = new Map<string, number>()
  for (const e of entries) {
    if (!e.skipped && e.spoken) {
      spokenCount.set(
        e.key,
        entries.filter((x) => x.cardId === e.cardId && x.spoken === e.spoken).length,
      )
    }
  }

  const readingItems = entries
    .map((e) => {
      const cls = e.skipped
        ? 'skip'
        : e.source === 'empty'
          ? 'empty'
          : (spokenCount.get(e.key) ?? 0) > 1
            ? 'dup'
            : ''
      const text = e.skipped
        ? '（装饰图，跳过不读）'
        : e.source === 'empty'
          ? '⚠ 空名称：没有有效名称，浏览器只兜底读出文件名'
          : `“${esc(e.spoken)}”`
      return `<li class="${cls}"><span class="role">[${esc(e.role)}]</span>${text}<span class="src">来自：${esc(
        SOURCE_LABEL[e.source],
      )}</span>${e.brokenImage ? '<span class="src">图加载失败</span>' : ''}</li>`
    })
    .join('')

  const issuesHtml = issueList.length
    ? issueList.map((x) => `<li>${esc(x.message)}</li>`).join('')
    : '<li>当前未检测到问题</li>'

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>课件图片说明小样（导出于 ${new Date().toLocaleString('zh-CN')}）</title>
<style>${STYLE}</style>
</head>
<body>
<header>
  <h1>课件图片说明 · 独立小样</h1>
  <div class="meta">由「课件图片说明检查台」导出，单文件、无外部依赖，可直接双击在浏览器打开。</div>
  <div class="note">
    <b>自带练习：</b>
    ①《练习：按钮名字意外变空》—— 按钮里只有图，链接名与说明全空，在阅读顺序清单中表现为“空名称”；
    ②《练习：有用图注被读两次》—— 图的替代说明与图注写成同一句，阅读顺序中同一句连续出现两遍。
  </div>
</header>
<main>
  <h2>一、原课件呈现（${cards.length} 张卡片，按页面顺序）</h2>
  <div class="cards">${cards.map((c) => renderCard(c, assets)).join('')}</div>
  <h2>二、不看图时听到的文字（阅读顺序清单）</h2>
  <ol class="reading">${readingItems}</ol>
  <h2>三、检查台发现的问题</h2>
  <ul>${issuesHtml}</ul>
</main>
<footer>虚构教学素材，仅用于无障碍图片说明校对练习。</footer>
</body>
</html>`
}

/** 生成阅读顺序清单文本（纯函数） */
export function buildReadingList(cards: CourseCard[], assets: ImageAsset[]): string {
  const entries = buildTranscript(cards, assets)
  const titleOf = (id: string) => cards.find((c) => c.id === id)?.title ?? id
  const lines: string[] = [
    '课件图片说明 · 阅读顺序清单',
    `导出时间：${new Date().toLocaleString('zh-CN')}`,
    `卡片数：${cards.length}　朗读条目数：${entries.length}`,
    '',
  ]
  entries.forEach((e, i) => {
    const body = e.skipped
      ? '（装饰图，跳过不读）'
      : e.source === 'empty'
        ? '⚠ 空名称：没有有效名称，浏览器只兜底读出文件名'
        : `“${e.spoken}”`
    lines.push(
      `${String(i + 1).padStart(2, '0')}. [${e.role}] ${body}`,
      `     来自：${SOURCE_LABEL[e.source]}　所属卡片：《${titleOf(e.cardId)}》${e.brokenImage ? '　图加载失败' : ''}`,
    )
  })
  return lines.join('\n')
}

export function exportStandalone(cards: CourseCard[], assets: ImageAsset[]): void {
  download(
    `课件小样-${Date.now()}.html`,
    'text/html;charset=utf-8',
    buildStandaloneHtml(cards, assets),
  )
}

export function exportReadingList(cards: CourseCard[], assets: ImageAsset[]): void {
  // 加 UTF-8 BOM，保证记事本等工具正确识别中文
  download(
    `阅读顺序清单-${Date.now()}.txt`,
    'text/plain;charset=utf-8',
    '﻿' + buildReadingList(cards, assets),
  )
}
