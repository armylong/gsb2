import { chromium } from 'playwright-core'
import fs from 'node:fs'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } })
const errors = []
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message))

await page.goto('http://127.0.0.1:5180/', { waitUntil: 'networkidle' })
await page.waitForTimeout(900)
await page.screenshot({ path: '/tmp/e2e-1-corner.png' })

async function clickScene(text) {
  await page.locator('.scene-btn', { hasText: text }).first().click()
  await page.waitForTimeout(600)
}

await clickScene('消失点在图外')
await page.screenshot({ path: '/tmp/e2e-2-outside.png' })
console.log('outside badges:', await page.locator('.badge-pill').count())
const refText = await page.locator('.group-card').nth(0).locator('.vp-status').innerText()
console.log('VP-A status:', refText)

await clickScene('共享角点改坏邻边')
await page.waitForTimeout(400)
await page.screenshot({ path: '/tmp/e2e-3-shared.png' })
const summaryDefault = (await page.locator('.plan-summary').first().innerText()).replace(/\n/g, ' ')
console.log('default plan (preserve on):', summaryDefault)
console.log('conflict cards default:', await page.locator('.conflict-card').count())
console.log('first conflict:', (await page.locator('.conflict-card').first().innerText().catch(() => '')).slice(0, 260))

// 切到两端自由 + 取消保留共用角点 => 应出现 sLM 共享点冲突
await page.locator('.radio-row label', { hasText: '两端自由' }).click()
await page.locator('.check-row.strong input').uncheck()
await page.waitForTimeout(300)
const summaryFree = (await page.locator('.plan-summary').first().innerText()).replace(/\n/g, ' ')
console.log('free plan:', summaryFree)
console.log('conflict cards free:', await page.locator('.conflict-card').count())
await page.screenshot({ path: '/tmp/e2e-4-conflict.png' })

await page.locator('.apply-btn').click()
await page.waitForTimeout(500)
console.log('toast after apply:', await page.locator('.toast').innerText().catch(() => ''))
await page.keyboard.press('Control+z')
await page.waitForTimeout(400)
console.log('toast after undo:', await page.locator('.toast').innerText().catch(() => ''))

// 回主场景：点检查行选中边，拖端点
await clickScene('街角路口')
await page.waitForTimeout(500)
await page.locator('.edge-row').first().click()
await page.waitForTimeout(250)
const handles = page.locator('.endpoint-handle')
const hc = await handles.count()
console.log('handles after row select:', hc)
const box = await handles.first().boundingBox()
console.log('first handle box:', JSON.stringify(box))
if (box) {
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  await page.mouse.move(cx + 70, cy + 36, { steps: 10 })
  await page.mouse.up()
  await page.waitForTimeout(400)
  await page.screenshot({ path: '/tmp/e2e-5-drag.png' })
  const undoDisabled = await page.locator('.history-group .top-btn').first().isDisabled()
  console.log('undo disabled after real drag:', undoDisabled)
  await page.locator('.history-group .top-btn').first().click()
  await page.waitForTimeout(400)
  console.log('toast after drag-undo:', await page.locator('.toast').innerText().catch(() => ''))
}

// 导出当前画板
await page.locator('.export-top-btn').click()
await page.waitForTimeout(400)
await page.screenshot({ path: '/tmp/e2e-6-export.png' })
const [dl1] = await Promise.all([
  page.waitForEvent('download', { timeout: 10000 }),
  page.locator('.export-block').first().locator('.btn-primary').click(),
])
const p1 = await dl1.path()
const html1 = fs.readFileSync(p1, 'utf8')
console.log('current export:', dl1.suggestedFilename(), 'bytes=', html1.length, 'svg=', html1.includes('<svg'), 'refs=', html1.includes('VP-A'))

// 导出练习包
const [dl2] = await Promise.all([
  page.waitForEvent('download', { timeout: 10000 }),
  page.locator('.export-block').nth(1).locator('.btn-primary').click(),
])
const p2 = await dl2.path()
const html2 = fs.readFileSync(p2, 'utf8')
console.log('pack export bytes=', html2.length, 'cards=', (html2.match(/figure-card/g) || []).length,
  'has -560=', html2.includes('-560'), 'has 1580=', html2.includes('1580'), 'has shared brief=', html2.includes('共享角点'))
fs.writeFileSync('/tmp/export-pack-preview.html', html2)

await page.locator('.modal-close').click()
await page.waitForTimeout(200)

console.log('console/page errors:', errors.length)
for (const e of errors.slice(0, 12)) console.log('ERR>', e.slice(0, 400))
await browser.close()
console.log('E2E OK')
