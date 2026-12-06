/**
 * 端到端自查脚本（Playwright + 系统 Chrome，无需下载浏览器）。
 * 用法：
 *   npm run dev -- --port 5180 --strictPort   # 或使用已启动的 dev server
 *   BASE_URL=http://127.0.0.1:5180 node scripts/verify.mjs
 *
 * 覆盖 prompt 的 6 条要求：
 *  1. 两个示例页打开聚焦 / 背景锁定
 *  2. 窄屏档位、模拟键盘（含自动弹起）、转屏后继续键可点、焦点行可见
 *  3. 错误摘要切换、跳到第一处错误、背景滚动位置还原
 *  4. 确认层 Esc 层级与焦点归还、连续开关
 *  5. 保存失败 + 迟到回执，关闭重开修改后旧回执不清空内容
 *  6. 窄屏/桌面走通两个样例 + 重新开始入口
 */
import { chromium } from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173'
const SHOT_DIR = path.join(__dirname, '.shots')
fs.mkdirSync(SHOT_DIR, { recursive: true })

const results = []
function check(name, cond, extra = '') {
  results.push({ name, ok: Boolean(cond) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? `  ::  ${extra}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitReady() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(BASE)
      if (res.ok) return
    } catch {
      /* retry */
    }
    await sleep(500)
  }
  throw new Error(`dev server not reachable at ${BASE}`)
}

/** 在页面里测量“继续键 vs 模拟键盘”的真实几何与命中。 */
async function probeContinue(page) {
  return page.evaluate(() => {
    const screen = document.querySelector('.stage-screen')?.getBoundingClientRect()
    const kbEl = document.querySelector('.fake-kb')
    const kbHeight = kbEl ? kbEl.getBoundingClientRect().height : 0
    const btn = document.querySelector('[data-sheet-continue]')
    if (!screen || !btn) {
      return {
        exists: false,
        mode: document.querySelector('[data-testid="error-jump-first"]') ? 'errors' : 'closed',
      }
    }
    const r = btn.getBoundingClientRect()
    const visibleBottom = screen.bottom - kbHeight
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return {
      exists: true,
      gap: Math.round(visibleBottom - r.bottom),
      hit: Boolean(hit && (btn.contains(hit) || hit === btn)),
      hitTag: hit?.tagName ?? null,
      covered: r.bottom > visibleBottom + 1 || r.top >= visibleBottom,
      width: Math.round(r.width),
    }
  })
}

async function activeId(page) {
  return page.evaluate(() => document.activeElement?.id ?? null)
}
async function activeHasAttr(page, attr) {
  return page.evaluate((a) => document.activeElement?.hasAttribute(a) ?? false, attr)
}
async function stageScrollTop(page) {
  return page.evaluate(() => document.querySelector('.stage-scroll')?.scrollTop ?? -1)
}
async function shot(page, name) {
  await page.screenshot({ path: path.join(SHOT_DIR, name) }).catch(() => {})
}

async function main() {
  await waitReady()

  let browser
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true })
  } catch {
    browser = await chromium.launch({ headless: true })
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })
  const page = await context.newPage()
  const consoleErrors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))

  /* ---------- 0. 首页 ---------- */
  await page.goto(`${BASE}/#/`, { waitUntil: 'networkidle' })
  await page.waitForSelector('.device-frame', { timeout: 8000 })
  await page.waitForSelector('[data-testid="card-long"]')
  check('首页渲染两张示例卡片与实验台', await page.locator('[data-testid="card-short"]').count() === 1)
  await shot(page, '00-home.png')

  /* ---------- 1-3. 长表单：打开 / 焦点 / 锁背景 / 键盘 / 转屏 ---------- */
  await page.goto(`${BASE}/#/long`, { waitUntil: 'networkidle' })
  await page.waitForSelector('#open-long')
  await page.evaluate(() => {
    const s = document.querySelector('.stage-scroll')
    if (s) s.scrollTop = 520
  })
  const scrollBeforeOpen = await stageScrollTop(page)
  await page.click('#open-long-mid')
  await page.waitForSelector('.sheet-panel', { timeout: 5000 })
  await sleep(600) // 等待焦点 + 焦点联动键盘 + 过渡

  check('长表单打开后焦点落在第一个字段 lf-project', (await activeId(page)) === 'lf-project', `active=${await activeId(page)}`)
  const lockOverflow = await page.evaluate(() => getComputedStyle(document.querySelector('.stage-scroll')).overflowY)
  check('打开弹层后背景滚动容器被锁定(overflow hidden)', lockOverflow === 'hidden', lockOverflow)
  const scrollWhileOpen = await stageScrollTop(page)
  check('锁定期间背景滚动位置不漂移', Math.abs(scrollWhileOpen - scrollBeforeOpen) < 2, `${scrollBeforeOpen} -> ${scrollWhileOpen}`)

  const kbAfterFocus = await page.evaluate(() => document.querySelector('.fake-kb')?.getBoundingClientRect().height ?? 0)
  check('焦点联动：输入框聚焦后模拟键盘自动弹起(>250px)', kbAfterFocus > 250, `kb=${Math.round(kbAfterFocus)}`)

  let probe = await probeContinue(page)
  check('键盘弹起时「提交需求」继续键在键盘上方且中心点可命中', probe.exists && !probe.covered && probe.hit && (probe.gap ?? -1) >= -1, JSON.stringify(probe))
  await shot(page, '01-long-keyboard.png')

  // 半屏键盘
  await page.click('[data-testid="kb-460"]')
  await sleep(420)
  probe = await probeContinue(page)
  check('半屏 460 键盘下继续键仍可点到', probe.exists && !probe.covered && probe.hit && (probe.gap ?? -1) >= -1, JSON.stringify(probe))

  // 转屏（横屏，舞台变矮变宽，键盘被钳制）
  await page.click('[data-testid="rotate"]')
  await sleep(700)
  probe = await probeContinue(page)
  check('转屏横屏后继续键仍在可视区且可命中', probe.exists && !probe.covered && probe.hit, JSON.stringify(probe))
  // 转屏后把表单焦点放回首字段（真实转屏不会点击实验台按钮），等待自动露出
  await page.focus('#lf-project')
  await sleep(650)
  const focusVisibleInBody = await page.evaluate(() => {
    const body = document.querySelector('.sheet-body')
    const el = document.querySelector('#lf-project')
    if (!body || !el) return { ratio: 0, centered: false }
    const b = body.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    const overlap = Math.max(0, Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top))
    const ratio = r.height > 0 ? overlap / r.height : 0
    const centerY = r.top + r.height / 2
    const centered = centerY >= b.top && centerY <= b.bottom
    return { ratio, centered }
  })
  check('转屏后焦点所在行基本露出在内容区可视范围内', focusVisibleInBody.ratio >= 0.8 && focusVisibleInBody.centered, JSON.stringify(focusVisibleInBody))
  await shot(page, '02-rotated-landscape.png')

  await page.click('[data-testid="rotate"]')
  await page.click('[data-testid="kb-0"]')
  await sleep(500)

  /* ---------- 3. 错误摘要 → 第一处错误跳转 ---------- */
  await page.click('[data-sheet-continue]')
  await page.waitForSelector('[data-testid="error-jump-first"]', { timeout: 3000 })
  const errorCount = await page.locator('[data-error-key]').count()
  check('空表单提交后底部切换为错误摘要且列出 9 处错误', errorCount === 9, `count=${errorCount}`)
  await shot(page, '03-error-summary.png')

  await page.click('[data-testid="error-jump-first"]')
  await sleep(500)
  check('点「定位第一处错误」后焦点跳到 lf-project 并切回操作区', (await activeId(page)) === 'lf-project' && (await page.locator('[data-sheet-continue]').count()) === 1)
  const projectVisible = await page.evaluate(() => {
    const body = document.querySelector('.sheet-body')
    const el = document.querySelector('#lf-project')
    const b = body.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    const overlap = Math.max(0, Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top))
    return { ratio: r.height > 0 ? overlap / r.height : 0, centered: (r.top + r.height / 2) >= b.top && (r.top + r.height / 2) <= b.bottom }
  })
  check('第一处错误行被滚动露出', projectVisible.ratio >= 0.9 && projectVisible.centered, JSON.stringify(projectVisible))

  // 再次提交，点击摘要中具体的 phone 错误条
  await page.click('[data-sheet-continue]')
  await page.waitForSelector('[data-error-key="phone"]', { timeout: 3000 })
  await page.click('[data-error-key="phone"]')
  await sleep(500)
  check('点击错误摘要中的手机号条目后焦点跳到 lf-phone', (await activeId(page)) === 'lf-phone')

  /* ---------- 补全长表单 ---------- */
  await page.fill('#lf-project', '会员预约小程序')
  await page.fill('#lf-contact', '王工')
  await page.fill('#lf-phone', '13800138000')
  await page.fill('#lf-email', 'wang@example.com')
  await page.selectOption('#lf-type', '微信小程序')
  await page.check('input[name="lf-budget"][value="20–50 万"]')
  await page.fill('#lf-deadline', '2026-03-01')
  await page.fill('#lf-desc', '连锁健身工作室需要会员预约、课程排期、教练排班与微信支付，希望三期内上线。')
  await page.check('#lf-agree')
  await sleep(300)
  const remainingErrors = await page.locator('.field--error').count()
  check('逐项补全后行内错误全部清除', remainingErrors === 0, `remaining=${remainingErrors}`)

  /* ---------- 5a. 保存失败 ---------- */
  await page.click('[data-testid="arm-fail"]')
  check('失败脚本开关可武装', (await page.getAttribute('[data-testid="arm-fail"]', 'aria-checked')) === 'true')
  await page.click('[data-sheet-continue]')
  await page.waitForSelector('.save-banner--error', { timeout: 6000 })
  const failBanner = await page.locator('.save-banner--error').innerText()
  check('提交后展示保存失败横幅', /保存失败|500/.test(failBanner), failBanner.slice(0, 80))
  await page.waitForSelector('[data-receipt-status="failed"]', { timeout: 3000 })
  check('回执日志记录一次失败', await page.locator('[data-receipt-status="failed"]').count() >= 1)
  check('失败后已填内容保留', (await page.inputValue('#lf-project')) === '会员预约小程序')
  await sleep(300)
  check('失败开关一次性消费后自动复位', (await page.getAttribute('[data-testid="arm-fail"]', 'aria-checked')) === 'false')
  await shot(page, '04-save-failed.png')

  /* ---------- 4+5b. 迟到回执 / 确认层 Esc 层级 / 关闭重开 ---------- */
  await page.click('[data-testid="arm-late"]')
  await page.click('[data-sheet-continue]')
  await sleep(400)
  const savingText = await page.locator('[data-sheet-continue]').innerText()
  check('迟到请求进入保存中状态', /提交中/.test(savingText), savingText)

  // 点弹层右上角关闭 → 确认层
  await page.click('[data-sheet-close]')
  await page.waitForSelector('[data-testid="confirm-ok"]', { timeout: 3000 })
  check('脏表单点关闭后弹出弹层内确认层', await page.locator('.confirm-dialog').count() === 1)
  await sleep(320) // 等确认层进场动画结束，便于截图取证
  await shot(page, '05-confirm-layer.png')

  // Esc：只关最上层确认层，焦点回到打开它的 ✕
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid="confirm-ok"]', { state: 'detached', timeout: 2000 })
  check('Esc 先关闭最上层确认层', await page.locator('.confirm-dialog').count() === 0)
  check('确认层关闭后焦点回到弹层关闭按钮 ✕', await activeHasAttr(page, 'data-sheet-close'))

  // 再按 Esc：弹层的关闭逻辑被脏表单拦截，确认层再次出现（连续开关）
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid="confirm-ok"]', { timeout: 2000 })
  check('再次 Esc 触发弹层关闭确认（层级栈正确）', await page.locator('.confirm-dialog').count() === 1)
  // 用“继续填写”关闭确认层，焦点仍回到 ✕
  await page.click('[data-testid="confirm-cancel"]')
  await page.waitForSelector('[data-testid="confirm-ok"]', { state: 'detached', timeout: 2000 })
  check('点「继续填写」关闭确认层且焦点回到 ✕', await activeHasAttr(page, 'data-sheet-close'))

  // 再次打开确认层并确认“保留草稿并关闭”
  await page.click('[data-sheet-close]')
  await page.waitForSelector('[data-testid="confirm-ok"]', { timeout: 2000 })
  const scrollAtOpen = await stageScrollTop(page)
  await page.click('[data-testid="confirm-ok"]')
  await page.waitForSelector('.sheet-panel', { state: 'detached', timeout: 3000 })
  await sleep(300)
  check('确认保留草稿后弹层关闭', (await page.locator('.sheet-panel').count()) === 0)
  const scrollAfterClose = await stageScrollTop(page)
  check('关闭后背景页滚动位置还原到打开前', Math.abs(scrollAfterClose - scrollAtOpen) < 3, `open=${scrollAtOpen} close=${scrollAfterClose}`)
  check('弹层关闭后焦点回到页面打开按钮 #open-long-mid', (await activeId(page)) === 'open-long-mid', `active=${await activeId(page)}`)

  // 重开：草稿还在
  await page.click('#open-long')
  await page.waitForSelector('.sheet-panel', { timeout: 3000 })
  await sleep(400)
  check('关闭重开后焦点仍落到首个字段', (await activeId(page)) === 'lf-project')
  check('重开后上一回填写内容仍在（项目名）', (await page.inputValue('#lf-project')) === '会员预约小程序')
  check('重开后手机号草稿仍在', (await page.inputValue('#lf-phone')) === '13800138000')
  check('重开后协议勾选仍在', await page.isChecked('#lf-agree'))

  // 当前内容被修改 → 迟到回执返回时必须判定过期并忽略
  await page.fill('#lf-project', '会员预约小程序（迟到场景后我又改了）')
  await shot(page, '06-reopen-draft-edited.png')
  await page.waitForSelector('[data-receipt-status="stale"]', { timeout: 12000 })
  const staleText = await page.locator('[data-receipt-status="stale"]').last().innerText()
  check('迟到回执到达后被标记为 stale（已忽略）', /迟到|过期|更新/.test(staleText), staleText.replace(/\n/g, ' ').slice(0, 120))
  const toastText = await page.locator('.stage-toast').innerText().catch(() => '')
  check('出现“迟到回执已忽略、内容保留”提示', /迟到回执|已忽略/.test(toastText), toastText.slice(0, 100))
  check('旧回执没有清空当前填写内容', (await page.inputValue('#lf-project')).includes('迟到场景后我又改了'))
  check('当前描述内容未被回执改动', (await page.inputValue('#lf-desc')).includes('连锁健身工作室'))
  await shot(page, '07-late-receipt-ignored.png')

  /* ---------- 6. 重新开始入口 ---------- */
  await page.click('[data-testid="reset-all"]')
  await sleep(500)
  check('顶部重新开始会关闭打开中的弹层', (await page.locator('.sheet-panel').count()) === 0)
  check('重新开始清空回执日志', (await page.locator('[data-receipt-status]').count()) === 0)
  await page.click('#open-long')
  await page.waitForSelector('.sheet-panel')
  await sleep(300)
  check('重新开始后长表单字段恢复空白', (await page.inputValue('#lf-project')) === '' && (await page.inputValue('#lf-phone')) === '')
  await page.click('[data-sheet-close]')
  await sleep(400)
  // 空白表单直接关闭，不应出现确认层
  check('空白表单点关闭直接关弹层（无确认层）', (await page.locator('.confirm-dialog').count()) === 0 && (await page.locator('.sheet-panel').count()) === 0)

  /* ---------- 短表单完整链路（窄屏档位下先测） ---------- */
  await page.click('[data-testid="nav-short"]')
  await page.waitForSelector('#open-short')
  await page.click('#open-short')
  await page.waitForSelector('.sheet-panel')
  await sleep(500)
  check('短表单打开焦点在 sf-name', (await activeId(page)) === 'sf-name')
  await page.fill('#sf-name', '林小满')
  await page.click('[data-sheet-close]')
  await page.waitForSelector('[data-testid="confirm-ok"]')
  await sleep(320)
  await shot(page, '08-short-confirm.png')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid="confirm-ok"]', { state: 'detached' })
  check('短表单确认层 Esc 后焦点回到 ✕', await activeHasAttr(page, 'data-sheet-close'))
  await page.click('[data-testid="short-cancel"]')
  await page.waitForSelector('[data-testid="confirm-ok"]', { timeout: 2000 })
  await page.click('[data-testid="confirm-ok"]')
  await page.waitForSelector('.sheet-panel', { state: 'detached' })
  check('短表单确认保留草稿关闭后焦点回到页面按钮 #open-short', (await activeId(page)) === 'open-short', `active=${await activeId(page)}`)

  await page.click('#open-short')
  await page.waitForSelector('.sheet-panel')
  await sleep(300)
  check('短表单重开草稿保留（姓名）', (await page.inputValue('#sf-name')) === '林小满')
  await page.fill('#sf-phone', '13912345678')
  await page.selectOption('#sf-city', '上海')
  await page.click('[data-sheet-continue]')
  await page.waitForSelector('.success-view', { timeout: 5000 })
  check('短表单合法提交后进入成功视图并给出回执号', await page.locator('.success-receipt').innerText().then((t) => /RCP-/.test(t)))
  probe = await probeContinue(page)
  check('成功视图的「完成」主按钮同样在键盘/视口内可命中', probe.exists && probe.hit, JSON.stringify(probe))
  await shot(page, '09-short-success.png')
  await page.click('[data-sheet-continue]')
  await page.waitForSelector('.sheet-panel', { state: 'detached' })

  /* ---------- 桌面档位走两个样例 ---------- */
  await page.click('[data-testid="preset-desktop"]')
  await sleep(600)
  check('桌面档位切换为浏览器框舞台', await page.locator('.device-frame--desktop').count() === 1)

  await page.click('[data-testid="nav-long"]')
  await page.waitForSelector('#open-long')
  await page.click('#open-long')
  await page.waitForSelector('.sheet-panel')
  await sleep(600)
  probe = await probeContinue(page)
  check('桌面档长表单：继续键可点', probe.exists && probe.hit && !probe.covered, JSON.stringify(probe))
  const panelWidth = await page.evaluate(() => Math.round(document.querySelector('.sheet-panel').getBoundingClientRect().width))
  check('桌面档弹层宽度收窄到 max-width(540) 并居中', panelWidth <= 545, `width=${panelWidth}`)
  await page.click('[data-sheet-continue]')
  await page.waitForSelector('[data-testid="error-jump-first"]')
  check('桌面档长表单错误摘要同样可用', (await page.locator('[data-error-key]').count()) === 9)
  await page.click('[data-testid="error-jump-first"]')
  await sleep(400)
  check('桌面档错误跳转聚焦第一字段', (await activeId(page)) === 'lf-project')
  await page.click('[data-sheet-close]')
  await sleep(500)
  check('桌面档空白长表单可直接关闭', (await page.locator('.sheet-panel').count()) === 0)
  await shot(page, '10-desktop-long.png')

  await page.click('[data-testid="nav-short"]')
  await page.waitForSelector('#open-short')
  await page.click('#open-short')
  await page.waitForSelector('.sheet-panel')
  await sleep(400)
  await page.fill('#sf-name', '桌面测试')
  await page.fill('#sf-phone', '13700001111')
  await page.selectOption('#sf-city', '深圳')
  await page.click('[data-sheet-continue]')
  await page.waitForSelector('.success-view', { timeout: 5000 })
  check('桌面档短表单可走完全程到成功', await page.locator('.success-view').count() === 1)
  await shot(page, '11-desktop-short-success.png')
  await page.click('[data-sheet-continue]')
  await page.waitForSelector('.sheet-panel', { state: 'detached' })

  /* ---------- 真实窄浏览器窗口 ---------- */
  await page.setViewportSize({ width: 390, height: 844 })
  await sleep(500)
  await page.click('[data-testid="preset-phone390"]')
  await sleep(600)
  await page.evaluate(() => {
    const w = document.querySelector('.workspace')
    if (w) w.scrollTop = 0
  })
  await page.click('[data-testid="nav-short"]')
  await page.waitForSelector('#open-short')
  await page.click('#open-short')
  await page.waitForSelector('.sheet-panel')
  await sleep(700)
  probe = await probeContinue(page)
  check('真实 390px 浏览器窗口 + 手机档位：继续键可点', probe.exists && probe.hit && !probe.covered, JSON.stringify(probe))
  const noHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
  check('窄窗口下页面无横向溢出', noHorizontalOverflow)
  await shot(page, '12-real-narrow-390.png')

  /* ---------- 控制台错误 ---------- */
  await sleep(500)
  check('浏览器控制台无 error / 未捕获异常', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '))

  await browser.close()

  const failed = results.filter((r) => !r.ok)
  console.log(`\n===== 验证结果：${results.length - failed.length}/${results.length} 通过 =====`)
  fs.writeFileSync(
    path.join(SHOT_DIR, 'verify-result.json'),
    JSON.stringify({ total: results.length, passed: results.length - failed.length, failed: failed.map((r) => r.name), consoleErrors }, null, 2),
  )
  if (failed.length > 0 || consoleErrors.length > 0) {
    console.error('失败项：')
    for (const r of failed) console.error(` - ${r.name}`)
    if (consoleErrors.length) console.error('控制台错误：\n' + consoleErrors.join('\n'))
    process.exit(1)
  }
}

main().catch((err) => {
  console.error('验证脚本异常：', err)
  process.exit(2)
})
