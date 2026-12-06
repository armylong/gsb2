/**
 * 端到端自检：用系统 Chrome（puppeteer-core）驱动构建产物。
 * 覆盖：两张页的「一键复现」报告、键盘焦点归还、真实鼠标长按拖选、
 * 真实触屏短按 / 滚动中止 / 长按拖动选章、控制台错误。
 * 运行：node scripts/e2e-check.mjs （需要先在 4173 起 preview）
 */
import puppeteer from 'puppeteer-core'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = Number(process.env.E2E_PORT || 4319)
const BASE = `http://127.0.0.1:${PORT}`

// 自启本项目的 preview（独立端口 + strictPort + 仅绑回环），避免共享机器上的端口串扰
const preview = spawn(
  process.execPath,
  [path.join(REPO, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'],
  { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] },
)
preview.stdout.on('data', (d) => process.stdout.write(`[preview] ${d}`))
preview.stderr.on('data', (d) => process.stderr.write(`[preview] ${d}`))
process.on('exit', () => {
  try { preview.kill('SIGTERM') } catch {}
})

const results = []
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail: String(detail) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitForServer(timeoutMs = 25000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(BASE)
      if (res.ok) {
        const html = await res.text()
        if (html.includes('双手势印章练习')) return true
      }
    } catch {
      /* 还没起来 */
    }
    await sleep(300)
  }
  return false
}

if (!(await waitForServer())) {
  console.error('preview 服务器未能在限定时间内提供本项目页面')
  preview.kill('SIGTERM')
  process.exit(2)
}
console.log(`preview ready at ${BASE}`)

const textOf = (pg, sel) => pg.$eval(sel, (el) => el.textContent ?? '').catch(() => '')
const countOf = (pg) => textOf(pg, '[data-testid="paper-count"] strong').then(Number)

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-first-run', '--no-default-browser-check', '--disable-dev-shm-usage', '--no-proxy-server'],
})
const errors = []
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 900 })
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`)
  })

  /* ---------- 桌面 · 滚动页 ---------- */
  await page.goto(`${BASE}/#/scroll`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('[data-testid="gesture-repro"]')
  await sleep(500)
  await page.screenshot({ path: '/tmp/stamp-scroll-desktop.png', fullPage: false })

  // 一键全部复现
  await page.click('[data-testid="repro-run-all"]')
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="repro-reports"] .report').length >= 4
      && !document.querySelector('[data-testid="repro-run-all"]').disabled,
    { timeout: 40000 },
  )
  await sleep(500)
  const reports = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="repro-reports"] .report')].map((r) => ({
      ok: r.dataset.reportOk === 'true',
      name: r.querySelector('.report__name')?.textContent?.trim() ?? '',
      fails: [...r.querySelectorAll('.report__step--fail')].map((f) => f.textContent?.trim()),
    })),
  )
  for (const r of reports) check(`复现报告通过：${r.name}`, r.ok, r.fails.join(' | '))

  const audit = await textOf(page, '[data-testid="audit-bar"]')
  check('滚动页对账条正常', audit.includes('对账正常'), audit.replace(/\s+/g, ' ').slice(0, 120))

  // 键盘 Enter 盖章
  const countBeforeKb = await countOf(page)
  await page.focus('[data-station-id="scroll-main"] [data-role="main"]')
  await page.keyboard.press('Enter')
  await sleep(300)
  const countAfterKb = await countOf(page)
  check('键盘 Enter 在主按钮盖一章', countAfterKb === countBeforeKb + 1, `${countBeforeKb} -> ${countAfterKb}`)
  const activeIsMain = await page.evaluate(() => {
    const a = document.activeElement
    return a?.dataset?.role === 'main' && a?.closest('[data-station-id="scroll-main"]')
  })
  check('键盘盖章后焦点仍在主按钮', !!activeIsMain)

  // Alt+↓ 打开选择 → Esc 取消 → 焦点归还
  await page.focus('[data-station-id="scroll-main"] [data-role="main"]')
  await page.keyboard.down('Alt')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.up('Alt')
  await page.waitForFunction(() => document.querySelector('[data-station-id="scroll-main"]').dataset.menuOpen === 'true', { timeout: 3000 })
  await sleep(300)
  await page.screenshot({ path: '/tmp/stamp-keyboard-menu.png' })
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.querySelector('[data-station-id="scroll-main"]').dataset.menuOpen !== 'true', { timeout: 3000 })
  await sleep(200)
  const focusReturned = await page.evaluate(() => {
    const a = document.activeElement
    return a?.dataset?.role === 'main' && a?.closest('[data-station-id="scroll-main"]') != null
  })
  check('Esc 取消后焦点回到原主按钮', !!focusReturned)

  // 键盘完整选章链路：▾ 按钮打开 → ↑↓ 选「通过」→ Enter 选定 → 焦点回主按钮 → 回车即用新章盖章
  await page.focus('[data-station-id="scroll-main"] [data-role="menu-trigger"]')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('[data-station-id="scroll-main"]').dataset.menuOpen === 'true', { timeout: 3000 })
  await sleep(250)
  await page.keyboard.press('ArrowDown')
  await sleep(60)
  await page.keyboard.press('ArrowDown')
  await sleep(60)
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('[data-station-id="scroll-main"]').dataset.menuOpen !== 'true', { timeout: 3000 })
  await sleep(250)
  const kbPick = await page.evaluate(() => ({
    seal: document.querySelector('[data-station-id="scroll-main"] .stamp-main__seal')?.textContent ?? '',
    focusMain: document.activeElement?.dataset?.role === 'main' && document.activeElement?.closest('[data-station-id="scroll-main"]') != null,
    pickLog: !!document.querySelector('.log-entry[data-kind="pick-keyboard"]'),
  }))
  check('键盘 ▾ 打开 + 方向键 + Enter 选定「通过」', kbPick.seal.includes('通过') && kbPick.pickLog, JSON.stringify(kbPick))
  check('键盘选章后焦点回到一号台主按钮', kbPick.focusMain)
  const countBeforeKbUse = await countOf(page)
  await page.keyboard.press('Enter') // 焦点已在主按钮：用新章名盖章
  await sleep(350)
  const kbUseStamp = await page.evaluate(() => {
    const marks = [...document.querySelectorAll('[data-testid="paper-scroll"] [data-stamp-id]')]
    const last = marks[marks.length - 1]
    return { seal: last?.dataset.sealId, station: last?.dataset.stationId, count: document.querySelector('[data-testid="paper-count"] strong').textContent }
  })
  check('键盘选定新章名后，主按钮回车盖的就是「通过」', kbUseStamp.seal === 'tongguo' && kbUseStamp.station === 'scroll-main' && Number(kbUseStamp.count) === countBeforeKbUse + 1, JSON.stringify(kbUseStamp))

  // 真实鼠标：二号台长按 → 拖到「通过」→ 松手选章（不盖章）
  await page.evaluate(() =>
    document.querySelector('[data-station-id="scroll-2"] [data-role="main"]').scrollIntoView({ block: 'center' }))
  await sleep(300)
  const mouseTest = await page.evaluate(() => {
    const root = document.querySelector('[data-station-id="scroll-2"]')
    const main = root.querySelector('[data-role="main"]')
    const before = document.querySelector('[data-testid="paper-count"] strong').textContent
    const r = main.getBoundingClientRect()
    const cx = r.left + r.width / 2
    const cy = r.top + r.height / 2
    const hit = document.elementFromPoint(cx, cy)
    const hitMain = hit?.closest?.('[data-role="main"]')
    return { before, cx, cy, hitTag: hit?.tagName, hitMainStation: hitMain?.closest?.('[data-station-id]')?.dataset?.stationId, scrollY: window.scrollY }
  })
  check('鼠标测试坐标落在二号台主按钮上（含内部印章元素）', mouseTest.hitMainStation === 'scroll-2', JSON.stringify(mouseTest))
  await page.mouse.move(mouseTest.cx, mouseTest.cy)
  await sleep(120)
  await page.mouse.down()
  await sleep(560) // 默认阈值 420ms
  const menuOpenedMouse = await page.evaluate(() => document.querySelector('[data-station-id="scroll-2"]').dataset.menuOpen === 'true')
  check('真实鼠标长按 420ms 打开二号台选择', menuOpenedMouse)
  if (!menuOpenedMouse) {
    const diag = await page.evaluate(() =>
      [...document.querySelectorAll('[data-station-id="scroll-2"] .log-entry')].slice(0, 3).map((l) => l.textContent))
    console.log('  diag scroll-2 logs:', JSON.stringify(diag, null, 1))
  }
  const opt = await page.evaluate(() => {
    const el = document.querySelector('[data-station-id="scroll-2"] [data-seal-id="tongguo"]')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  if (opt) {
    await page.mouse.move(opt.x, opt.y, { steps: 6 })
    await sleep(120)
    const highlighted = await page.evaluate(() => !!document.querySelector('[data-station-id="scroll-2"] .stamp-option.is-highlight[data-seal-id="tongguo"]'))
    check('鼠标拖动时高亮跟随到「通过」', highlighted)
    await page.mouse.up()
    await sleep(400)
    const mouseAfter = await page.evaluate(() => ({
      seal: document.querySelector('[data-station-id="scroll-2"] .stamp-main__seal')?.textContent ?? '',
      menuOpen: document.querySelector('[data-station-id="scroll-2"]').dataset.menuOpen,
      count: document.querySelector('[data-testid="paper-count"] strong').textContent,
      focusMain: document.activeElement?.dataset?.role === 'main' && document.activeElement?.closest('[data-station-id="scroll-2"]') != null,
    }))
    check('鼠标拖选后二号台当前章名变为「通过」', mouseAfter.seal.includes('通过'), mouseAfter.seal)
    check('鼠标长按拖选没有多盖章', mouseAfter.count === mouseTest.before, `${mouseTest.before} -> ${mouseAfter.count}`)
    check('拖选后面板关闭且焦点回到二号台主按钮', mouseAfter.menuOpen !== 'true' && mouseAfter.focusMain)

    // 选完的章可以接着用：焦点在二号台主按钮，回车立即用「通过」盖一枚
    const countBeforeUse = Number(mouseAfter.count)
    await page.keyboard.press('Enter')
    await sleep(350)
    const useStamp = await page.evaluate(() => {
      const marks = [...document.querySelectorAll('[data-testid="paper-scroll"] [data-stamp-id]')]
      const last = marks[marks.length - 1]
      return { seal: last?.dataset.sealId, station: last?.dataset.stationId, count: document.querySelector('[data-testid="paper-count"] strong').textContent }
    })
    check('鼠标拖选新章名后，回车即用「通过」继续盖章', useStamp.seal === 'tongguo' && useStamp.station === 'scroll-2' && Number(useStamp.count) === countBeforeUse + 1, JSON.stringify(useStamp))
  }

  await page.screenshot({ path: '/tmp/stamp-scroll-desktop-after.png', fullPage: true })

  /* ---------- 桌面 · 密集页复现 ---------- */
  await page.click('[data-testid="tab-dense"]')
  await page.waitForSelector('[data-testid="dense-grid"]')
  await sleep(400)
  const gridCount = await page.evaluate(() => document.querySelectorAll('[data-testid="dense-grid"] [data-station-id]').length)
  check('密集页渲染 24 颗组件', gridCount === 24, `实际 ${gridCount}`)
  await page.screenshot({ path: '/tmp/stamp-dense-desktop.png' })

  await page.click('[data-testid="repro-run-all"]')
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="gesture-repro"] .report').length >= 4
      && !document.querySelector('[data-testid="repro-run-all"]').disabled,
    { timeout: 40000 },
  )
  await sleep(500)
  const denseReports = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="gesture-repro"] .report')].map((r) => ({
      ok: r.dataset.reportOk === 'true',
      name: r.querySelector('.report__name')?.textContent?.trim() ?? '',
      fails: [...r.querySelectorAll('.report__step--fail')].map((f) => f.textContent?.trim()),
    })),
  )
  for (const r of denseReports) check(`密集页复现报告通过：${r.name}`, r.ok, r.fails.join(' | '))
  const denseAudit = await textOf(page, '[data-testid="audit-bar"]')
  check('密集页对账条正常', denseAudit.includes('对账正常'), denseAudit.replace(/\s+/g, ' ').slice(0, 120))

  /* ---------- 移动端触屏 ---------- */
  const mobile = await browser.newPage()
  await mobile.setViewport({ width: 390, height: 844, hasTouch: true, isMobile: true })
  mobile.on('pageerror', (e) => errors.push(`mobile pageerror: ${e.message}`))
  await mobile.goto(`${BASE}/#/scroll`, { waitUntil: 'networkidle0' })
  await mobile.waitForSelector('[data-testid="station-scroll-main"]')
  await sleep(400)
  await mobile.screenshot({ path: '/tmp/stamp-scroll-mobile.png' })

  // 真实触屏短按
  const mCountBefore = await countOf(mobile)
  await mobile.evaluate(() => document.querySelector('[data-station-id="scroll-main"] [data-role="main"]').scrollIntoView({ block: 'center' }))
  await sleep(300)
  const tapPt = await mobile.evaluate(() => {
    const r = document.querySelector('[data-station-id="scroll-main"] [data-role="main"]').getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  await mobile.touchscreen.touchStart(tapPt.x, tapPt.y)
  await sleep(70)
  await mobile.touchscreen.touchEnd()
  await sleep(500)
  const mCountAfter = await countOf(mobile)
  check('真实触屏轻点只盖一章', mCountAfter === mCountBefore + 1, `${mCountBefore} -> ${mCountAfter}`)

  // 触屏按住后向上滑动（手指上移 → 页面向下滚）→ 滚动中止，无多余章
  const scrollCountBefore = await countOf(mobile)
  const abortKindsBefore = await mobile.evaluate(() =>
    document.querySelectorAll('.log-entry[data-kind="abort-gesture"]').length)
  await mobile.evaluate(() =>
    document.querySelector('[data-station-id="scroll-main"] [data-role="main"]').scrollIntoView({ block: 'center' }))
  await sleep(300)
  const sp = await mobile.evaluate(() => {
    const r = document.querySelector('[data-station-id="scroll-main"] [data-role="main"]').getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  const scrollYBefore = await mobile.evaluate(() => window.scrollY)
  await mobile.touchscreen.touchStart(sp.x, sp.y)
  for (const dy of [24, 48, 76, 108, 140]) {
    await mobile.touchscreen.touchMove(sp.x, sp.y - dy) // 手指向上拖
    await sleep(24)
  }
  await mobile.touchscreen.touchEnd()
  await sleep(600)
  const scrollYAfter = await mobile.evaluate(() => window.scrollY)
  const scrollCountAfter = await countOf(mobile)
  const abortKindsAfter = await mobile.evaluate(() =>
    document.querySelectorAll('.log-entry[data-kind="abort-gesture"]').length)
  const newestAbort = await mobile.evaluate(() =>
    document.querySelector('.log-entry[data-kind="abort-gesture"] .log-entry__msg')?.textContent ?? '')
  check('触屏按住滑动后页面确实滚动', scrollYAfter > scrollYBefore + 20, `scrollY ${scrollYBefore} -> ${scrollYAfter}`)
  check('滚动中止没有多盖章', scrollCountAfter === scrollCountBefore, `${scrollCountBefore} -> ${scrollCountAfter}`)
  check('记录新增手势中止事件', abortKindsAfter > abortKindsBefore, `abort 日志 ${abortKindsBefore} -> ${abortKindsAfter}；${newestAbort.slice(0, 60)}`)
  await mobile.screenshot({ path: '/tmp/stamp-scroll-mobile-scrolled.png' })

  // 密集页真实触屏：长按 → 拖到选项 → 松手选章
  await mobile.click('[data-testid="tab-dense"]')
  await mobile.waitForSelector('[data-testid="dense-grid"]')
  await sleep(400)
  await mobile.screenshot({ path: '/tmp/stamp-dense-mobile.png' })
  const d0 = await mobile.evaluate(() => {
    const main = document.querySelector('[data-station-id="dense-5"] [data-role="main"]')
    main.scrollIntoView({ block: 'center' })
    const r = main.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, seal: document.querySelector('[data-station-id="dense-5"] .stamp-main__seal, [data-station-id="dense-5"]')?.textContent?.slice(0, 40) }
  })
  await sleep(300)
  const dp = await mobile.evaluate(() => {
    const r = document.querySelector('[data-station-id="dense-5"] [data-role="main"]').getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  const denseCountBefore = Number(await mobile.$eval('[data-testid="paper-count"] strong', (el) => el.textContent))
  await mobile.touchscreen.touchStart(dp.x, dp.y)
  await sleep(480) // dense 默认 300ms
  const denseMenuOpen = await mobile.evaluate(() => document.querySelector('[data-station-id="dense-5"]').dataset.menuOpen === 'true')
  check('密集格真实触屏长按打开选择', denseMenuOpen)
  const dOpt = await mobile.evaluate(() => {
    const el = document.querySelector('[data-station-id="dense-5"] [data-seal-id="fuhe"]')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  if (dOpt) {
    for (let i = 1; i <= 4; i++) {
      await mobile.touchscreen.touchMove(dp.x + (dOpt.x - dp.x) * (i / 4), dp.y + (dOpt.y - dp.y) * (i / 4))
      await sleep(20)
    }
    await mobile.touchscreen.touchMove(dOpt.x, dOpt.y)
    await sleep(60)
    await mobile.touchscreen.touchEnd()
    await sleep(500)
  } else {
    await mobile.touchscreen.touchEnd()
  }
  const denseTouchAfter = await mobile.evaluate(() => ({
    menuOpen: document.querySelector('[data-station-id="dense-5"]').dataset.menuOpen,
    sealId: document.querySelector('[data-station-id="dense-5"] [data-role="main"] [data-seal-id]')?.dataset?.sealId ?? '',
    count: document.querySelector('[data-testid="paper-count"] strong')?.textContent,
  }))
  check('密集格触屏拖选后切换到「复核」且面板关闭', denseTouchAfter.menuOpen !== 'true' && denseTouchAfter.sealId === 'fuhe', JSON.stringify(denseTouchAfter))
  check('密集格长按拖选没有盖章', Number(denseTouchAfter.count) === denseCountBefore, `${denseCountBefore} -> ${denseTouchAfter.count}`)
  await mobile.screenshot({ path: '/tmp/stamp-dense-mobile-after.png', fullPage: false })

  check('无页面 JS 错误', errors.length === 0, errors.slice(0, 5).join(' || '))
} catch (err) {
  check('E2E 脚本未抛异常', false, err?.stack ?? String(err))
} finally {
  await browser.close().catch(() => {})
  preview.kill('SIGTERM')
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} 项通过`)
process.exit(failed.length ? 1 : 0)
