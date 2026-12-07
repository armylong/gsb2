import type { ClothProject, Knot, Side, Stitch, Thread } from './types'
import { BOARD_H, BOARD_W, pointOnSide } from './geometry'
import { findAllConflicts } from './validation'

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function dirLabel(dir: Stitch['dir']): string {
  return dir === 'down' ? '正面→反面(扎下)' : '反面→正面(挑上)'
}

function sideLabel(side: Side): string {
  return side === 'front' ? '正面' : '反面'
}

interface BoardHole {
  id: number
  col: number
  row: number
}

function holeById(project: ClothProject, id: number): BoardHole | undefined {
  const index = id - 1
  const col = index % project.cols
  const row = Math.floor(index / project.cols)
  if (row >= project.rows) return undefined
  return { id, col, row }
}

interface VisSeg {
  x1: number
  y1: number
  x2: number
  y2: number
  color: string
  onBack: boolean
}

/** 收集一根线在指定面上可见的线段 */
function visibleSegments(thread: Thread, project: ClothProject, side: Side): VisSeg[] {
  const segs: VisSeg[] = []
  for (let i = 1; i < thread.stitches.length; i++) {
    const prev = thread.stitches[i - 1]
    const cur = thread.stitches[i]
    const segSide: Side = prev.dir === 'down' ? 'back' : 'front'
    if (segSide !== side) continue
    const h1 = holeById(project, prev.holeId)
    const h2 = holeById(project, cur.holeId)
    if (!h1 || !h2) continue
    const p1 = pointOnSide(h1, project.cols, project.rows, side)
    const p2 = pointOnSide(h2, project.cols, project.rows, side)
    segs.push({
      x1: p1.x,
      y1: p1.y,
      x2: p2.x,
      y2: p2.y,
      color: thread.color,
      onBack: side === 'back',
    })
  }
  return segs
}

/** 独立 SVG 字符串,供导出文档使用(不依赖 Vue) */
function renderBoardSvg(project: ClothProject, side: Side): string {
  const parts: string[] = []
  parts.push(
    `<svg viewBox="0 0 ${BOARD_W} ${BOARD_H}" xmlns="http://www.w3.org/2000/svg" class="route-svg" role="img" aria-label="${sideLabel(side)}路线图">`,
  )
  parts.push(
    `<rect x="8" y="8" width="${BOARD_W - 16}" height="${BOARD_H - 16}" rx="18" class="cloth-bg"/>`,
  )
  parts.push(
    `<text x="24" y="36" class="board-tag">${sideLabel(side)}视图${side === 'back' ? '(已左右镜像)' : ''}</text>`,
  )
  parts.push(
    `<text x="${BOARD_W - 24}" y="36" text-anchor="end" class="board-tag">${side === 'front' ? '左' : '右'} ← 方位 → ${side === 'front' ? '右' : '左'}</text>`,
  )

  // 孔
  for (let id = 1; id <= project.cols * project.rows; id++) {
    const hole = holeById(project, id)
    if (!hole) continue
    const p = pointOnSide(hole, project.cols, project.rows, side)
    parts.push(`<circle cx="${p.x}" cy="${p.y}" r="11" class="hole-ring"/>`)
    parts.push(`<text x="${p.x}" y="${p.y + 4}" text-anchor="middle" class="hole-num">${id}</text>`)
  }

  // 各线线段 + 针位记号
  for (const thread of project.threads) {
    for (const s of visibleSegments(thread, project, side)) {
      parts.push(
        `<line x1="${s.x1}" y1="${s.y1}" x2="${s.x2}" y2="${s.y2}" stroke="${s.color}" stroke-width="3" stroke-linecap="round" ${s.onBack ? 'stroke-dasharray="9 7" opacity="0.75"' : ''}/>`,
      )
    }
    thread.stitches.forEach((stitch, i) => {
      const hole = holeById(project, stitch.holeId)
      if (!hole) return
      const p = pointOnSide(hole, project.cols, project.rows, side)
      const arrives =
        (stitch.dir === 'down' && side === 'back') || (stitch.dir === 'up' && side === 'front')
      if (arrives) {
        parts.push(
          `<circle cx="${p.x}" cy="${p.y}" r="5" fill="${thread.color}" stroke="#fff" stroke-width="1.5"/>`,
        )
      } else {
        parts.push(
          `<circle cx="${p.x}" cy="${p.y}" r="5" fill="#fff" stroke="${thread.color}" stroke-width="2"/>`,
        )
      }
      parts.push(
        `<text x="${p.x + 10}" y="${p.y - 9}" class="order-badge" fill="${thread.color}">${i + 1}</text>`,
      )
    })
  }

  // 扎结
  for (const knot of project.knots) {
    const hole = holeById(project, knot.holeId)
    if (!hole) continue
    const p = pointOnSide(hole, project.cols, project.rows, side)
    parts.push(`<circle cx="${p.x}" cy="${p.y}" r="15" class="knot-ring"/>`)
    parts.push(
      `<text x="${p.x}" y="${p.y - 18}" text-anchor="middle" class="knot-label">结@${knot.holeId}</text>`,
    )
  }

  // 冲突
  for (const c of findAllConflicts(project)) {
    const thread = project.threads.find((t) => t.id === c.threadId)
    if (!thread) continue
    const right = thread.stitches[c.index + 1]
    const hole = right && holeById(project, right.holeId)
    if (!hole) continue
    const p = pointOnSide(hole, project.cols, project.rows, side)
    parts.push(`<circle cx="${p.x}" cy="${p.y}" r="18" class="conflict-ring"/>`)
    parts.push(
      `<text x="${p.x}" y="${p.y + 26}" text-anchor="middle" class="conflict-label">衔接冲突</text>`,
    )
  }

  parts.push('</svg>')
  return parts.join('')
}

function threadSeqTable(thread: Thread): string {
  const rows = thread.stitches
    .map((s, i) => {
      const before =
        i === 0 ? '—(起针)' : sideLabel(thread.stitches[i - 1].dir === 'down' ? 'back' : 'front')
      const after = sideLabel(s.dir === 'down' ? 'back' : 'front')
      const repeat = thread.stitches.slice(0, i).filter((x) => x.holeId === s.holeId).length + 1
      return `<tr>
        <td>${i + 1}</td>
        <td>${s.holeId}${repeat > 1 ? ` <span class="repeat">第${repeat}次</span>` : ''}</td>
        <td>${dirLabel(s.dir)}</td>
        <td>${before}</td>
        <td>${after}</td>
        <td>${s.note ? escapeHtml(s.note) : ''}</td>
      </tr>`
    })
    .join('')
  return `<table class="seq-table">
    <caption><span class="swatch" style="background:${thread.color}"></span>${escapeHtml(thread.name)} · 共 ${thread.stitches.length} 针</caption>
    <thead><tr><th>针序</th><th>孔号</th><th>穿针方向(从哪面到哪面)</th><th>下针前线头在</th><th>穿完线头在</th><th>备注</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`
}

function knotTable(project: ClothProject, knots: Knot[]): string {
  if (knots.length === 0) {
    return '<p class="muted">本布样没有扎结(画面相交的线不视为打结)。</p>'
  }
  const rows = knots
    .map((k) => {
      const names = k.threadIds
        .map((id) => escapeHtml(project.threads.find((t) => t.id === id)?.name ?? id))
        .join('、')
      return `<tr><td>${k.holeId}</td><td>${names}</td><td>${k.note ? escapeHtml(k.note) : ''}</td></tr>`
    })
    .join('')
  return `<table class="seq-table knot-table">
    <caption>扎结记录(仅同孔扎结才连接)</caption>
    <thead><tr><th>孔号</th><th>连接的线</th><th>备注</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`
}

/** 导出一份可直接打开/打印的双面路线图文档 */
export function exportStandaloneHtml(project: ClothProject): string {
  const conflicts = findAllConflicts(project)
  const conflictHtml = conflicts.length
    ? `<section class="conflict-box"><h2>待处理的正反面衔接(${conflicts.length} 处)</h2><ul>${conflicts
        .map((c) => {
          const t = project.threads.find((x) => x.id === c.threadId)
          return `<li><b>${escapeHtml(t?.name ?? c.threadId)}</b>:${escapeHtml(c.message)}</li>`
        })
        .join('')}</ul></section>`
    : '<p class="muted">所有线段正反面衔接正常。</p>'

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<title>${escapeHtml(project.title)} · 双面路线图</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: "PingFang SC", "Microsoft YaHei", sans-serif; margin: 28px; color: #23303a; }
  h1 { font-size: 22px; } h2 { font-size: 17px; margin: 22px 0 8px; }
  .meta { color: #5b6b78; font-size: 13px; }
  .boards { display: flex; gap: 20px; flex-wrap: wrap; }
  .board-card { border: 1px solid #d4dde4; border-radius: 14px; padding: 10px; flex: 1; min-width: 380px; }
  .route-svg { width: 100%; height: auto; display: block; }
  .cloth-bg { fill: #f6f1e6; stroke: #d8cfbb; stroke-width: 1.5; }
  .board-tag { font-size: 14px; font-weight: 700; fill: #6b5e44; }
  .hole-ring { fill: #fffdf6; stroke: #9a8f76; stroke-width: 1.5; }
  .hole-num { font-size: 11px; fill: #5d5341; text-anchor: middle; }
  .order-badge { font-size: 10px; font-weight: 700; }
  .knot-ring { fill: none; stroke: #b3401f; stroke-width: 2.5; stroke-dasharray: 4 3; }
  .knot-label { font-size: 11px; font-weight: 700; fill: #b3401f; }
  .conflict-ring { fill: none; stroke: #e02828; stroke-width: 2.5; }
  .conflict-label { font-size: 10px; font-weight: 700; fill: #e02828; }
  table { border-collapse: collapse; width: 100%; margin: 10px 0 18px; font-size: 13px; }
  caption { text-align: left; font-weight: 700; padding: 6px 0; }
  th, td { border: 1px solid #cfd8df; padding: 6px 9px; text-align: left; }
  th { background: #eef3f6; }
  .swatch { display: inline-block; width: 12px; height: 12px; border-radius: 3px; margin-right: 6px; vertical-align: middle; }
  .repeat { color: #b3401f; font-size: 11px; font-weight: 700; }
  .muted { color: #7a8794; }
  .conflict-box { border: 1.5px solid #e02828; border-radius: 10px; padding: 10px 16px; background: #fff5f5; }
  .legend { font-size: 12.5px; color: #5b6b78; }
  .legend b { color: #23303a; }
  @media print {
    body { margin: 10mm; }
    .board-card { break-inside: avoid; }
    table { break-inside: auto; }
    tr { break-inside: avoid; }
  }
</style>
</head>
<body>
  <h1>${escapeHtml(project.title)}</h1>
  <p class="meta">布样 ${project.cols} 列 × ${project.rows} 行,共 ${project.cols * project.rows} 个编号孔 · ${project.threads.length} 根线 · 生成时间 ${new Date().toLocaleString('zh-CN')}</p>
  <p class="legend">图例:实线=<b>正面</b>走线,虚线=<b>反面</b>走线;实心圆点=线头到达该面,空心圆=线头离开该面;孔旁数字为该线针序;红圈=扎结或衔接冲突。反面视图已按真实翻面做左右镜像。</p>
  <div class="boards">
    <div class="board-card">${renderBoardSvg(project, 'front')}</div>
    <div class="board-card">${renderBoardSvg(project, 'back')}</div>
  </div>
  <h2>逐针顺序表</h2>
  ${project.threads.map(threadSeqTable).join('')}
  <h2>扎结记录</h2>
  ${knotTable(project, project.knots)}
  <h2>正反面衔接检查</h2>
  ${conflictHtml}
</body>
</html>`
}

export function downloadTextFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
