/**
 * 端到端冒烟：用本机已安装的 Google Chrome + playwright-core 驱动构建产物。
 * 用法：先 `npm run build`，再 `npm run e2e`（脚本会自行启动 vite preview）。
 * 也可 `BASE_URL=http://127.0.0.1:5173 npm run e2e` 复用已在运行的 dev/preview。
 */
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
]
const chromePath = CHROME_CANDIDATES.find((p) => existsSync(p))
const BASE = process.env.BASE_URL || 'http://127.0.0.1:4273'
const PORT = 4273

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let previewProcess = null

async function waitForServer(url, timeoutMs = 20000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1500) })
      if (res.ok) return true
    } catch {
      /* 服务还没起来 */
    }
    await sleep(300)
  }
  return false
}

function startPreview() {
  const bin = resolve(repoRoot, 'node_modules/.bin/vite')
  previewProcess = spawn(bin, ['preview', '--port', String(PORT), '--host', '127.0.0.1'], {
    cwd: repoRoot,
    stdio: 'ignore',
  })
  previewProcess.on('error', (err) => console.error('preview 启动失败:', err))
}

async function main() {
  if (!chromePath) {
    console.error('未找到本机 Chrome/Chromium，无法运行 e2e 冒烟。')
    process.exit(2)
  }
  if (!process.env.BASE_URL) {
    if (!existsSync(resolve(repoRoot, 'dist/index.html'))) {
      console.error('缺少 dist/，请先执行 `npm run build`。')
      process.exit(2)
    }
    startPreview()
    const ok = await waitForServer(BASE + '/')
    if (!ok) {
      console.error('vite preview 未能在 20s 内就绪。')
      process.exit(2)
    }
  }

  const browser = await chromium.launch({
    executablePath: chromePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const consoleErrors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${String(err)}`))

  const results = []
  const check = (name, cond, extra = '') => {
    results.push({ name, ok: Boolean(cond) })
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`)
  }

  try {
    // ---- 1. 首屏分页 ----
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-testid="card-sp-0001"]', { timeout: 10000 })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="page-slot-1"] [data-card-id]').length === 12,
      null,
      { timeout: 10000 },
    )
    const firstCount = await page.locator('[data-testid="page-slot-1"] [data-testid^="card-sp-"]').count()
    check('首屏只加载第 1 页 12 张卡片（不抢跑第 2 页）', firstCount === 12, `实际 ${firstCount}`)
    check(
      '工具条显示总数 300',
      (await page.locator('[data-testid="list-meta"]').innerText()).includes('300'),
    )

    // ---- 2. 第 2 页首次失败 → 单独重试成功 ----
    await page.locator('[data-testid="console-open"]').click()
    await page.waitForSelector('[data-testid="dev-console"]')
    await page.fill('[data-testid="fail-page-input"]', '2')
    await page.locator('[data-testid="arm-fail"]').click()
    await page.waitForSelector('[data-testid="fail-armed-chip"]')
    await page.locator('[data-testid="console-close"]').click()

    await page.locator('[data-testid="sentinel"]').scrollIntoViewIfNeeded()
    await page.waitForSelector('[data-testid="page-error-2"]', { timeout: 12000 })
    const errorText = await page.locator('[data-testid="page-error-2"]').innerText()
    check('指定页首次加载失败出现页内错误块', errorText.includes('第 2 页'))

    await page.locator('[data-testid="retry-page-2"]').click()
    await page.waitForSelector('[data-testid="page-slot-2"] [data-testid="card-sp-0013"]', {
      timeout: 12000,
    })
    check('失败页单独重试后补入第 2 页', true)

    // ---- 3. 乱序并发 1–4 页：倒着到达也按页号归位、无重复 ----
    await page.locator('[data-testid="console-open"]').click()
    await page.waitForSelector('[data-testid="dev-console"]')
    await page.locator('[data-testid="base-latency"]').evaluate((el) => {
      el.value = '0'
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await page.locator('[data-testid="out-of-order-toggle"]').evaluate((el) => {
      el.checked = true
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await page.locator('[data-testid="console-close"]').click()

    await page.locator('[data-testid="drill-btn"]').click()
    // 乱序时第 1 页最慢、第 4 页最快：必须等四个页槽全部 settle 再校验归位
    await page.waitForFunction(
      () =>
        [1, 2, 3, 4].every(
          (p) =>
            document.querySelector(`[data-testid="page-slot-${p}"]`)?.getAttribute('data-page-status') === 'ok',
        ),
      null,
      { timeout: 25000 },
    )
    await page.waitForSelector('[data-testid="page-slot-4"] [data-testid="card-sp-0037"]', {
      timeout: 5000,
    })
    const firstOf = async (p, id) =>
      (await page.locator(`[data-testid="page-slot-${p}"] [data-testid="${id}"]`).count()) === 1
    check('乱序后第 1 页首位仍是 sp-0001', await firstOf(1, 'card-sp-0001'))
    check('乱序后第 2 页首位仍是 sp-0013', await firstOf(2, 'card-sp-0013'))
    check('乱序后第 3 页首位仍是 sp-0025', await firstOf(3, 'card-sp-0025'))
    check('乱序后第 4 页首位仍是 sp-0037', await firstOf(4, 'card-sp-0037'))
    const cardIds = await page.evaluate(() =>
      [...document.querySelectorAll('[data-card-id]')].map((el) => el.getAttribute('data-card-id')),
    )
    check('已渲染卡片 id 无重复', new Set(cardIds).size === cardIds.length, `${cardIds.length} 张`)

    // ---- 4. 刷新回到默认配置，加载到第 6 页，验证网页返回定位 ----
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-testid="card-sp-0001"]')
    for (let i = 0; i < 14; i += 1) {
      if ((await page.locator('[data-testid="card-sp-0065"]').count()) > 0) break
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
      await sleep(500)
    }
    await page.waitForSelector('[data-testid="card-sp-0065"]', { timeout: 15000 })

    await page.evaluate(() => {
      document.querySelector('[data-testid="card-sp-0065"]').scrollIntoView({ block: 'center' })
    })
    await sleep(400)
    await page.locator('[data-testid="card-link-sp-0065"]').click()
    await page.waitForURL('**/specimen/sp-0065', { timeout: 8000 })
    await page.waitForSelector('[data-testid="detail-name"]')
    check('卡片进入详情，URL 为 /specimen/sp-0065', page.url().includes('/specimen/sp-0065'))

    const anchorTopFromStorage = await page.evaluate(() => {
      const raw = sessionStorage.getItem('specimen-catalog:anchor-v1')
      return raw ? JSON.parse(raw).viewportTop : null
    })
    check('点击时锚点已写入 sessionStorage（含视口偏移）', typeof anchorTopFromStorage === 'number')

    await page.locator('[data-testid="back-button"]').click()
    await page.waitForURL('**/', { timeout: 8000 })
    await page.waitForSelector('[data-testid="card-sp-0065"]', { timeout: 10000 })
    await sleep(500)
    const restoredTop1 = await page.locator('[data-testid="card-sp-0065"]').evaluate(
      (el) => el.getBoundingClientRect().top,
    )
    check(
      '网页返回后回到同一项的同一视口位置（误差 ≤ 8px）',
      Math.abs(restoredTop1 - anchorTopFromStorage) <= 8,
      `锚点 ${anchorTopFromStorage?.toFixed(1)} / 恢复 ${restoredTop1.toFixed(1)}`,
    )
    check(
      '返回后目标卡带高亮标记',
      await page.locator('[data-testid="card-sp-0065"].is-anchor-target').count() === 1,
    )
    check('同项标题不重复出现（sp-0065 只有一张卡）',
      (await page.locator('[data-testid="card-sp-0065"]').count()) === 1)

    // ---- 5. 浏览器后退同样定位 ----
    await page.locator('[data-testid="card-link-sp-0065"]').click()
    await page.waitForURL('**/specimen/sp-0065')
    await page.waitForSelector('[data-testid="detail-name"]')
    const anchorTop2 = await page.evaluate(() => JSON.parse(sessionStorage.getItem('specimen-catalog:anchor-v1') || '{}').viewportTop)
    await page.goBack()
    await page.waitForURL('**/', { timeout: 8000 })
    await page.waitForSelector('[data-testid="card-sp-0065"]')
    await sleep(500)
    const restoredTop2 = await page.locator('[data-testid="card-sp-0065"]').evaluate(
      (el) => el.getBoundingClientRect().top,
    )
    check(
      '浏览器后退后同样回到锚点视口位置（误差 ≤ 10px）',
      Math.abs(restoredTop2 - anchorTop2) <= 10,
      `锚点 ${anchorTop2?.toFixed(1)} / 恢复 ${restoredTop2.toFixed(1)}`,
    )

    // ---- 6. 详情停留期间删除当前项 → 删除态 → 返回定位邻近 ----
    await page.locator('[data-testid="card-link-sp-0065"]').click()
    await page.waitForURL('**/specimen/sp-0065')
    await page.waitForSelector('[data-testid="detail-name"]')
    await page.locator('[data-testid="console-open"]').click()
    await page.waitForSelector('[data-testid="dev-console"]')
    await page.locator('[data-testid="delete-current-detail"]').click()
    await page.waitForSelector('[data-testid="detail-deleted"]', { timeout: 8000 })
    check('删除当前详情后详情页呈现删除态', true)
    await page.locator('[data-testid="console-close"]').click()
    await page.locator('[data-testid="deleted-back"]').click()
    await page.waitForURL('**/', { timeout: 8000 })
    await page.waitForSelector('[data-testid="relocate-banner"]', { timeout: 10000 })
    const bannerText = await page.locator('[data-testid="relocate-banner"]').innerText()
    check('返回出现删除邻近提示（含原名与邻居编号 TL-0066）',
      bannerText.includes('已被删除') && bannerText.includes('TL-0066'), bannerText.slice(0, 80))
    await page.waitForSelector('[data-testid="card-sp-0066"]', { timeout: 10000 })
    const neighborTop = await page.locator('[data-testid="card-sp-0066"]').evaluate(
      (el) => el.getBoundingClientRect().top,
    )
    check('邻近条目 sp-0066 被滚动到视口上部（60–220px）', neighborTop > 60 && neighborTop < 220, `top=${neighborTop.toFixed(0)}`)
    check('被删除的 sp-0065 不再出现在列表',
      (await page.locator('[data-testid="card-sp-0065"]').count()) === 0)

    // ---- 7. 详情停留期间换排序 → 找回存在的记录 ----
    await page.locator('[data-testid="card-link-sp-0010"]').click()
    await page.waitForURL('**/specimen/sp-0010')
    await page.waitForSelector('[data-testid="detail-name"]')
    await page.locator('[data-testid="console-open"]').click()
    await page.waitForSelector('[data-testid="dev-console"]')
    await page.locator('[data-testid="console-sort-name"]').click()
    await sleep(800)
    await page.locator('[data-testid="console-close"]').click()
    await page.locator('[data-testid="back-button"]').click()
    await page.waitForURL('**/', { timeout: 8000 })
    await page.waitForSelector('[data-testid="card-sp-0010"]', { timeout: 15000 })
    await sleep(600)
    const sortBanner = await page.locator('[data-testid="relocate-banner"]').innerText().catch(() => '')
    const sp10Top = await page.locator('[data-testid="card-sp-0010"]').evaluate(
      (el) => el.getBoundingClientRect().top,
    )
    check('换排序后返回按记录 sp-0010 重新定位（卡片在视口上部）', sp10Top > 40 && sp10Top < 360, `top=${sp10Top.toFixed(0)}`)
    check('排序切换提示文案正确', sortBanner.includes('按名称拼音'))

    // ---- 8. 详情直链可独立打开 ----
    await page.goto(BASE + '/specimen/sp-0042', { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-testid="detail-name"]', { timeout: 10000 })
    const detailCode = await page.locator('[data-testid="detail-code"]').innerText()
    const linkHref = await page.locator('[data-testid="open-link"]').getAttribute('href')
    check('本地直链 /specimen/sp-0042 可直接打开详情', detailCode.trim() === 'TL-0042' && linkHref.endsWith('/specimen/sp-0042'), `${detailCode.trim()} / ${linkHref}`)

    // ---- 9. 窄屏：长说明换行、无横向溢出、滚动锚定生效 ----
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(() => sessionStorage.clear())
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-testid="card-sp-0007"]')
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    )
    check('390px 窄屏无横向溢出', overflow <= 1, `scrollWidth 差 ${overflow}`)

    await page.locator('[data-testid="expand-sp-0007"]').click()
    const longVisible = await page.locator('[data-testid="long-sp-0007"]').isVisible()
    const longText = await page.locator('[data-testid="long-sp-0007"]').innerText()
    check('超长说明样例 sp-0007 可展开且含 TRACE 追溯码', longVisible && longText.includes('TRACE'))
    const longOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    )
    check('展开超长说明后仍无横向溢出', longOverflow <= 1, `差 ${longOverflow}`)

    // 滚动锚定：把 sp-0004 对准参考线（top≈80，使其成为锚卡片），
    // 展开它上方且仍与视口相交的 sp-0003（屏外卡片受 content-visibility 跳过布局，不适合做位移源）
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="card-sp-0004"]')
      el.scrollIntoView({ block: 'start' })
      window.scrollBy(0, -80)
    })
    await sleep(500)
    const anchorBefore = await page.locator('[data-testid="card-sp-0004"]').evaluate(
      (el) => el.getBoundingClientRect().top,
    )
    check('锚定实验前 sp-0004 位于参考线附近（60–120px）', anchorBefore > 60 && anchorBefore < 120, `top=${anchorBefore.toFixed(0)}`)

    await page.evaluate(() => document.querySelector('[data-testid="expand-sp-0003"]').click())
    await sleep(500)
    const anchorAfterOn = await page.locator('[data-testid="card-sp-0004"]').evaluate(
      (el) => el.getBoundingClientRect().top,
    )
    check(
      '滚动锚定开启：上方 sp-0003 展开后，正在看的 sp-0004 位移 ≤ 10px',
      Math.abs(anchorAfterOn - anchorBefore) <= 10,
      `${anchorBefore.toFixed(0)} → ${anchorAfterOn.toFixed(0)}`,
    )

    // 收起 sp-0003（锚定开启时会补偿回原位），再关闭锚定做对照
    await page.evaluate(() => document.querySelector('[data-testid="expand-sp-0003"]').click())
    await sleep(500)
    await page.locator('[data-testid="anchor-toggle"]').evaluate((el) => {
      el.checked = false
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await sleep(150)
    const anchorBeforeOff = await page.locator('[data-testid="card-sp-0004"]').evaluate(
      (el) => el.getBoundingClientRect().top,
    )
    await page.evaluate(() => document.querySelector('[data-testid="expand-sp-0003"]').click())
    await sleep(500)
    const anchorAfterOff = await page.locator('[data-testid="card-sp-0004"]').evaluate(
      (el) => el.getBoundingClientRect().top,
    )
    check(
      '关闭滚动锚定后，上方展开会把 sp-0004 明显推走（位移 > 30px）',
      Math.abs(anchorAfterOff - anchorBeforeOff) > 30,
      `${anchorBeforeOff.toFixed(0)} → ${anchorAfterOff.toFixed(0)}`,
    )

    check('浏览器控制台无 error 级别日志', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '))
  } catch (err) {
    check('e2e 执行过程无异常', false, String(err && err.stack ? err.stack : err))
  } finally {
    await browser.close()
    if (previewProcess) {
      previewProcess.kill()
    }
  }

  const failed = results.filter((r) => !r.ok)
  console.log(`\nE2E 结果：${results.length - failed.length}/${results.length} 通过`)
  if (failed.length) {
    console.error('失败项：', failed.map((f) => f.name).join('\n  - '))
    process.exit(1)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
