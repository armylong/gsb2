/**
 * 端到端键盘演练脚本（node scripts/e2e-drill.mjs）。
 *
 * 自动：构建产物由 `npm run build` 生成后，脚本会启动 `vite preview`，
 * 用 Playwright（优先系统 Chrome，回退缓存的 Chromium）完成：
 *   1. 短表单：纯键盘（Tab/Enter）完成 发现错误 → 逐条修复 → 重新提交 → 成功；
 *   2. 两步表单：键盘切步、摘要串联修复全部 6 项 → 重新提交成功；
 *   3. 图注交换顺序 / 删除后，摘要仍按稳定 uid 定位眼下字段；
 *   4. 提交后立即改字段：迟到的旧异步错误不盖回，同轮其他错误保留；
 *   5. 版面条件必填与跨步骤双数值(DPI)联动。
 *
 * 退出码非 0 表示有断言失败。可用 E2E_BASE 指向已运行的服务（此时脚本不自启服务）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PORT = 4188
const BASE = process.env.E2E_BASE || `http://127.0.0.1:${PORT}`
const RESULTS_DIR = resolve(ROOT, 'e2e-results')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
function check(name, cond, detail = '') {
  results.push({ name, ok: Boolean(cond), detail })
  console.log(`${cond ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`)
}

let playwright
try {
  playwright = await import('playwright')
} catch {
  const { createRequire } = await import('node:module')
  const require = createRequire(import.meta.url)
  playwright = require('/Users/zhangzelong/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
}
const { chromium } = playwright

// ---------- 服务管理 ----------
let server = null
if (!process.env.E2E_BASE) {
  server = spawn(
    resolve(ROOT, 'node_modules/.bin/vite'),
    ['preview', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true },
  )
  server.stdout.on('data', (d) => process.env.E2E_DEBUG && process.stdout.write(`[preview] ${d}`))
  server.stderr.on('data', (d) => process.env.E2E_DEBUG && process.stderr.write(`[preview] ${d}`))
}

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE, { signal: AbortSignal.timeout(1000) })
      if (r.ok) return
    } catch {
      /* 还没起来 */
    }
    await sleep(500)
  }
  throw new Error('preview server 未在 30s 内就绪')
}

// ---------- 键盘操作辅助 ----------
async function gotoApp(page, view) {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' })
  if (view === 'wizard') {
    await page.getByRole('tab', { name: /两步展板表/ }).click()
    await page.waitForSelector('.wizard-page, .form-page', undefined, { timeout: 10000 })
  }
  await page.waitForSelector('.form-page', undefined, { timeout: 10000 })
}

/** 用键盘激活「提交演练」按钮（先聚焦再按 Enter，等价于键盘用户 Tab 到它） */
async function submitWithKeyboard(page) {
  const btn = page.getByRole('button', { name: '提交演练', exact: true }).first()
  await btn.focus()
  await page.keyboard.press('Enter')
}

async function waitSummaryCount(page, n) {
  await page.waitForFunction(
    (count) => document.querySelectorAll('.error-summary__item').length === count,
    n,
    { timeout: 20000 },
  )
}

async function focusedFieldKey(page) {
  return page.evaluate(() => {
    const el = document.activeElement
    return {
      key: el?.getAttribute?.('data-field-key') ?? null,
      id: el?.id ?? null,
      tag: el?.tagName ?? null,
    }
  })
}

/** 纯键盘清空当前输入框并写入（多种选择快捷键兜底，最后用原生 setter 保证模型同步） */
async function typeIntoFocused(page, text) {
  const currentValue = () => page.evaluate(() => document.activeElement?.value ?? '')
  // 先尝试 Home → Shift+End → Backspace
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+End')
  await page.keyboard.press('Backspace')
  if ((await currentValue()).length > 0) {
    // Mac Chrome：Cmd+A；其他平台：Ctrl+A
    await page.keyboard.press('Meta+a')
    await page.keyboard.press('Backspace')
  }
  if ((await currentValue()).length > 0) {
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Backspace')
  }
  if ((await currentValue()).length > 0) {
    await page.evaluate(() => {
      const el = document.activeElement
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
      setter?.call(el, '')
      el?.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  // insertText 走与 IME/打字相同的 input 提交路径，中文也可靠
  await page.keyboard.insertText(text)
  await sleep(40)
  const actual = await currentValue()
  if (actual !== text) throw new Error(`输入失败：期望「${text}」，实际「${actual}」`)
}

/**
 * 从当前字段按 Tab 找到字段旁「修好了，去下一项」按钮并回车，
 * 等待下一个字段获得焦点；若不存在（已是最后一项）返回 null。
 */
async function advanceToNextField(page) {
  let found = false
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab')
    const isNextBtn = await page.evaluate(
      () => document.activeElement?.classList?.contains('next-issue-btn') === true,
    )
    if (isNextBtn) {
      found = true
      break
    }
  }
  if (!found) return null
  await page.keyboard.press('Enter')
  try {
    await page.waitForFunction(
      () => {
        const el = document.activeElement
        return el && el.tagName === 'INPUT' && el.hasAttribute('data-field-key')
      },
      undefined,
      { timeout: 6000 },
    )
  } catch (e) {
    const dump = await page.evaluate(() => ({
      active: {
        tag: document.activeElement?.tagName,
        id: document.activeElement?.id,
        cls: document.activeElement?.className,
        text: document.activeElement?.textContent?.trim().slice(0, 80),
        html: document.activeElement?.outerHTML?.slice(0, 200),
      },
      summaryCount: document.querySelectorAll('.error-summary__item').length,
      nextButtons: [...document.querySelectorAll('.next-issue-btn')].map((b) => ({
        text: b.textContent.trim().slice(0, 30),
        visible: !!(b.offsetWidth || b.offsetHeight),
      })),
    }))
    console.log('[advance 失败现场]', JSON.stringify(dump, null, 2))
    throw e
  }
  await sleep(150)
  return (await focusedFieldKey(page)).key
}

/** 从摘要第一个条目开始的纯键盘修复演练；fixes: fieldKey -> 新值 */
async function keyboardDrill(page, fixes, expectedOrder) {
  // 提交后焦点应在摘要标题
  await page.waitForFunction(() => document.activeElement?.id === 'error-summary-title', undefined, { timeout: 8000 })
  // Tab 到第一条摘要并回车 → 定位首个字段
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await page.waitForFunction(
    () => {
      const el = document.activeElement
      return el && el.tagName === 'INPUT' && el.hasAttribute('data-field-key')
    },
    undefined,
    { timeout: 6000 },
  )
  await sleep(200)

  const order = []
  let key = (await focusedFieldKey(page)).key
  let guard = 0
  while (key && guard < 20) {
    guard += 1
    order.push(key)
    console.log(`[drill] 第 ${guard} 项字段：${key}`)
    const fix = fixes[key]
    if (!fix) throw new Error(`演练顺序中出现未准备修复值的字段：${key}`)
    await typeIntoFocused(page, fix)
    const next = await advanceToNextField(page)
    console.log(`[drill] 下一项字段：${next ?? '（无，结束）'}`)
    if (!next) break
    key = next
  }
  check('键盘修复顺序与摘要顺序一致', JSON.stringify(order) === JSON.stringify(expectedOrder),
    `实际顺序：${order.join(' → ')}`)

  // 重新提交 → 成功卡片且焦点移到成功标题
  await submitWithKeyboard(page)
  await page.waitForSelector('.success-card', undefined, { timeout: 20000 })
  await page.waitForFunction(() => document.activeElement?.classList?.contains('success-card__title'), undefined, { timeout: 5000 })
  check('重新提交后全部通过并进入成功态（焦点在成功标题）', true)
}

// ---------- 场景 ----------
async function scenarioShortDrill(browser, pageErrors) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.on('pageerror', (e) => pageErrors.push(`[short] ${e.message}`))
  await gotoApp(page, 'short')

  await submitWithKeyboard(page)
  await waitSummaryCount(page, 5) // 4 同步 + 1 延迟查重
  check('短表单摘要列出 5 项（含延迟预约码错误）',
    await page.locator('.error-summary').textContent().then((t) => t.includes('已被另一块展板占用')))

  await keyboardDrill(
    page,
    {
      'short.title': '智能学院成果展',
      'short.org': '计算机学院团委',
      'short.phone': '13800138000',
      'short.email': 'li@college.edu.cn',
      'short.bookingCode': 'ZB-1024',
    },
    ['short.title', 'short.org', 'short.phone', 'short.email', 'short.bookingCode'],
  )
  await page.close()
}

async function scenarioWizardDrill(browser, pageErrors) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } })
  page.on('pageerror', (e) => pageErrors.push(`[wizard-drill] ${e.message}`))
  await gotoApp(page, 'wizard')

  // 纯键盘从第 1 步进入第 2 步
  const nextStep = page.getByRole('button', { name: /下一步：填写内容与素材/ })
  await nextStep.focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-step-heading') === '2', undefined, { timeout: 5000 })
  check('键盘可从第 1 步进入第 2 步且焦点到步骤标题', true)

  await submitWithKeyboard(page)
  await waitSummaryCount(page, 6) // 4 同步 + 编号查重 + 图注3校对
  const summary = page.locator('.error-summary')
  check('两步表单摘要点名图注 2 与图注 3',
    (await summary.textContent()).includes('图注 2') && (await summary.textContent()).includes('图注 3'))
  check('摘要包含折叠区里的通栏标语与跨步 DPI 问题',
    (await summary.textContent()).includes('通栏主标语') && (await summary.textContent()).includes('DPI'))

  await keyboardDrill(
    page,
    {
      'wizard.title': '智能学院十年成果展',
      'wizard.boardCode': 'ZB-1024',
      'wizard.bannerSlogan': '明德笃学 智创未来',
      'wizard.imageWidthPx': '8000',
      'wizard.caption.cap_demo_b.text': '校门广场晨景',
      'wizard.caption.cap_demo_c.text': '图书馆自习区全景',
    },
    [
      'wizard.title',
      'wizard.boardCode',
      'wizard.bannerSlogan',
      'wizard.imageWidthPx',
      'wizard.caption.cap_demo_b.text',
      'wizard.caption.cap_demo_c.text',
    ],
  )
  await page.close()
}

async function scenarioCaptionIdentity(browser, pageErrors) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } })
  page.on('pageerror', (e) => pageErrors.push(`[caption] ${e.message}`))
  await gotoApp(page, 'wizard')
  await page.getByRole('button', { name: /下一步：填写内容与素材/ }).click()
  await submitWithKeyboard(page)
  await waitSummaryCount(page, 6)

  // 点击图注 3（cap_demo_c，待定）摘要条目 → 聚焦稳定 uid 的输入框
  await page.locator('.error-summary__item', { hasText: '含占位/待定字样' }).click()
  await page.waitForFunction(() => document.activeElement?.id === 'cap-text-cap_demo_c', undefined, { timeout: 6000 })
  check('点击图注3摘要 → 展开折叠并聚焦 cap_demo_c', true)

  // 把图注 2（cap_demo_b，空）下移，与图注 3 交换顺序
  await page.getByRole('button', { name: '下移图注 2' }).click()
  await sleep(300)

  const proofItem = page.locator('.error-summary__item', { hasText: '含占位/待定字样' })
  const proofText = await proofItem.textContent()
  check('交换顺序后，待定图注的摘要序号更新为图注 2', proofText.includes('图注 2'), proofText.replace(/\s+/g, ' ').slice(0, 120))
  const emptyItem = page.locator('.error-summary__item', { hasText: '文字内容不能为空' })
  check('交换顺序后，空图注序号更新为图注 3', (await emptyItem.textContent()).includes('图注 3'))

  // 点击重排后的待定条目 → 仍聚焦同一个 uid
  await proofItem.click()
  await page.waitForFunction(() => document.activeElement?.id === 'cap-text-cap_demo_c', undefined, { timeout: 6000 })
  check('重排后点摘要仍定位到 cap_demo_c（稳定身份而非下标）', true)

  // 删除现在排在第 3 位的空图注 cap_demo_b
  await page.getByRole('button', { name: '删除图注 3' }).click()
  await sleep(300)
  const captionRows = await page.locator('.caption-row').count()
  check('删除一条图注后列表剩 2 条', captionRows === 2, `rows=${captionRows}`)
  await page.waitForFunction(
    () => !document.querySelector('.error-summary')?.textContent?.includes('文字内容不能为空'),
    undefined,
    { timeout: 5000 },
  )
  check('被删图注的摘要条目消失', true)
  const proofStill = page.locator('.error-summary__item', { hasText: '含占位/待定字样' })
  check('其他图注的摘要条目保留', await proofStill.count() === 1)
  await proofStill.click()
  await page.waitForFunction(() => document.activeElement?.id === 'cap-text-cap_demo_c', undefined, { timeout: 6000 })
  check('删除后剩余图注摘要仍可定位 cap_demo_c', true)

  await page.close()
}

async function scenarioStaleGuard(browser, pageErrors) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } })
  page.on('pageerror', (e) => pageErrors.push(`[stale] ${e.message}`))
  await gotoApp(page, 'wizard')
  await page.getByRole('button', { name: /下一步：填写内容与素材/ }).click()

  await submitWithKeyboard(page)
  // 等提交后的焦点切换完成、异步任务已发出（mock 最短延迟 800ms）
  await page.waitForFunction(() => document.activeElement?.id === 'error-summary-title', undefined, { timeout: 5000 })
  await sleep(120)

  // 提交完马上展开图片区并修改 cap_demo_c（旧校对结果基于旧文本「图注待定…」）
  await page.locator('#wizard-images-panel-trigger').click()
  await page.locator('#cap-text-cap_demo_c').focus()
  await typeIntoFocused(page, '图书馆自习区全景（已修改）')

  // 等待所有延迟结果（旧 800ms + 防抖重跑 ~350+800ms）落定
  await sleep(2600)

  const summaryText = await page.locator('.error-summary').textContent()
  check('被修改字段的旧异步错误没有重新盖回（无「待定」校对错误）',
    !summaryText.includes('含占位/待定字样') && !summaryText.includes('图注待定'))
  check('同一轮未改动的编号查重错误仍保留（ZB-2026 占用）',
    summaryText.includes('已被占用'))
  check('同一轮仍适用的同步错误保留（标题过短、空图注2、通栏标语、DPI）',
    summaryText.includes('展板标题至少 6') &&
      summaryText.includes('图注 2 的文字内容不能为空') &&
      summaryText.includes('通栏主标语') &&
      summaryText.includes('DPI'))
  const c3Invalid = await page.locator('#cap-text-cap_demo_c').getAttribute('aria-invalid')
  check('刚修改的图注字段 aria-invalid 已清除', c3Invalid === null, `aria-invalid=${c3Invalid}`)

  await page.close()
}

async function scenarioConditionalAndCrossStep(browser, pageErrors) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } })
  page.on('pageerror', (e) => pageErrors.push(`[conditional] ${e.message}`))
  await gotoApp(page, 'wizard')

  // 第 1 步把版面从默认 banner 改成竖版 → 第 2 步条件必填项消失
  await page.locator('.layout-card').filter({ hasText: '竖版展板' }).click()
  await sleep(150)
  await page.getByRole('button', { name: /下一步：填写内容与素材/ }).click()
  await page.waitForSelector('.step-panel', undefined, { timeout: 5000 })
  check('非通栏版面时通栏标语必填项不渲染', await page.locator('#wz-slogan').count() === 0)
  check('显示条件说明文案', (await page.locator('#wizard-extras-panel').textContent()).includes('不需要通栏标语'))

  // 双数值联算读数：600px / 120cm ≈ 13 DPI
  await expectText(page.locator('.cross-readout'), '≈ 13 DPI')

  // 回第 1 步把板宽改成 240cm → 第 2 步读数随上一步变化 ≈ 6 DPI
  await page.getByRole('button', { name: /上一步/ }).click()
  await page.locator('#wz-width').click()
  await typeIntoFocused(page, '240')
  await page.getByRole('button', { name: /下一步：填写内容与素材/ }).click()
  await expectText(page.locator('.cross-readout'), '≈ 6 DPI')

  // 切回长条通栏 → 条件必填项重新出现
  await page.getByRole('button', { name: /上一步/ }).click()
  await page.locator('.layout-card').filter({ hasText: '长条通栏' }).click()
  await sleep(150)
  await page.getByRole('button', { name: /下一步：填写内容与素材/ }).click()
  await page.waitForSelector('#wz-slogan', { timeout: 5000 })
  check('重新选择长条通栏后通栏标语必填项出现', await page.locator('#wz-slogan').isVisible())

  await page.close()
}

async function expectText(locator, expected) {
  await locator.waitFor({ timeout: 5000 })
  const text = await locator.textContent()
  check(`联算读数包含「${expected}」`, text.includes(expected), text.replace(/\s+/g, ' ').trim())
}

// ---------- 主流程 ----------
const pageErrors = []

async function launchBrowser() {
  try {
    const b = await chromium.launch({ headless: true, channel: 'chrome' })
    console.log('使用系统 Google Chrome 运行')
    return b
  } catch (e) {
    console.log(`系统 Chrome 启动失败（${e.message.split('\n')[0]}），回退 Playwright 内置 Chromium`)
    return chromium.launch({ headless: true })
  }
}

// 每个场景使用独立浏览器实例：一个场景的浏览器异常不会拖垮后续场景
const scenarios = [
  ['short', '短表单纯键盘演练', scenarioShortDrill],
  ['wizard', '两步表单纯键盘演练', scenarioWizardDrill],
  ['caption', '图注身份 / 重排 / 删除', scenarioCaptionIdentity],
  ['stale', '延迟检查旧结果守卫', scenarioStaleGuard],
  ['conditional', '条件版面与跨数值联算', scenarioConditionalAndCrossStep],
]

try {
  await waitForServer()
  for (const [key, name, fn] of scenarios) {
    if (process.env.E2E_ONLY && process.env.E2E_ONLY !== key) continue
    console.log(`\n──── 场景：${name} ────`)
    let browser
    try {
      browser = await launchBrowser()
      await fn(browser, pageErrors)
    } catch (e) {
      console.error(`💥 场景「${name}」异常：`, e)
      check(`场景「${name}」正常完成`, false, String(e?.message ?? e).split('\n')[0])
      mkdirSync(RESULTS_DIR, { recursive: true })
      writeFileSync(resolve(RESULTS_DIR, `error-${key}.txt`), String(e?.stack ?? e))
    } finally {
      await browser?.close().catch(() => {})
    }
  }

  check('浏览器无未捕获页面错误', pageErrors.length === 0, pageErrors.join(' | '))
} catch (e) {
  console.error('💥 演练脚本异常：', e)
  mkdirSync(RESULTS_DIR, { recursive: true })
  writeFileSync(resolve(RESULTS_DIR, 'fatal-error.txt'), String(e?.stack ?? e))
  process.exitCode = 1
} finally {
  if (server) {
    try {
      process.kill(-server.pid, 'SIGTERM')
    } catch {
      server.kill('SIGTERM')
    }
  }
}

const failed = results.filter((r) => !r.ok)
console.log(`\n===== E2E 结果：${results.length - failed.length}/${results.length} 项通过 =====`)
if (failed.length) {
  console.log('失败项：')
  for (const f of failed) console.log(`  - ${f.name}${f.detail ? `：${f.detail}` : ''}`)
  process.exit(1)
}
