// 生成三张"大图"SVG 插图(含大量矢量节点, 体积可观), 仅供完整站使用。
// 用法: node scripts/gen-assets.mjs
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const outDir = join(dirname(fileURLToPath(import.meta.url)), '../src/full/assets')
mkdirSync(outDir, { recursive: true })

// 确定性伪随机, 保证重复生成结果一致
function rng(seed) {
  let s = seed
  return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
}

function makeSvg(seed, title, hue) {
  const rand = rng(seed)
  const parts = []
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="480" viewBox="0 0 1200 480">`)
  parts.push(`<rect width="1200" height="480" fill="hsl(${hue},30%,97%)"/>`)
  parts.push(`<text x="40" y="60" font-size="32" font-family="sans-serif" fill="#333">${title}</text>`)
  // 网格
  for (let x = 0; x <= 1200; x += 40) parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="480" stroke="hsl(${hue},20%,90%)" stroke-width="1"/>`)
  for (let y = 0; y <= 480; y += 40) parts.push(`<line x1="0" y1="0" x2="1200" y2="${y}" stroke="hsl(${hue},20%,90%)" stroke-width="1"/>`)
  // 大量结构节点与连线, 模拟复杂剖面图
  const nodes = []
  for (let i = 0; i < 900; i++) {
    const x = Math.round(rand() * 1160 + 20)
    const y = Math.round(rand() * 400 + 60)
    nodes.push([x, y])
  }
  for (let i = 1; i < nodes.length; i++) {
    const [x1, y1] = nodes[i - 1]
    const [x2, y2] = nodes[i]
    parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="hsl(${hue},45%,${55 + Math.round(rand() * 20)}%)" stroke-width="1.2" opacity="0.7"/>`)
  }
  for (const [x, y] of nodes) {
    const r = (rand() * 4 + 1.5).toFixed(2)
    parts.push(`<circle cx="${x}" cy="${y}" r="${r}" fill="hsl(${hue},60%,${35 + Math.round(rand() * 30)}%)"/>`)
  }
  // 标注
  for (let i = 0; i < 120; i++) {
    const x = Math.round(rand() * 1100 + 40)
    const y = Math.round(rand() * 420 + 40)
    parts.push(`<text x="${x}" y="${y}" font-size="10" font-family="monospace" fill="#888">P${i}(${x},${y})</text>`)
  }
  parts.push(`</svg>`)
  return parts.join('\n')
}

const files = {
  'guitar-anatomy.svg': makeSvg(42, '吉他结构剖面示意', 28),
  'piano-action.svg': makeSvg(1337, '钢琴击弦机结构示意', 210),
  'wind-bore.svg': makeSvg(2024, '木管内膛结构示意', 130),
}
for (const [name, svg] of Object.entries(files)) {
  writeFileSync(join(outDir, name), svg)
  console.log(name, (Buffer.byteLength(svg) / 1024).toFixed(1) + ' KiB')
}
