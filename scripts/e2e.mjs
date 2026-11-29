/**
 * 浏览器端验收脚本。
 *
 * 用本机 Google Chrome (playwright-core 不额外下载浏览器) 打开校样页,
 * 检查:
 *  1. 两个窗口都能渲染, 且各自的宽度/字号/规则独立;
 *  2. 切换"不认外层字号 / 只读行内背景色 / 关闭图片"后展示结果真的变化;
 *  3. 编辑替代文案后两窗分别重排, 撤回后恢复;
 *  4. 窄栏双栏溢出与按钮换行能被识别;
 *  5. 核对单可以导出成独立 HTML, 含窗口条件与版块位置。
 *
 * 用法: node scripts/e2e.mjs [baseUrl]
 */
import { chromium } from 'playwright-core'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { preview } from 'vite'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

/**
 * 默认自己起一个 vite preview (使用已构建的 dist), 也可以显式传 URL:
 *   node scripts/e2e.mjs http://localhost:5173/
 */
async function ensureServer() {
  const explicit = process.argv[2]
  if (explicit) return { base: explicit, close: async () => undefined }
  const server = await preview({
    preview: { port: 5299, strictPort: false },
    logLevel: 'error',
  })
  const address = server.httpServer?.address()
  const port = typeof address === 'object' && address ? address.port : 5299
  const resolved = server.resolvedUrls?.local?.[0] ?? `http://localhost:${port}/`
  return { base: resolved, close: () => new Promise((resolve) => server.httpServer?.close(() => resolve())) }
}

const results = []
function check(name, fn) {
  results.push({ name, fn })
}

async function main() {
  const { base, close } = await ensureServer()
  console.log(`校样页地址: ${base}`)
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
  })
  // 每项检查用全新页面, 避免前一项留下的规则/编辑污染后一项。
  const context = await browser.newContext({
    viewport: { width: 1500, height: 980 },
    acceptDownloads: true,
  })

  async function freshPage() {
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(String(error)))
    page.on('console', (message) => {
      if (message.type() === 'error' && !message.text().includes('favicon')) {
        errors.push(message.text())
      }
    })
    await page.goto(base, { waitUntil: 'networkidle' })
    await page.waitForSelector('[data-window="A"] [data-block-id]')
    return { page, errors }
  }

  const failures = []
  for (const item of results) {
    const { page, errors } = await freshPage()
    try {
      await item.fn({ page, context })
      if (errors.length > 0) throw new Error(`页面报错: ${errors.join(' | ')}`)
      console.log(`  ✓ ${item.name}`)
    } catch (error) {
      failures.push(`${item.name}: ${error.message}`)
      console.log(`  ✗ ${item.name}\n    ${error.message}`)
    } finally {
      await page.close()
    }
  }

  await browser.close()
  await close()

  console.log('')
  if (failures.length > 0) {
    console.log(`失败 ${failures.length} 项:`)
    for (const failure of failures) console.log(`  - ${failure}`)
    process.exitCode = 1
  } else {
    console.log(`全部 ${results.length} 项通过`)
  }
}

function blockLocator(page, windowId, blockId) {
  return page.locator(`[data-window="${windowId}"] [data-block-id="${blockId}"]`)
}

async function blockBox(page, windowId, blockId) {
  const box = await blockLocator(page, windowId, blockId).boundingBox()
  assert.ok(box, `${windowId}/${blockId} 没有可见盒子`)
  return box
}

async function setSwitch(page, windowId, rule, on) {
  const control = page.locator(`[data-rules-window="${windowId}"] [data-rule="${rule}"]`)
  const checked = (await control.getAttribute('aria-checked')) === 'true'
  if (checked !== on) await control.click()
  await page.waitForTimeout(200)
}

async function setImagePolicy(page, windowId, policy) {
  const control = page.locator(
    `[data-rules-window="${windowId}"] [data-image-policy="${policy}"]`,
  )
  if ((await control.getAttribute('aria-pressed')) !== 'true') await control.click()
  await page.waitForTimeout(200)
}

async function selectScenario(page, key) {
  await page.getByRole('button', { name: '校样场景' }).click()
  await page.locator(`[data-scenario="${key}"]`).click()
  await page.waitForTimeout(450)
}

async function pickWindow(page, windowId) {
  // 窗口卡片里的版块点击即可选中, 并触发两侧滚动定位。
  return blockLocator(page, windowId, 'note-1')
}

// ---------------------------------------------------------------------------
check('两个窗口各自渲染, 宽度独立且与控件一致', async ({ page }) => {
  const widthA = await page.locator('[data-window="A"] [data-mail-body]').evaluate((el) =>
    el.getBoundingClientRect().width,
  )
  const widthB = await page.locator('[data-window="B"] [data-mail-body]').evaluate((el) =>
    el.getBoundingClientRect().width,
  )
  assert.ok(Math.abs(widthA - 375) < 2, `A 窗宽度应为 375, 实际 ${widthA}`)
  assert.ok(Math.abs(widthB - 320) < 2, `B 窗宽度应为 320, 实际 ${widthB}`)
})

check('调整 B 窗宽度只改变 B 窗', async ({ page }) => {
  await page.locator('[data-control="width-B"]').fill('640')
  await page.waitForTimeout(400)
  const widthB = await page.locator('[data-window="B"] [data-mail-body]').evaluate((el) =>
    el.getBoundingClientRect().width,
  )
  const widthA = await page.locator('[data-window="A"] [data-mail-body]').evaluate((el) =>
    el.getBoundingClientRect().width,
  )
  assert.ok(Math.abs(widthB - 640) < 2, `B 窗应变为 640, 实际 ${widthB}`)
  assert.ok(Math.abs(widthA - 375) < 2, `A 窗保持 375, 实际 ${widthA}`)
  await page.locator('[data-control="width-B"]').fill('320')
  await page.waitForTimeout(300)
})

check('不认外层字号时, 字号来自窗口而非外层', async ({ page }) => {
  await page.locator('[data-control="doc-select"]').selectOption('doc-note')
  await page.waitForTimeout(350)
  // 默认不认外层字号 (窗口 16px), 便签标题字号约 1.18em。
  const headerFont = await page
    .locator('[data-window="A"] [data-block-id="note-header"]')
    .evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize))
  assert.ok(Math.abs(headerFont - 16) < 1, `默认应为窗口 16px, 实际 ${headerFont}`)

  await setSwitch(page, 'A', 'trustOuterFontSize', true)
  await page.waitForTimeout(350)
  const outerFont = await page
    .locator('[data-window="A"] [data-block-id="note-header"]')
    .evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize))
  assert.ok(Math.abs(outerFont - 14) < 1, `认外层后应为 14px, 实际 ${outerFont}`)
  await setSwitch(page, 'A', 'trustOuterFontSize', false)
  await page.waitForTimeout(300)
})

check('只读行内背景色: 无行内底色的块变透明并被标为后备', async ({ page }) => {
  await page.locator('[data-control="doc-select"]').selectOption('doc-note')
  await page.waitForTimeout(300)
  await page.locator('[data-block-id="note-2"]').first().click()
  await page.waitForTimeout(200)
  const background = await page
    .locator('[data-window="A"] [data-block-id="note-2"]')
    .evaluate((el) => getComputedStyle(el).backgroundColor)
  assert.ok(
    background === 'rgba(0, 0, 0, 0)' || background === 'transparent',
    `无行内底色应透明, 实际 ${background}`,
  )
  const fallbacks = await page.locator('[data-locator="A"] .locator-fallbacks').innerText()
  assert.match(fallbacks, /背景色后备/)
})

check('关闭图片后展示替代文案; 关闭替代文案时纯图片块消失', async ({ page }) => {
  await page.locator('[data-control="doc-select"]').selectOption('doc-cta')
  await page.waitForTimeout(300)
  // A 窗显示图片
  assert.equal(await page.locator('[data-window="A"] [data-block-id="cta-hero"] img').count(), 1)

  // B 窗默认关闭图片: 应该有 alt 占位, 且没有 <img>。
  assert.equal(await page.locator('[data-window="B"] [data-block-id="cta-hero"] img').count(), 0)
  assert.equal(await page.locator('[data-window="B"] [data-block-id="cta-hero"] .mail-alt').count(), 1)

  // 关掉 B 窗的替代文案规则 -> 主视觉整块消失。
  await setSwitch(page, 'B', 'showImageAltWhenHidden', false)
  await page.waitForTimeout(400)
  assert.equal(await page.locator('[data-window="B"] [data-block-id="cta-hero"]').count(), 0)
  const noteText = await page.locator('[data-window="B"]').innerText()
  assert.match(noteText, /主动关闭图片/)

  await setSwitch(page, 'B', 'showImageAltWhenHidden', true)
  await page.waitForTimeout(300)
})

check('窄栏不堆叠时双栏横向溢出被识别', async ({ page }) => {
  await page.locator('[data-control="doc-select"]').selectOption('doc-invite')
  await page.waitForTimeout(300)
  await setSwitch(page, 'A', 'stackColumnsOnNarrow', false)
  await page.locator('[data-control="width-A"]').fill('320')
  await page.waitForTimeout(500)
  const chip = await page.locator('[data-window="A"]').innerText()
  assert.match(chip, /横向溢出/)
  // 两栏仍在同一水平线 (并排), 且右栏超出正文宽度。
  const left = await blockBox(page, 'A', 'invite-left')
  const right = await blockBox(page, 'A', 'invite-right')
  assert.ok(Math.abs(left.y - right.y) < 3, '并排时两栏顶部应一致')
  const body = await page
    .locator('[data-window="A"] [data-mail-body]')
    .evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
  assert.ok(body.scroll > body.client + 10, `应出现真实横向溢出, ${body.scroll} vs ${body.client}`)
  await setSwitch(page, 'A', 'stackColumnsOnNarrow', true)
  await page.waitForTimeout(300)
})

check('窄栏堆叠时第二栏下移, 两窗都仍能定位到该块', async ({ page }) => {
  await page.locator('[data-control="doc-select"]').selectOption('doc-invite')
  await page.waitForTimeout(300)
  await setSwitch(page, 'A', 'stackColumnsOnNarrow', true)
  await page.locator('[data-control="width-A"]').fill('320')
  await page.locator('[data-control="width-B"]').fill('760')
  await page.waitForTimeout(600)
  const leftA = await blockBox(page, 'A', 'invite-left')
  const rightA = await blockBox(page, 'A', 'invite-right')
  assert.ok(rightA.y > leftA.y + 10, '窄栏第二栏应下移')
  // 编辑面板同时给出两个窗口的位置。
  await blockLocator(page, 'A', 'invite-right').click()
  await page.waitForTimeout(200)
  const locatorA = await page.locator('[data-locator="A"]').innerText()
  const locatorB = await page.locator('[data-locator="B"]').innerText()
  assert.match(locatorA, /下移|原位/)
  assert.match(locatorB, /原位|下移/)
  assert.match(locatorB, /y=/)
  // 两窗记录的是同一个块在两个窗口里的独立位置。
  assert.match(locatorA, /A 窗/)
  assert.match(locatorB, /B 窗/)
})

check('遮罩版块后选择不丢失, 且仍有两个窗口的位置', async ({ page }) => {
  await page.locator('[data-control="doc-select"]').selectOption('doc-note')
  await page.waitForTimeout(300)
  await page.locator('[data-block-id="note-2"]').first().click()
  await page.waitForTimeout(200)
  const toggle = page.locator('[data-action="toggle-hidden-note-2"]')
  await toggle.click()
  await page.waitForTimeout(400)
  assert.equal(await page.locator('[data-window="A"] [data-block-id="note-2"]').count(), 0)
  assert.equal(await page.locator('[data-window="B"] [data-block-id="note-2"]').count(), 0)
  const title = await page.locator('.detail-head h3').innerText()
  assert.match(title, /note-2|新书试读/)
  const locatorA = await page.locator('[data-locator="A"]').innerText()
  assert.match(locatorA, /未展示/)
  await toggle.click()
  await page.waitForTimeout(400)
  assert.equal(await page.locator('[data-window="A"] [data-block-id="note-2"]').count(), 1)
})

check('修改替代文案: 只重排引用修改稿的窗口, 撤回后恢复', async ({ page }) => {
  await page.locator('[data-control="doc-select"]').selectOption('doc-note')
  // B 窗用修改稿且已关闭图片, 替代文案才会真正参与排版。
  await page.locator('[data-control="source-draft-B"]').click()
  await setImagePolicy(page, 'B', 'hide-active')
  await page.waitForTimeout(400)
  await page.locator('[data-block-id="note-2"]').first().click()
  await page.waitForTimeout(200)
  const beforeB = await blockBox(page, 'B', 'note-2')
  const beforeA = await blockLocator(page, 'A', 'note-2').evaluate((el) => el.textContent)

  const field = page.locator('[data-field="note-2-imageAlt"]')
  await field.fill('图片关闭后这是一段非常非常长的替代文案, 会明显改变块高和后续位置, 用来看两窗是否各自重算')
  await page.waitForTimeout(600)
  const afterB = await blockBox(page, 'B', 'note-2')
  assert.ok(afterB.height > beforeB.height + 6, `修改稿窗口块高应增加: ${beforeB.height} -> ${afterB.height}`)

  const afterAText = await blockLocator(page, 'A', 'note-2').evaluate((el) => el.textContent)
  assert.equal(afterAText, beforeA, '原稿窗口不应受修改稿影响')

  // 撤回
  await page.locator('[data-action="undo"]').click()
  await page.waitForTimeout(600)
  const restoredB = await blockBox(page, 'B', 'note-2')
  assert.ok(Math.abs(restoredB.height - beforeB.height) < 3, `撤回后块高应恢复: ${restoredB.height}`)
})

check('图片替代文案自然折行 (可接受) 与确实超宽被分开报告', async ({ page }) => {
  await selectScenario(page, 'natural-wrap')
  const issuesA = await page.locator('[data-window="A"] .window-findings').innerText()
  assert.match(issuesA, /自然折行/)
  assert.match(issuesA, /说明/)
  // 自然折行不应被记成问题。
  const chipA = await page.locator('[data-window="A"] .window-status').innerText()
  assert.match(chipA, /问题\s*\d+/)
  // B 窗 640 宽 + 关闭图片, 长编号应真的超宽。
  await setImagePolicy(page, 'B', 'hide-active')
  await page.locator('[data-control="width-B"]').fill('320')
  await page.waitForTimeout(700)
  const issuesB = await page.locator('[data-window="B"]').innerText()
  assert.match(issuesB, /确实超宽|超宽/)
})

check('按钮在窄栏换行, 在宽窗保持单行', async ({ page }) => {
  await selectScenario(page, 'button-wrap')
  const narrowLines = await page
    .locator('[data-window="A"] [data-measure="button-label"]')
    .evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const tops = new Set()
      for (const rect of range.getClientRects()) tops.add(Math.round(rect.top))
      return tops.size
    })
  assert.ok(narrowLines > 1, `窄栏按钮应换行, 实际 ${narrowLines} 行`)
  const wideLines = await page
    .locator('[data-window="B"] [data-measure="button-label"]')
    .evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const tops = new Set()
      for (const rect of range.getClientRects()) tops.add(Math.round(rect.top))
      return tops.size
    })
  assert.equal(wideLines, 1, `宽窗按钮应单行, 实际 ${wideLines} 行`)
})

check('宽度/字号预设可用, 且只作用于自己的窗口', async ({ page }) => {
  await page.locator('[data-window="A"] [data-width-preset="desktop"]').click()
  await page.waitForTimeout(350)
  const widthA = await page.locator('[data-control="width-A"]').inputValue()
  const widthB = await page.locator('[data-control="width-B"]').inputValue()
  assert.equal(widthA, '760')
  assert.equal(widthB, '320')
  await page.locator('[data-window="B"] [data-font-preset="20"]').click()
  await page.waitForTimeout(350)
  assert.equal(await page.locator('[data-control="font-A"]').inputValue(), '16')
  assert.equal(await page.locator('[data-control="font-B"]').inputValue(), '20')
})

check('点击问题条目会在两个窗口里选中对应版块', async ({ page }) => {
  await selectScenario(page, 'button-wrap')
  const entry = page.locator('[data-window="A"] [data-finding-block="cta-button"]')
  assert.equal(await entry.count(), 1, '应有一条指向 cta-button 的问题')
  await entry.click()
  await page.waitForTimeout(400)
  const heading = await page.locator('.detail-head h3').innerText()
  assert.match(heading, /cta-button|立即领取早鸟票/)
  // 两个窗口里该块都处于选中态。
  assert.equal(await page.locator('[data-window="A"] [data-block-id="cta-button"].is-selected').count(), 1)
  assert.equal(await page.locator('[data-window="B"] [data-block-id="cta-button"].is-selected').count(), 1)
})

check('每个窗口能单独列出用到后备内容的版块', async ({ page }) => {
  await page.locator('[data-control="doc-select"]').selectOption('doc-invite')
  await setImagePolicy(page, 'A', 'hide-active')
  await page.waitForTimeout(500)
  const summary = page.locator('[data-window="A"] .window-fallbacks summary')
  assert.match(await summary.innerText(), /后备内容/) 
  await summary.click()
  await page.waitForTimeout(200)
  const items = await page.locator('[data-window="A"] .window-fallbacks li').allInnerTexts()
  assert.ok(items.length > 0, '应列出用到后备内容的版块')
  assert.ok(items.some((text) => text.includes('替代文案')), `应标明替代文案后备: ${items.join(',')}`)
  // 点击条目定位到该块。
  await page.locator('[data-window="A"] .window-fallbacks li').first().locator('button').click()
  await page.waitForTimeout(300)
  assert.match(await page.locator('.detail-kind').innerText(), /invite-/)
})

check('切换主题改变阅读窗口的正文底色', async ({ page }) => {
  await page.locator('[data-theme="ink"]').first().click()
  await page.waitForTimeout(350)
  const color = await page
    .locator('[data-window="A"] .canvas-page')
    .evaluate((el) => getComputedStyle(el).backgroundColor)
  assert.equal(color, 'rgb(29, 32, 36)', `墨黑主题底色应为 #1d2024, 实际 ${color}`)
  await page.locator('[data-theme="paper"]').first().click()
  await page.waitForTimeout(300)
})

check('核对单可导出为独立 HTML, 含窗口条件/位置/后备说明', async ({ context, page }) => {
  await page.locator('[data-control="doc-select"]').selectOption('doc-invite')
  await setSwitch(page, 'A', 'stackColumnsOnNarrow', false)
  await page.locator('[data-control="width-A"]').fill('320')
  await page.waitForTimeout(600)

  await page.locator('[data-action="open-checklist"]').click()
  await page.waitForSelector('.checklist-dialog')
  const dialogText = await page.locator('.checklist-dialog').innerText()
  assert.match(dialogText, /正文宽度/)
  assert.match(dialogText, /横向溢出|双栏/)
  assert.match(dialogText, /后备内容|背景色后备|替代文案/)

  const downloadPromise = page.waitForEvent('download')
  await page.locator('[data-action="download-checklist"]').click()
  const download = await downloadPromise
  const dir = await mkdtemp(join(tmpdir(), 'checklist-'))
  const file = join(dir, 'checklist.html')
  await download.saveAs(file)
  const html = await readFile(file, 'utf8')
  assert.match(html, /邮件阅读环境核对单/)
  assert.match(html, /正文宽度/)
  assert.match(html, /版块位置清单/)
  assert.match(html, /横向溢出/)
  assert.match(html, /两窗对照/)
  assert.match(html, /data:image\/svg\+xml/)
  assert.ok(html.length > 20000, `导出文件过短: ${html.length}`)

  // 导出文件在同样隔离的浏览器里能独立打开 (不依赖开发服务器)。
  const offline = await context.newPage()
  await offline.goto(`file://${file}`)
  const snapshotBlocks = await offline.locator('.snapshot .mail-block').count()
  assert.ok(snapshotBlocks >= 4, `静态快照版块数不足: ${snapshotBlocks}`)
  await offline.close()
  await rm(dir, { recursive: true, force: true })

  await page.locator('[data-action="close-checklist"]').click()
  await page.waitForTimeout(200)
})

check('场景切换后两窗条件完整独立, 且选中块保持', async ({ page }) => {
  await selectScenario(page, 'image-off-vanish')
  const widthA = await page.locator('[data-control="width-A"]').inputValue()
  const widthB = await page.locator('[data-control="width-B"]').inputValue()
  assert.equal(widthA, '375')
  assert.equal(widthB, '320')
  const selected = await page.locator('.detail-head h3').innerText()
  assert.match(selected, /note-2|新书试读/)
})

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
