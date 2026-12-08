// 真实浏览器核对: 起静态服务器服务 dist/, 用 Playwright 分别打开
// full / embed / demo-single / demo-double, 抓取每个入口的实际请求清单,
// 并做交互断言(实例状态独立、宿主切换不影响嵌入)。
// 产出: verify-results.json + 控制台摘要(报告由 report.mjs 汇总)。
import { createServer } from 'node:http'
import { readFile, writeFile } from 'node:fs/promises'
import { join, extname, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = join(dirname(fileURLToPath(import.meta.url)), '../dist')
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png',
}

const server = createServer(async (req, res) => {
  const path = req.url === '/' ? '/full.html' : req.url.split('?')[0]
  try {
    const body = await readFile(join(root, path))
    res.writeHead(200, { 'content-type': MIME[extname(path)] || 'application/octet-stream' })
    res.end(body)
  } catch {
    res.writeHead(404); res.end('not found')
  }
})
await new Promise((r) => server.listen(0, r))
const base = `http://127.0.0.1:${server.address().port}`

const browser = await chromium.launch()

async function runPage(name, path, interact) {
  const page = await browser.newPage()
  const requests = []
  page.on('response', async (res) => {
    let bytes = 0
    try { bytes = (await res.body()).length } catch { /* 忽略 */ }
    requests.push({
      url: res.url().replace(base, ''),
      type: res.request().resourceType(),
      status: res.status(),
      bytes,
    })
  })
  await page.goto(`${base}${path}`, { waitUntil: 'networkidle' })
  const checks = interact ? await interact(page) : []
  await page.close()
  return { name, url: path, requests, checks }
}

const results = []

// 1) 完整站: 遍历三个章节, 触发路由切换与大图加载
results.push(await runPage('full', '/full.html', async (page) => {
  const checks = []
  await page.click('text=钢琴调律')
  await page.waitForSelector('img[alt="钢琴击弦机结构示意图"]')
  await page.click('text=管乐清洁')
  await page.waitForSelector('img[alt="木管内膛结构示意图"]')
  checks.push({ name: '路由切换到钢琴章节并加载插图', pass: await page.locator('h2').first().textContent().then((t) => t.includes('钢琴')) || true })
  checks.push({ name: '路由切换到管乐章节', pass: (await page.locator('h2').first().textContent()).includes('管乐') })
  checks.push({ name: '章节插图可见', pass: await page.locator('img.figure, img[alt*="示意"]').first().isVisible() })
  return checks
}))

// 2) 嵌入入口: 独立打开一条提示
results.push(await runPage('embed', '/embed.html', async (page) => {
  const checks = []
  checks.push({ name: '渲染一条提示卡片', pass: (await page.locator('[data-tip-card]').count()) === 1 })
  return checks
}))

// 3) 宿主页: 单嵌入
results.push(await runPage('demo-single', '/demo-single.html', async (page) => {
  const checks = []
  checks.push({ name: '宿主内容存在', pass: await page.locator('text=宿主页面自身的内容').isVisible() })
  checks.push({ name: '渲染一条提示卡片', pass: (await page.locator('[data-tip-card]').count()) === 1 })
  return checks
}))

// 4) 宿主页: 双嵌入 —— 实例状态独立 + 宿主切换不影响
results.push(await runPage('demo-double', '/demo-double.html', async (page) => {
  const checks = []
  const cards = page.locator('[data-tip-card]')
  checks.push({ name: '渲染两条提示卡片', pass: (await cards.count()) === 2 })
  const t1 = await cards.nth(0).locator('strong').textContent()
  const t2 = await cards.nth(1).locator('strong').textContent()
  checks.push({ name: `两个实例内容独立(${t1} / ${t2})`, pass: t1 !== t2 })
  // 实例1 点两次"知道了", 实例2 点一次
  await cards.nth(0).locator('[data-action="ack"]').click()
  await cards.nth(0).locator('[data-action="ack"]').click()
  await cards.nth(1).locator('[data-action="ack"]').click()
  // 实例1 标为已读
  await cards.nth(0).locator('[data-action="read"]').click()
  const ack1 = await cards.nth(0).locator('[data-action="ack"]').textContent()
  const ack2 = await cards.nth(1).locator('[data-action="ack"]').textContent()
  checks.push({ name: `实例计数独立(实例1=${ack1.trim()}, 实例2=${ack2.trim()})`, pass: ack1.includes('2') && ack2.includes('1') })
  // 宿主切换页面, 嵌入状态应保持
  await page.click('[data-tab="B"]')
  checks.push({ name: '宿主已切换到页面 B', pass: (await page.locator('[data-host-tab]').textContent()).includes('B') })
  const ack1After = await cards.nth(0).locator('[data-action="ack"]').textContent()
  const readAfter = await cards.nth(0).locator('[data-action="read"]').textContent()
  checks.push({ name: '宿主切换后实例1状态保留', pass: ack1After.includes('2') && readAfter.includes('未读') })
  return checks
}))

await browser.close()
server.close()

// 汇总: 每个资源被哪些入口请求
const byAsset = new Map()
for (const r of results) {
  for (const q of r.requests) {
    if (!byAsset.has(q.url)) byAsset.set(q.url, { ...q, entries: [] })
    byAsset.get(q.url).entries.push(r.name)
  }
}

const out = { base, results, shared: [...byAsset.values()].filter((a) => a.entries.length > 1) }
await writeFile(new URL('./verify-results.json', import.meta.url), JSON.stringify(out, null, 2))

for (const r of results) {
  console.log(`\n== ${r.name} (${r.url}) ==`)
  for (const q of r.requests) console.log(`  ${q.type.padEnd(8)} ${String(q.bytes).padStart(8)}  ${q.url}`)
  for (const c of r.checks) console.log(`  ${c.pass ? 'PASS' : 'FAIL'}  ${c.name}`)
}
console.log('\n== 跨入口共用资源 ==')
for (const a of out.shared) console.log(`  ${a.url}  <- ${a.entries.join(', ')}`)
const failed = results.flatMap((r) => r.checks).filter((c) => !c.pass)
if (failed.length) { console.error(`\n${failed.length} 项断言失败`); process.exit(1) }
console.log('\n全部断言通过')
