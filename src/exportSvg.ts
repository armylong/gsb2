import {
  Crossing,
  GridData,
  LevelContours,
  Path,
  Transect,
} from './contour'

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function pathD(p: Path): string {
  const pts = p.pts
  let d = `M ${pts[0].x.toFixed(3)} ${pts[0].y.toFixed(3)}`
  for (let k = 1; k < pts.length; k++)
    d += ` L ${pts[k].x.toFixed(3)} ${pts[k].y.toFixed(3)}`
  if (p.closed) d += ' Z'
  return d
}

function niceScaleBar(cellMeters: number, k: number): number {
  const candidates = [50, 100, 200, 500, 1000, 2000, 5000, 10000]
  let best = candidates[0]
  for (const m of candidates) {
    const px = (m / cellMeters) * k
    if (px >= 50 && px <= 180) best = m
  }
  return best
}

export interface ExportOptions {
  grid: GridData
  contours: Map<number, LevelContours>
  levels: number[]
  selectedLevel: number | null
  transect: Transect | null
  crossings: Crossing[]
  interval: number
  cellMeters: number
}

// 生成独立 SVG:等高线 + 格点注记 + 比例尺 + 标高注记 + 测线,
// 坐标变换与页面一致,因此测线落点与页面上看到的完全对应。
export function buildSvg(o: ExportOptions): string {
  const { grid, cellMeters } = o
  const W = 1000
  const H = 800
  const margin = 70
  const k = Math.min(
    (W - 2 * margin) / grid.cols,
    (H - 2 * margin - 40) / grid.rows,
  )
  const ox = (W - grid.cols * k) / 2
  const oy = margin + 10
  const X = (x: number) => ox + x * k
  const Y = (y: number) => oy + y * k

  const parts: string[] = []
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="sans-serif">`,
  )
  parts.push(`<rect width="${W}" height="${H}" fill="white"/>`)
  parts.push(
    `<text x="${W / 2}" y="30" text-anchor="middle" font-size="18" font-weight="bold">等高线图(等高间距 ${o.interval} m,1 格 = ${cellMeters} m)</text>`,
  )

  // 含空值的格子铺阴影
  for (let i = 0; i < grid.rows; i++)
    for (let j = 0; j < grid.cols; j++) {
      const zs = [
        grid.z[i][j],
        grid.z[i][j + 1],
        grid.z[i + 1][j],
        grid.z[i + 1][j + 1],
      ]
      if (zs.some((v) => v == null))
        parts.push(
          `<rect x="${X(j)}" y="${Y(i)}" width="${k}" height="${k}" fill="#f0f0f0"/>`,
        )
    }

  // 网格线
  let gridLines = ''
  for (let j = 0; j <= grid.cols; j++)
    gridLines += `M ${X(j)} ${Y(0)} V ${Y(grid.rows)} `
  for (let i = 0; i <= grid.rows; i++)
    gridLines += `M ${X(0)} ${Y(i)} H ${X(grid.cols)} `
  parts.push(
    `<path d="${gridLines}" stroke="#cccccc" stroke-width="0.6" fill="none"/>`,
  )

  // 格点高程注记
  for (let i = 0; i <= grid.rows; i++)
    for (let j = 0; j <= grid.cols; j++) {
      const v = grid.z[i][j]
      if (v == null) {
        parts.push(
          `<text x="${X(j)}" y="${Y(i) + 3}" text-anchor="middle" font-size="9" fill="#bbbbbb">×</text>`,
        )
      } else {
        parts.push(
          `<circle cx="${X(j)}" cy="${Y(i)}" r="1.4" fill="#999999"/>`,
          `<text x="${X(j) + 3}" y="${Y(i) - 3}" font-size="9" fill="#888888">${v}</text>`,
        )
      }
    }

  // 等高线:普通标高细灰蓝,选中标高加粗红
  for (const lv of o.levels) {
    const lc = o.contours.get(lv)
    if (!lc) continue
    const sel = lv === o.selectedLevel
    const color = sel ? '#d62728' : '#4a6fa5'
    const w = sel ? 2.4 : 1.1
    for (const p of lc.paths)
      parts.push(
        `<path d="${pathD(p)}" transform="translate(${ox} ${oy}) scale(${k})" fill="none" stroke="${color}" stroke-width="${w}" vector-effect="non-scaling-stroke"/>`,
      )
    // 标高注记:放在该标高最长路径的中点
    const longest = lc.paths.reduce(
      (a, b) => (b.pts.length > a.pts.length ? b : a),
      lc.paths[0],
    )
    if (longest) {
      const mid = longest.pts[Math.floor(longest.pts.length / 2)]
      parts.push(
        `<text x="${X(mid.x)}" y="${Y(mid.y)}" text-anchor="middle" font-size="12" font-weight="${sel ? 'bold' : 'normal'}" fill="${color}" stroke="white" stroke-width="3" paint-order="stroke">${lv}</text>`,
      )
    }
  }

  // 测线与过等高线落点
  if (o.transect) {
    const { p0, p1 } = o.transect
    parts.push(
      `<line x1="${X(p0.x)}" y1="${Y(p0.y)}" x2="${X(p1.x)}" y2="${Y(p1.y)}" stroke="#222222" stroke-width="1.8" stroke-dasharray="7 4"/>`,
      `<circle cx="${X(p0.x)}" cy="${Y(p0.y)}" r="5" fill="white" stroke="#222" stroke-width="1.8"/>`,
      `<circle cx="${X(p1.x)}" cy="${Y(p1.y)}" r="5" fill="white" stroke="#222" stroke-width="1.8"/>`,
      `<text x="${X(p0.x)}" y="${Y(p0.y) - 10}" text-anchor="middle" font-size="14" font-weight="bold">A</text>`,
      `<text x="${X(p1.x)}" y="${Y(p1.y) - 10}" text-anchor="middle" font-size="14" font-weight="bold">B</text>`,
    )
    for (const c of o.crossings)
      parts.push(
        `<circle cx="${X(c.x)}" cy="${Y(c.y)}" r="3.4" fill="${c.level === o.selectedLevel ? '#d62728' : '#4a6fa5'}" stroke="white" stroke-width="1"/>`,
      )
  }

  // 比例尺
  const barM = niceScaleBar(cellMeters, k)
  const barPx = (barM / cellMeters) * k
  const bx = margin
  const by = H - 40
  parts.push(
    `<line x1="${bx}" y1="${by}" x2="${bx + barPx}" y2="${by}" stroke="black" stroke-width="2"/>`,
    `<line x1="${bx}" y1="${by - 5}" x2="${bx}" y2="${by + 5}" stroke="black" stroke-width="2"/>`,
    `<line x1="${bx + barPx}" y1="${by - 5}" x2="${bx + barPx}" y2="${by + 5}" stroke="black" stroke-width="2"/>`,
    `<text x="${bx + barPx / 2}" y="${by - 8}" text-anchor="middle" font-size="12">${barM} m</text>`,
  )
  parts.push(
    `<text x="${W - margin}" y="${by}" text-anchor="end" font-size="11" fill="#555">粗红线 = 选中标高 ${o.selectedLevel ?? '—'} m</text>`,
  )
  parts.push('</svg>')
  return parts.join('\n')
}

export function downloadSvg(svg: string, filename: string) {
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export { esc }
