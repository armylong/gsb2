import { chromium } from 'playwright-core'

const URL = process.env.DRILL_URL ?? 'http://localhost:5174/'
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond, extra })
  console.log(`${cond ? 'PASS' : 'FAIL'} - ${name}${extra ? ` (${extra})` : ''}`)
}

const browser = await chromium.launch({ executablePath: chromePath, headless: true })
const page = await browser.newPage({ viewport: { width: 1360, height: 1100 } })
const consoleErrors = []
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()))
page.on('pageerror', (e) => consoleErrors.push(String(e)))
page.on('requestfailed', (r) => consoleErrors.push(`requestfailed ${r.url()}`))

const slotStatuses = () => page.locator('.entry-row .badge').allInnerTexts()
const confirmedInSlots = () => page.locator('.entry-row .badge.confirmed').count()
const failedInSlots = () => page.locator('.entry-row .badge.failed').count()
const uncertainInSlots = () => page.locator('.entry-row .badge.uncertain').count()

try {
  await page.goto(URL)
  await page.waitForSelector('h1')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await page.waitForSelector('h1')

  // 每片耗时调快
  await page.locator('input[type=range]').nth(0).fill('60')

  // --- 场景 1:分片失败 -> 只续传 -> 确认 ---
  await page.locator('select').first().selectOption('chunk')
  await page.locator('button', { hasText: '生成并加入配图' }).first().click()
  await page.waitForSelector('.entry-row .badge.failed', { timeout: 8000 })
  check('分片失败后槽位出现失败状态', (await failedInSlots()) >= 1, (await slotStatuses()).join('|'))

  const retryBtn = page.locator('.entry-row button', { hasText: '续传' }).first()
  check('出现断点续传按钮', await retryBtn.count())
  await retryBtn.click()
  await page.waitForSelector('.entry-row .badge.confirmed', { timeout: 8000 })
  check('续传后该格变为已确认', (await confirmedInSlots()) >= 1)
  await sleep(300)
  check('完成检查单出现 1 行', (await page.locator('.checklist-row').count()) === 1)

  // --- 场景 2:切到第二篇,清单独立 ---
  await page.locator('.tabs button').nth(1).click()
  await sleep(200)
  check('第二篇检查单为空', (await page.locator('.checklist-row').count()) === 0)
  check('第二篇槽位无已确认', (await confirmedInSlots()) === 0)

  await page.locator('select').first().selectOption('none')
  await page.locator('button', { hasText: '生成并加入配图' }).nth(1).click()
  await page.waitForSelector('.entry-row .badge.confirmed', { timeout: 8000 })
  check('第二篇配图已确认且检查单 1 行', (await page.locator('.checklist-row').count()) === 1)

  await page.locator('.tabs button').nth(0).click()
  await sleep(200)
  check('切回第一篇后检查单仍为 1 行', (await page.locator('.checklist-row').count()) === 1)

  // --- 场景 3:回执丢失但服务端已收到 -> 对账即确认,不重传 ---
  await page.locator('select').first().selectOption('ackLost')
  await page.locator('button', { hasText: '生成并加入配图' }).nth(0).click()
  await page.waitForSelector('.entry-row .badge.uncertain', { timeout: 8000 })
  check('回执丢失出现 uncertain', (await uncertainInSlots()) >= 1)
  check('出现对账确认按钮', (await page.locator('button', { hasText: '对账确认' }).count()) >= 1)
  const taskCountBeforeReconcile = await page.locator('.entry-row').count()
  await page.locator('button', { hasText: '对账确认' }).first().click()
  await sleep(400)
  check('对账后无 uncertain', (await uncertainInSlots()) === 0)
  check('对账直接确认、没有新增槽位条目', (await page.locator('.entry-row').count()) === taskCountBeforeReconcile)
  check('检查单增加到 2 行', (await page.locator('.checklist-row').count()) === 2)

  // --- 场景 4:回执丢失且服务端没收到 -> 对账查无 -> 从头重传 ---
  await page.locator('select').first().selectOption('ackLostGone')
  // 出处说明槽的生成按钮(文字)
  await page.locator('button', { hasText: '生成并加入说明' }).first().click()
  await page.waitForSelector('.entry-row .badge.uncertain', { timeout: 8000 })
  await page.locator('button', { hasText: '对账确认' }).first().click()
  await page.waitForSelector('.entry-row .badge.failed', { timeout: 4000 })
  const goneRow = page.locator('.entry-row', { hasText: '从头重传' })
  check('查无此文件后提示从头重传', (await goneRow.count()) >= 1)
  await page.locator('button', { hasText: '从头重传' }).first().click()
  await page.waitForSelector('.entry-row .badge.confirmed', { timeout: 8000 })
  check('从头重传后确认成功', (await confirmedInSlots()) >= 2)

  // --- 场景 5:传送中替换,旧任务脱钩留档,当前格走新文件 ---
  await page.locator('select').first().selectOption('none')
  // 先新增一份正文配图,趁它在途时立刻替换,确保是在途被脱钩
  await page.locator('button', { hasText: '生成并加入配图' }).nth(0).click()
  const uploadingRow = page.locator('.entry-row', { has: page.locator('.badge.uploading') }).first()
  await uploadingRow.waitFor({ timeout: 4000 })
  await uploadingRow.locator('button', { hasText: '替换这一格' }).click()
  await sleep(150)
  await page.locator('button', { hasText: '替换此格' }).first().click()
  await page.waitForSelector('.badge.detached', { timeout: 4000 })
  check('替换后旧任务标记脱钩', (await page.locator('.badge.detached').count()) >= 1)
  // 等脱钩的旧任务跑完,迟到确认应进入审计
  await page.waitForFunction(
    () => document.querySelector('.audit-list')?.textContent?.includes('迟到的确认'),
    { timeout: 6000 },
  )
  check('脱钩/历史面板有留档', (await page.locator('.history-item').count()) >= 1)
  // 等替换后的新任务也跑完,当前槽位应当全部已确认
  await page.waitForSelector('.entry-row .badge.uploading, .entry-row .badge.waiting', {
    state: 'detached',
    timeout: 8000,
  })
  check('当前槽位内全部已确认', (await page.locator('.entry-row .badge:not(.confirmed):not(.cap-badge)').count()) === 0)

  const auditText = await page.locator('.audit-list').innerText()
  check('审计记录包含内容指纹与迟到确认', auditText.includes('指纹') && auditText.includes('迟到的确认'))

  // --- 场景 6:刷新后状态可恢复,在途项变为可继续 ---
  await page.reload()
  await page.waitForSelector('h1')
  await sleep(300)
  check('刷新后已确认项仍在检查单', (await page.locator('.checklist-row').count()) >= 3)
  check('刷新后无在途卡死状态', (await page.locator('.badge.uploading,.badge.waiting').count()) === 0)

  check('全程无控制台错误', consoleErrors.length === 0, consoleErrors.join(' | '))

  await page.screenshot({ path: 'e2e/drill-final.png', fullPage: true })
} catch (e) {
  await page.screenshot({ path: 'e2e/drill-failure.png', fullPage: true })
  console.error('E2E 抛错:', e)
  results.push({ name: 'e2e-no-throw', ok: false, extra: String(e) })
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
await browser.close()
process.exit(failed.length ? 1 : 0)
