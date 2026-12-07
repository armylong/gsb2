// 导出「单独打开的练习图」：生成自包含 HTML（内联 SVG，无外部依赖）
import { GROUPS, type DocSnapshot, type GroupId } from './types'
import {
  clipLineToRect,
  diagnoseAll,
  extensionSegment,
  round1,
  type Rect,
} from './geometry'

export interface SheetFigure {
  title: string
  subtitle?: string
  brief?: string
  doc: DocSnapshot & { paper: { w: number; h: number } }
}

export interface SheetOptions {
  keepRefs: boolean
  docTitle?: string
}

function esc(s: string | number | undefined): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function escAttr(s: string | number | undefined): string {
  return esc(s)
}

/** 图外消失点在画纸边缘的参照标记（VP 必在水平线上；全部元素落在画纸内） */
function offscreenBadge(
  g: GroupId,
  vpX: number,
  hY: number,
  paper: { w: number; h: number },
  _idx: number,
): string {
  const meta = GROUPS[g]
  const onLeft = vpX < 0
  const onRight = vpX > paper.w
  if (!onLeft && !onRight) return ''
  const text = `VP-${g} 在画外 · x=${round1(vpX)}`
  if (onLeft) {
    return `
    <g class="vp-offscreen">
      <polygon points="12,${hY} 34,${hY - 9} 34,${hY + 9}" fill="${meta.color}"/>
      <line x1="6" y1="${hY - 24}" x2="6" y2="${hY + 24}" stroke="${meta.color}" stroke-width="3"/>
      <text x="44" y="${hY - 12}" class="vp-badge-text" fill="${meta.color}">${esc(text)}</text>
    </g>`
  }
  return `
    <g class="vp-offscreen">
      <polygon points="${paper.w - 12},${hY} ${paper.w - 34},${hY - 9} ${paper.w - 34},${hY + 9}" fill="${meta.color}"/>
      <line x1="${paper.w - 6}" y1="${hY - 24}" x2="${paper.w - 6}" y2="${hY + 24}" stroke="${meta.color}" stroke-width="3"/>
      <text x="${paper.w - 44}" y="${hY - 12}" text-anchor="end" class="vp-badge-text" fill="${meta.color}">${esc(text)}</text>
    </g>`
}

function renderFigureSVG(fig: SheetFigure, figIndex: number, keepRefs: boolean): string {
  const { doc } = fig
  const { w, h } = doc.paper
  const paperRect: Rect = { x: 0, y: 0, w, h }
  const checks = diagnoseAll(doc)
  const checkById = new Map(checks.map((c) => [c.edge.id, c]))

  const pointById = new Map(doc.points.map((p) => [p.id, p]))

  let refs = ''
  if (keepRefs) {
    // 水平线（标签居中并带白色描边，避开两侧的图外 VP 徽章）
    refs += `
      <line x1="0" y1="${doc.horizonY}" x2="${w}" y2="${doc.horizonY}"
            class="sheet-horizon" stroke="#94a3b8" stroke-width="1.6" stroke-dasharray="10 7"/>
      <text x="${w / 2}" y="${doc.horizonY - 9}" text-anchor="middle" class="sheet-ref-label" fill="#64748b">水平线 H · y=${round1(doc.horizonY)}</text>`

    // 各组延长线 + 交点误差标记
    for (const g of ['A', 'B'] as GroupId[]) {
      const meta = GROUPS[g]
      for (const e of doc.edges) {
        if (e.group !== g) continue
        const seg = extensionSegment(doc, e, 0) // 直接用画纸范围裁剪
        // extensionSegment 的 expand=0 => 画纸矩形
        if (!seg) continue
        refs += `<line x1="${round1(seg[0].x)}" y1="${round1(seg[0].y)}" x2="${round1(seg[1].x)}" y2="${round1(seg[1].y)}"
             stroke="${meta.color}" stroke-width="2" stroke-dasharray="9 7" opacity="0.72"/>`
        const chk = checkById.get(e.id)
        if (chk && chk.horizonX !== null && chk.horizonX !== undefined &&
            chk.horizonX >= 0 && chk.horizonX <= w &&
            chk.angleError !== null && chk.angleError > 1.2) {
          refs += `<circle cx="${round1(chk.horizonX)}" cy="${doc.horizonY}" r="5"
               fill="none" stroke="#ea580c" stroke-width="2"/>`
        }
      }
      // VP 标记（画内）或画外边缘参照
      const vx = doc.vpX[g]
      if (vx >= 0 && vx <= w) {
        const vy = doc.horizonY
        const d = 9
        refs += `
          <g class="vp-marker">
            <rect x="${vx - d}" y="${vy - d}" width="${d * 2}" height="${d * 2}"
                  transform="rotate(45 ${vx} ${vy})" fill="#fff" stroke="${meta.color}" stroke-width="2.6"/>
            <circle cx="${vx}" cy="${vy}" r="2.6" fill="${meta.color}"/>
            <text x="${vx + 14}" y="${vy - 12}" class="sheet-vp-label" fill="${meta.color}">VP-${g} (${round1(vx)}, ${round1(vy)})</text>
          </g>`
      } else {
        refs += offscreenBadge(g, vx, doc.horizonY, doc.paper, figIndex)
      }
    }
  }

  // 草图边
  let edges = ''
  for (const e of doc.edges) {
    const pa = pointById.get(e.a)
    const pb = pointById.get(e.b)
    if (!pa || !pb) continue
    const groupColor = e.group ? GROUPS[e.group].color : null
    edges += `
      <line x1="${pa.x}" y1="${pa.y}" x2="${pb.x}" y2="${pb.y}"
            class="sheet-edge" stroke="#262a31" stroke-width="2.8" stroke-linecap="round"/>
      ${groupColor ? `<line x1="${pa.x}" y1="${pa.y}" x2="${pb.x}" y2="${pb.y}"
            stroke="${groupColor}" stroke-width="1.1" stroke-linecap="round" opacity="0.5"/>` : ''}`
  }
  let dots = ''
  for (const p of doc.points) {
    dots += `<circle cx="${p.x}" cy="${p.y}" r="3.2" fill="#262a31" opacity="0.55"/>`
  }

  const clipId = `sheet-clip-${figIndex}`
  return `
    <svg class="sheet-svg" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg" role="img"
         aria-label="${escAttr(fig.title)}">
      <defs><clipPath id="${clipId}"><rect x="0" y="0" width="${w}" height="${h}"/></clipPath></defs>
      <rect x="0" y="0" width="${w}" height="${h}" fill="#ffffff"/>
      <g clip-path="url(#${clipId})">
        ${refs}
        <g>${edges}</g>
        ${dots}
      </g>
      <rect x="1" y="1" width="${w - 2}" height="${h - 2}" fill="none" stroke="#cbd5e1" stroke-width="2"/>
    </svg>`
}

export function buildSheetHTML(figures: SheetFigure[], opts: SheetOptions): string {
  const title = opts.docTitle ?? '两点透视练习图'
  const keep = opts.keepRefs
  const cards = figures
    .map((fig, i) => {
      return `
    <section class="figure-card">
      <header class="figure-head">
        <h2>${esc(fig.title)}</h2>
        ${fig.subtitle ? `<p class="figure-sub">${esc(fig.subtitle)}</p>` : ''}
      </header>
      ${renderFigureSVG(fig, i, keep)}
      ${fig.brief ? `<p class="figure-brief">${esc(fig.brief)}</p>` : ''}
    </section>`
    })
    .join('\n')

  const legend = keep
    ? `<span class="legend-item"><i class="sw" style="background:#2563eb"></i>方向组 A 参照</span>
       <span class="legend-item"><i class="sw" style="background:#dc2626"></i>方向组 B 参照</span>
       <span class="legend-item"><i class="sw dash" style="border-top:2px dashed #94a3b8"></i>水平线 / 延长线</span>
       <span class="legend-item"><i class="sw ring" style="border-color:#ea580c"></i>延长线与水平线交点（错点）</span>`
    : `<span class="legend-item">本图未保留参照线，请自行确定水平线与两个消失点</span>`

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${esc(title)}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin:0; background:#eef1f6; color:#1f2937;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
    line-height: 1.6; }
  .page { max-width: 1180px; margin: 0 auto; padding: 28px 22px 64px; }
  .sheet-head { background:#fff; border:1px solid #dde3ee; border-radius:14px; padding:22px 26px; margin-bottom:22px;
    box-shadow: 0 6px 24px rgba(30,41,59,.06); }
  .sheet-head h1 { margin:0 0 6px; font-size:26px; letter-spacing:.5px; }
  .sheet-head p { margin:4px 0; color:#475569; font-size:14.5px; }
  .task { margin-top:12px; padding:12px 16px; background:#f8fafc; border-left:4px solid #2563eb; border-radius:6px; font-size:14px; }
  .legend { display:flex; flex-wrap:wrap; gap:14px; margin-top:14px; font-size:13px; color:#334155; }
  .legend-item { display:inline-flex; align-items:center; gap:7px; }
  .sw { width:22px; height:0; display:inline-block; }
  .sw[style*="background:#"] { height:4px; border-radius:2px; }
  .sw.dash { height:0; }
  .sw.ring { width:12px; height:12px; border:2px solid; border-radius:50%; }
  .figure-card { background:#fff; border:1px solid #dde3ee; border-radius:14px; padding:18px 20px 22px; margin-bottom:26px;
    box-shadow: 0 6px 24px rgba(30,41,59,.06); }
  .figure-head h2 { margin:2px 0 2px; font-size:19px; }
  .figure-sub { margin:0 0 10px; color:#64748b; font-size:13.5px; }
  .sheet-svg { width:100%; height:auto; display:block; border-radius:6px; }
  .sheet-ref-label { font-size:15px; font-weight:600; paint-order:stroke; stroke:#fff; stroke-width:4px; stroke-linejoin:round; }
  .sheet-vp-label { font-size:15px; font-weight:700; paint-order:stroke; stroke:#fff; stroke-width:4px; stroke-linejoin:round; }
  .vp-badge-text { font-size:15px; font-weight:700; }
  .figure-brief { margin:12px 4px 0; font-size:14px; color:#334155; background:#fffbeb; border:1px solid #fde68a;
    border-radius:8px; padding:10px 14px; }
  .sheet-footer { text-align:center; color:#94a3b8; font-size:12.5px; margin-top:8px; }
  .print-btn { position:fixed; right:22px; bottom:22px; border:0; border-radius:999px; padding:12px 22px;
    background:#1d4ed8; color:#fff; font-size:15px; cursor:pointer; box-shadow:0 8px 22px rgba(29,78,216,.35); }
  .print-btn:hover { background:#1e40af; }
  @media print {
    body { background:#fff; }
    .page { max-width:none; padding:0; }
    .sheet-head, .figure-card { box-shadow:none; border-color:#cbd5e1; break-inside:avoid; }
    .print-btn { display:none; }
  }
</style>
</head>
<body>
  <div class="page">
    <header class="sheet-head">
      <h1>${esc(title)}</h1>
      <p>两点透视 · 直线草图练习（Vue + TypeScript 透视画板导出）</p>
      <div class="task">
        <strong>练习任务：</strong>先自己挪动水平线、拖动两个消失点（也可直接输入坐标），
        再逐边检查延长线是否收敛到对应消失点；短边与接近竖直的边先判断能否参与检查，
        最后对同一方向组做参照修正，并留意共用角点是否牵动邻边。
      </div>
      <div class="legend">${legend}</div>
    </header>
${cards}
    <p class="sheet-footer">本文件为完全自包含的练习图，可离线单独打开、打印或发给学生。生成时间：${new Date().toLocaleString('zh-CN')}</p>
  </div>
  <button class="print-btn" type="button" onclick="window.print()">打印 / 另存 PDF</button>
</body>
</html>`
}

/** 触发浏览器下载文本文件 */
export function downloadText(filename: string, text: string, mime = 'text/html'): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

/** 在新标签页打开生成的练习图（Blob） */
export function previewHTML(text: string): void {
  const blob = new Blob([text], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  window.open(url, '_blank')
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

// 供 Canvas 等模块复用的裁剪辅助（避免未使用告警时的树摇保留）
export const __exportUtils = { clipLineToRect }
