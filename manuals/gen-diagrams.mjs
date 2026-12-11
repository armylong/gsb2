// 生成设备示意图（柜门图 / 走线图），输出到 manuals/diagrams/。
// 图纸内容确定（按种子伪随机），重复运行产物一致。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'diagrams')
fs.mkdirSync(dir, { recursive: true })

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const svg = (w, h, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img">\n${body.join('\n')}\n</svg>\n`

const SPECS = [
  { file: 'a', name: '闸机控制器 SC-01', seed: 11 },
  { file: 'b', name: '自动检票机 AG-02', seed: 23 },
  { file: 'c', name: '屏蔽门控制柜 PSD-03', seed: 37 },
]

function doorSvg({ name, seed }) {
  const rnd = mulberry32(seed)
  const W = 800, H = 600
  const el = []
  el.push(`<rect width="${W}" height="${H}" fill="#f4f6f8"/>`)
  el.push(`<text x="70" y="38" font-size="22" fill="#0f172a" font-family="sans-serif">${name} · 柜门示意图</text>`)
  // 柜门本体
  el.push(`<rect x="60" y="56" width="680" height="492" rx="10" fill="#ffffff" stroke="#1f6feb" stroke-width="3"/>`)
  // 铰链
  for (const y of [116, 302, 488]) el.push(`<rect x="50" y="${y}" width="18" height="46" rx="4" fill="#94a3b8"/>`)
  // 门锁
  el.push(`<circle cx="700" cy="302" r="16" fill="none" stroke="#1f6feb" stroke-width="3"/>`)
  el.push(`<rect x="696" y="302" width="8" height="24" fill="#1f6feb"/>`)
  // 端子排 2 列 × 6 行
  const labels = ['L1', 'L2', 'L3', 'N', 'PE', '24V', 'COM', 'DO', 'DI', 'AO', 'AI', 'GND']
  let k = 0
  for (let col = 0; col < 2; col++) {
    for (let row = 0; row < 6; row++) {
      const x = 140 + col * 300, y = 116 + row * 64
      const hot = rnd() > 0.72
      el.push(`<rect x="${x}" y="${y}" width="180" height="44" rx="6" fill="${hot ? '#fff4e5' : '#eef2f7'}" stroke="#64748b"/>`)
      el.push(`<circle cx="${x + 22}" cy="${y + 22}" r="8" fill="${hot ? '#d6336c' : '#1f6feb'}"/>`)
      el.push(`<text x="${x + 42}" y="${y + 28}" font-size="17" fill="#0f172a" font-family="monospace">${labels[k % labels.length]}-${seed}${row}${col}</text>`)
      k++
    }
  }
  el.push(`<text x="70" y="582" font-size="14" fill="#64748b" font-family="sans-serif">图号 DR-${seed}-A · 比例 1:5 · 单位 mm</text>`)
  return svg(W, H, el)
}

function wiringSvg({ name, seed }) {
  const rnd = mulberry32(seed * 7 + 1)
  const W = 800, H = 600
  const el = []
  const mods = [
    { x: 90, y: 96, w: 180, h: 90, t: '主控板' },
    { x: 530, y: 96, w: 180, h: 90, t: '电源模块' },
    { x: 90, y: 400, w: 180, h: 90, t: 'I/O 扩展' },
    { x: 530, y: 400, w: 180, h: 90, t: '通信网关' },
  ]
  const colors = ['#d6336c', '#1f6feb', '#2f9e44', '#e8890c']
  el.push(`<rect width="${W}" height="${H}" fill="#fbfcfe"/>`)
  el.push(`<text x="70" y="38" font-size="22" fill="#0f172a" font-family="sans-serif">${name} · 走线示意图</text>`)
  const pairs = [[0, 1], [0, 2], [1, 3], [2, 3], [0, 3]]
  pairs.forEach(([a, b], i) => {
    const A = mods[a], B = mods[b]
    const x1 = A.x + A.w / 2, y1 = A.y + A.h / 2
    const x2 = B.x + B.w / 2, y2 = B.y + B.h / 2
    const midx = Math.round((x1 + x2) / 2 + (rnd() * 60 - 30))
    const c = colors[i % colors.length]
    el.push(`<polyline points="${x1},${y1} ${midx},${y1} ${midx},${y2} ${x2},${y2}" fill="none" stroke="${c}" stroke-width="3"${i % 2 ? ' stroke-dasharray="8 5"' : ''}/>`)
    el.push(`<circle cx="${midx}" cy="${Math.round((y1 + y2) / 2)}" r="4" fill="${c}"/>`)
    el.push(`<text x="${midx + 9}" y="${Math.round((y1 + y2) / 2) - 7}" font-size="13" fill="#475569" font-family="monospace">W${seed}${i}</text>`)
  })
  for (const m of mods) {
    el.push(`<rect x="${m.x}" y="${m.y}" width="${m.w}" height="${m.h}" rx="8" fill="#ffffff" stroke="#334155" stroke-width="2"/>`)
    el.push(`<text x="${m.x + m.w / 2}" y="${m.y + m.h / 2 + 6}" font-size="18" text-anchor="middle" fill="#0f172a" font-family="sans-serif">${m.t}</text>`)
    for (let p = 0; p < 4; p++) el.push(`<rect x="${m.x + 16 + p * 40}" y="${m.y + m.h - 6}" width="12" height="12" fill="#94a3b8"/>`)
  }
  el.push(`<text x="70" y="582" font-size="14" fill="#64748b" font-family="sans-serif">图号 WR-${seed}-A · 线缆规格见端子表</text>`)
  return svg(W, H, el)
}

for (const spec of SPECS) {
  fs.writeFileSync(path.join(dir, `door-${spec.file}.svg`), doorSvg(spec))
  fs.writeFileSync(path.join(dir, `wiring-${spec.file}.svg`), wiringSvg(spec))
  console.log(`generated door-${spec.file}.svg, wiring-${spec.file}.svg`)
}
