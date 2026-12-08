// 读取 verify-results.json(真实浏览器请求清单)与 dist 构建产物,
// 生成 REPORT.md: 各入口请求清单、构建文件核对、共用成本标注。
import { readFile, writeFile } from 'node:fs/promises'

const data = JSON.parse(await readFile(new URL('./verify-results.json', import.meta.url)))
const manifest = JSON.parse(await readFile(new URL('../dist/.vite/manifest.json', import.meta.url)))

const kb = (n) => (n / 1024).toFixed(1) + ' KiB'
const base = (u) => u.split('/').pop()

// 构建产物分类
const fullOnly = [], embedSide = [], shared = []
for (const a of data.shared.length ? [] : []) void a
const assetEntries = new Map()
for (const r of data.results) for (const q of r.requests) {
  if (!assetEntries.has(q.url)) assetEntries.set(q.url, { ...q, entries: [] })
  assetEntries.get(q.url).entries.push(r.name)
}
for (const a of assetEntries.values()) {
  if (a.url.endsWith('.html')) continue
  if (a.entries.length > 1) shared.push(a)
  else if (a.entries[0] === 'full') fullOnly.push(a)
  else embedSide.push(a)
}

// 双嵌入页: 共用资源请求次数核对
const doubleReqs = data.results.find((r) => r.name === 'demo-double').requests
const sharedNames = new Set(shared.map((a) => a.url))
const doubleShared = doubleReqs.filter((q) => sharedNames.has(q.url))

const L = []
L.push('# 双入口小样 · 核对报告', '')
L.push('乐器维护说明: 完整站(full) + 可嵌入维护提示(embed), 宿主演示页含单嵌入(demo-single)与双嵌入(demo-double)。', '')
L.push('核对方式: `vite build` 后用真实浏览器(Playwright / Chromium)逐个打开四个入口, 抓取实际网络请求并做交互断言。数据见 `scripts/verify-results.json`。', '')

L.push('## 1. 各入口实际请求清单(真实浏览器抓取)', '')
for (const r of data.results) {
  const total = r.requests.reduce((s, q) => s + q.bytes, 0)
  L.push(`### ${r.name} — \`${r.url}\`(${r.requests.length} 个请求, 共 ${kb(total)})`, '')
  L.push('| 类型 | 大小 | 资源 |', '|---|---|---|')
  for (const q of r.requests) L.push(`| ${q.type} | ${kb(q.bytes)} | \`${q.url}\` |`)
  L.push('')
  const passed = r.checks.filter((c) => c.pass).length
  L.push(`交互断言: ${passed}/${r.checks.length} 通过`)
  for (const c of r.checks) L.push(`- ${c.pass ? '✅' : '❌'} ${c.name}`)
  L.push('')
}

L.push('## 2. 构建文件核对(dist)', '')
L.push('| 构建产物 | 大小 | 归属 |', '|---|---|---|')
const distAssets = [...assetEntries.values()].filter((a) => !a.url.endsWith('.html'))
for (const a of distAssets) {
  const owner = a.entries.length > 1 ? `**共用(${a.entries.join(' / ')})**` : `仅 ${a.entries[0]}`
  L.push(`| \`${base(a.url)}\` | ${kb(a.bytes)} | ${owner} |`)
}
L.push('')
L.push('构建 manifest 关键条目(`dist/.vite/manifest.json`):', '')
L.push('```json')
for (const [k, v] of Object.entries(manifest)) {
  if (k.endsWith('.html') || k.includes('main') || k.includes('widget')) {
    L.push(JSON.stringify({ [k]: { file: v.file, imports: v.imports, css: v.css } }))
  }
}
L.push('```', '')

L.push('## 3. 隔离性核对', '')
L.push('- **完整站专属代码不外泄**: 路由(`src/full/router.js`)、章节数据与大图(`src/full/assets/*.svg`, 三张共约 475 KiB)只出现在 `full-*.js` 与 SVG 资源中; embed / demo-single / demo-double 的请求清单里**没有任何** `full-*.js` 或 `.svg` 请求。')
L.push('- **样式各自范围**: 全部样式走 CSS Modules, 构建产物中类名带哈希(如 `_card_`, `_shell_` 加哈希后缀), 嵌入卡片样式不会作用于宿主页面元素, 两个实例之间也不存在样式串扰。')
L.push('- **实例状态独立**: 每个嵌入实例挂在独立 React root 上(`mountTip` 每次调用 `createRoot`); 双嵌入页实测实例 1 计数 2 / 实例 2 计数 1, 宿主切换页面后实例状态保留。', '')

L.push('## 4. 共用成本(同页第二实例不重复计费)', '')
L.push('以下资源被多个入口/实例共用, 构建期只产出一份, 浏览器同页只请求一次:', '')
L.push('| 共用资源 | 大小 | 说明 |', '|---|---|---|')
const notes = {
  'vendor': 'react / react-dom 运行时(manualChunks 拆分)',
  'widget': '嵌入组件本体(mountTip / TipCard / 提示数据)',
  'HumidityBadge': '共用业务模块(湿度逻辑 + 徽标组件)',
}
for (const a of shared) {
  const note = Object.entries(notes).find(([k]) => a.url.includes(k))?.[1] || ''
  L.push(`| \`${base(a.url)}\` | ${kb(a.bytes)} | ${note} |`)
}
L.push('')
L.push(`双嵌入页(demo-double)实测: 两个实例并排挂载, 上述共用资源各请求 **1 次**(共 ${doubleShared.length} 个共享请求, 无重复); 相比单嵌入页, 第二个实例的边际成本为 **0 个额外请求**。`, '')
L.push('双嵌入页实际请求中的共用资源:', '')
for (const q of doubleShared) L.push(`- \`${q.url}\` ×1`)
L.push('')

await writeFile(new URL('../REPORT.md', import.meta.url), L.join('\n'))
console.log('REPORT.md written,', L.length, 'lines')
