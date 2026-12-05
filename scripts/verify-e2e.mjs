/**
 * 本地浏览器交互验证脚本（不进构建、不参与 tsconfig）：
 * 用 playwright-core 驱动系统 Chrome，验证键盘移动/焦点、拖拽落点、
 * 固定规则拦截、两个练习流程、手册切换与保存刷新。
 * 运行：node scripts/verify-e2e.mjs
 */
import { chromium } from 'playwright-core'
import { mkdirSync } from 'node:fs'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173'
const CHROME_PATH = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const SHOT = '/tmp/toc-e2e'
mkdirSync(SHOT, { recursive: true })

const results = []
function check(name, cond, extra = '') {
  results.push({ name, ok: Boolean(cond) })
  console.log(`${cond ? 'PASS' : 'FAIL'} - ${name}${extra ? ` :: ${extra}` : ''}`)
}

/** 在页面内派发完整的 HTML5 拖拽事件序列（确定性地走我们的事件处理链） */
async function syntheticDrag(page, sourceId, targetId, yRatio = 0.5) {
  await page.evaluate(
    ({ sourceId, targetId, yRatio }) => {
      const src = document.getElementById(`toc-row-${sourceId}`)
      const tgt = document.getElementById(`toc-row-${targetId}`)
      if (!src || !tgt) throw new Error(`missing rows ${sourceId}/${targetId}`)
      const dt = new DataTransfer()
      const fire = (el, type, x, y) => {
        el.dispatchEvent(
          new DragEvent(type, {
            bubbles: true,
            cancelable: true,
            composed: true,
            dataTransfer: dt,
            clientX: x,
            clientY: y,
          }),
        )
      }
      const sr = src.getBoundingClientRect()
      fire(src, 'dragstart', sr.x + sr.width / 2, sr.y + sr.height / 2)
      const tr = tgt.getBoundingClientRect()
      const x = tr.x + tr.width / 2
      const y = tr.y + tr.height * yRatio
      fire(tgt, 'dragover', x, y)
      fire(tgt, 'drop', x, y)
      fire(src, 'dragend', x, y)
    },
    { sourceId, targetId, yRatio },
  )
}

async function flatRows(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('#toc-tree [data-row-id]')).map((e) => ({
      id: e.dataset.rowId,
      depth: Number(e.dataset.depth),
      kind: e.dataset.kind,
    })),
  )
}

/** 某章在扁平行序列里的直接子节点（depth 恰为章深度 +1，遇到更浅行结束） */
function directKids(rows, chapterId) {
  const idx = rows.findIndex((r) => r.id === chapterId)
  if (idx < 0) return []
  const depth = rows[idx].depth
  const out = []
  for (let i = idx + 1; i < rows.length; i += 1) {
    if (rows[i].depth <= depth) break
    if (rows[i].depth === depth + 1) out.push(rows[i].id)
  }
  return out
}

const browser = await chromium.launch({
  executablePath: CHROME_PATH,
  headless: true,
  args: ['--no-first-run', '--no-default-browser-check'],
})
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const consoleErrors = []
const httpErrors = []
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text())
})
page.on('pageerror', (e) => consoleErrors.push(`PAGEERROR: ${e.message}`))
page.on('response', (r) => {
  if (r.status() >= 400) httpErrors.push(`${r.status()} ${r.url()}`)
})

try {
  await page.goto(BASE, { waitUntil: 'networkidle', timeout: 30000 })
  await page.waitForSelector('#toc-tree [data-row-id]', { timeout: 10000 })
  await page.waitForTimeout(600)
  await page.screenshot({ path: `${SHOT}/01-initial.png` })

  // ---- 1. 两套手册 ----
  check('内置两套手册切换页签', (await page.locator('.manual-tab').count()) === 2)
  check('默认打开手册一（基础版）', (await page.locator('.manual-tab.active').innerText()).includes('基础版'))

  await page.locator('.manual-tab').nth(1).click()
  await page.waitForSelector('#toc-row-m2-opening', { timeout: 5000 })
  check('切到手册二后渲染 m2 开篇固定页', (await page.locator('#toc-row-m2-opening').count()) === 1)
  await page.screenshot({ path: `${SHOT}/02-manual2.png` })
  await page.locator('.manual-tab').nth(0).click()
  await page.waitForSelector('#toc-row-m1-opening')

  // ---- 2. 键盘移动：先撞分隔页被拦，再合法上移，焦点保留，撤销恢复 ----
  await page.locator('#toc-row-m1-p2').click()
  await page.waitForTimeout(150)
  await page.keyboard.press('Alt+ArrowDown')
  await page.waitForTimeout(450)
  check('键盘下移越过分隔页 → 红色规则条出现', await page.locator('.blocked-bar').isVisible())
  const blockedText = await page.locator('.blocked-bar').innerText().catch(() => '')
  check(
    '拦截文案点明「固定分隔页规则」与《安全红线十条》',
    blockedText.includes('固定分隔页规则') && blockedText.includes('安全红线十条'),
    blockedText.replace(/\s+/g, ' ').slice(0, 160),
  )
  check(
    '被拦后选区保留（p2 复选框仍勾选）',
    await page.locator('#toc-row-m1-p2 .row-check').evaluate((el) => el.classList.contains('row-check--on')),
  )
  check(
    '被拦后焦点仍留在 p2 行',
    await page.evaluate(() => document.activeElement?.id === 'toc-row-m1-p2'),
  )
  check(
    '被越过的分隔页行出现红色脉冲样式',
    await page.locator('#toc-row-m1-fd1').evaluate((el) => el.classList.contains('barrier-flash')),
  )
  await page.screenshot({ path: `${SHOT}/03-keyboard-blocked.png` })

  await page.keyboard.press('Alt+ArrowUp')
  await page.waitForTimeout(550)
  const kidsAfterUp = directKids(await flatRows(page), 'm1-c1')
  check(
    'Alt+↑ 合法移动后 p2 排到第一章最前',
    kidsAfterUp[0] === 'm1-p2' && kidsAfterUp[1] === 'm1-p1',
    kidsAfterUp.join(','),
  )
  check(
    '移动完成后焦点留在刚移动的 p2',
    await page.evaluate(() => document.activeElement?.id === 'toc-row-m1-p2'),
  )
  const moveChip = await page.locator('.order-row--moved .chip-move').innerText().catch(() => '')
  check('右侧预览出现「移动 3 → 2」标记', moveChip.includes('移动') && moveChip.includes('3 → 2'), moveChip)
  await page.screenshot({ path: `${SHOT}/04-keyboard-moved.png` })

  await page.keyboard.press('Control+z')
  await page.waitForTimeout(500)
  const kidsAfterUndo = directKids(await flatRows(page), 'm1-c1')
  check('Ctrl/Cmd+Z 撤销后顺序恢复（p1 回到最前）', kidsAfterUndo[0] === 'm1-p1', kidsAfterUndo.join(','))

  // ---- 3. 练习一：多选相邻页放入折叠章（先试真实鼠标拖拽） ----
  await page.locator('.tool-btn--practice').click()
  await page.waitForSelector('.center-modal', { timeout: 5000 })
  await page.locator('.drill-card').nth(0).locator('.start-btn').click()
  await page.waitForSelector('.practice-bar', { timeout: 5000 })
  await page.waitForTimeout(400)
  check('练习一预设多选 p4/p5', await page.locator('#toc-row-m1-p4 .row-check').evaluate((el) => el.classList.contains('row-check--on')))
  check(
    '练习一目标章 m1-c2 处于折叠',
    await page.locator('#toc-row-m1-c2 .chevron-btn').evaluate((el) => !el.classList.contains('chevron-open')),
  )

  // 真实鼠标拖拽（CDP 可信事件）：先把折叠章滚动到视口内，取章行下部「放入章尾」区
  await page.locator('#toc-row-m1-c2').scrollIntoViewIfNeeded()
  await page.waitForTimeout(200)
  const srcBox = await page.locator('#toc-row-m1-p4').boundingBox()
  const tgtBox = await page.locator('#toc-row-m1-c2').boundingBox()
  const sx = srcBox.x + srcBox.width / 2
  const sy = srcBox.y + srcBox.height / 2
  const tx = tgtBox.x + tgtBox.width / 2
  const ty = tgtBox.y + tgtBox.height * 0.62 // 中部偏下 = 放入本章 · 章尾
  await page.mouse.move(sx, sy)
  await page.mouse.down()
  for (let i = 1; i <= 10; i += 1) {
    await page.mouse.move(sx + (tx - sx) * (i / 10), sy + (ty - sy) * (i / 10))
    await page.waitForTimeout(55)
  }
  await page.waitForTimeout(900) // 超过折叠章悬停自动展开阈值
  await page.screenshot({ path: `${SHOT}/05-drag-d1-hover.png` })
  const nativeDragIndicator = await page.locator('.drag-status').isVisible().catch(() => false)
  const intoChipVisible = await page.locator('#toc-row-m1-c2 .into-chip').isVisible().catch(() => false)
  console.log(`  info: 原生鼠标拖拽落点状态条=${nativeDragIndicator}, 放入高亮=${intoChipVisible}`)
  await page.mouse.up()
  await page.waitForTimeout(700)

  let d1Success = await page.locator('.practice-bar--success').isVisible().catch(() => false)
  if (!d1Success) {
    // 无头环境原生 DnD 不稳定时：重置练习场景，用合成 DragEvent 走同一套处理链（明确章尾取点）
    console.log('  info: 原生拖拽未完成练习一，重置后改用合成 DragEvent')
    await page.locator('.practice-bar').getByRole('button', { name: '再练一次' }).click()
    await page.waitForTimeout(500)
    await syntheticDrag(page, 'm1-p4', 'm1-c2', 0.66)
    await page.waitForTimeout(700)
    d1Success = await page.locator('.practice-bar--success').isVisible().catch(() => false)
  }
  const c2Kids = directKids(await flatRows(page), 'm1-c2')
  check('练习一完成（成功条）', d1Success)
  check('p4/p5 落入第二章且位于章尾', c2Kids.slice(-2).join(',') === 'm1-p4,m1-p5', c2Kids.join(','))
  await page.screenshot({ path: `${SHOT}/06-d1-success.png` })

  // ---- 4. 练习二：误越固定分隔页 ----
  await page.locator('.tool-btn--practice').click()
  await page.waitForSelector('.center-modal', { timeout: 5000 })
  await page.locator('.drill-card').nth(1).locator('.start-btn').click()
  await page.waitForSelector('.practice-bar', { timeout: 5000 })
  await page.waitForTimeout(400)

  // 合成拖拽 p2 到 p3 行顶部（p3 在分隔页另一侧，落点=插到 p3 之前 → 跨越）
  await syntheticDrag(page, 'm1-p2', 'm1-p3', 0.18)
  await page.waitForTimeout(600)
  check('练习二：越界拖拽被拦截并显示规则条', await page.locator('.blocked-bar').isVisible())
  const d2Rule = await page.locator('.practice-bar .pb-rule').isVisible().catch(() => false)
  check('练习条内展示拦截规则说明', d2Rule)
  check(
    '练习二步骤推进到「合法位置」',
    (await page.locator('.pb-step--active .pb-step__title').innerText().catch(() => ''))
      .includes('同侧合法位置'),
  )
  await page.screenshot({ path: `${SHOT}/07-d2-blocked.png` })

  // 键盘走合法同侧移动完成练习二
  await page.locator('#toc-row-m1-p2').click()
  await page.waitForTimeout(120)
  await page.keyboard.press('Alt+ArrowUp')
  await page.waitForTimeout(700)
  check('练习二在合法移动后完成', await page.locator('.practice-bar--success').isVisible())
  await page.screenshot({ path: `${SHOT}/08-d2-success.png` })

  // ---- 5. 对比抽屉 ----
  await page.locator('.tool-btn:has-text("对比")').click()
  await page.waitForSelector('.compare-drawer', { timeout: 5000 })
  await page.waitForTimeout(300)
  const diffRows = await page.locator('.diff-row').count()
  check('对比抽屉列出前后对比行', diffRows > 5, `rows=${diffRows}`)
  check('对比中存在「真正移动」标记', (await page.locator('.diff-badge.badge--moved').count()) >= 1)
  check('对比中存在「仅改号」标记', (await page.locator('.diff-badge.badge--renumbered').count()) >= 1)
  await page.screenshot({ path: `${SHOT}/09-compare.png` })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)

  // ---- 6. 保存 + 刷新继续 ----
  await page.locator('.save-btn').click()
  await page.waitForTimeout(500)
  const storageOk = await page.evaluate(() => {
    const raw = localStorage.getItem('workshop-toc-reorder:v1')
    if (!raw) return false
    const shape = JSON.parse(raw)
    return shape.version === 1 && Array.isArray(shape.manuals['m1-safety'].tree)
  })
  check('保存后 localStorage 写入完整目录', storageOk)
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForSelector('#toc-tree [data-row-id]', { timeout: 10000 })
  await page.waitForTimeout(500)
  const reloadedRows = await flatRows(page)
  const reloadedKids = directKids(reloadedRows, 'm1-c1')
  check('刷新后应用正常渲染且数据来自本地保存', reloadedKids[0] === 'm1-p2', reloadedKids.join(','))
  check(
    '刷新后折叠章的子树不渲染（展开状态随保存恢复）',
    reloadedRows.some((r) => r.id === 'm1-c2') && !reloadedRows.some((r) => r.id === 'm1-p7'),
    `rows=${reloadedRows.length}`,
  )

  // 布局 sanity：页面没有横向溢出
  const noHOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
  check('主页面无横向溢出', noHOverflow)
  await page.screenshot({ path: `${SHOT}/10-after-reload.png` })

  // ---- 7. 控制台 / 网络错误 ----
  const realErrors = consoleErrors.filter((e) => !e.includes('favicon'))
  check('浏览器控制台无未捕获错误', realErrors.length === 0, realErrors.slice(0, 5).join(' | '))
  check('无 4xx/5xx 资源请求', httpErrors.length === 0, httpErrors.slice(0, 5).join(' | '))
} catch (e) {
  console.error('E2E 脚本异常:', e)
  results.push({ name: '脚本无异常', ok: false })
} finally {
  await browser.close()
}

const failed = results.filter((r) => !r.ok)
console.log(`\n==== E2E 结果：${results.length - failed.length}/${results.length} 通过；截图目录 ${SHOT} ====`)
process.exit(failed.length === 0 ? 0 : 1)
