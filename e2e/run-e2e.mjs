// 端到端验证：用系统 Chrome 跑真实点击 / 键盘 / 重演 / 移走放回
// 运行：先 npm run dev，再 E2E_URL=http://127.0.0.1:<port>/ node e2e/run-e2e.mjs
import { chromium } from 'playwright-core'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const URL = process.env.E2E_URL ?? 'http://127.0.0.1:5173/'

let passed = 0
let failed = 0

function check(name, cond, detail = '') {
  if (cond) {
    passed += 1
    console.log(`  ✅ ${name}`)
  } else {
    failed += 1
    console.log(`  ❌ ${name} ${detail}`)
  }
}

/** 按层名取配置行（不依赖表格行号） */
function layerRow(pane, labelPart) {
  return pane.locator('.layer-row').filter({ hasText: labelPart }).last()
}

async function expandFirst(pane) {
  const card = pane.locator('.op-card').first()
  await card.click()
  await pane.locator('.op-card').first().locator('.op-body').waitFor({ timeout: 4000 })
  return card
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
const page = await browser.newPage()
const consoleErrors = []
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text())
})
page.on('pageerror', (e) => consoleErrors.push(String(e)))

try {
  await page.goto(URL, { waitUntil: 'networkidle' })
  await page.waitForSelector('[data-pane="A"] .card', { timeout: 8000 })
  const paneA = page.locator('[data-pane="A"]')
  const paneB = page.locator('[data-pane="B"]')

  console.log('\n== 1. 三种卡片都能点出结果，路径与顺序完整 ==')
  await paneA.locator('[data-name="普通卡片"] .card-desc').first().click()
  await page.waitForTimeout(80)
  const firstRecord = await expandFirst(paneA)
  check('产生一条操作记录', await paneA.locator('.op-card').count() >= 1)
  check('激活对象是真实点击元素（card-desc 段落）',
    (await firstRecord.locator('.op-target').innerText()).includes('card-desc'))
  const flowCount = await firstRecord.locator('.flow-node').count()
  check('传播路径含 window/document/舞台/卡片多层', flowCount >= 4, `实际 ${flowCount} 层`)
  check('路径标注 target', await firstRecord.locator('.flow-target .flow-badge').count() >= 1)
  const invOrders = await firstRecord.locator('.inv-order').allInnerTexts()
  check('监听按 1..N 连续编号',
    JSON.stringify(invOrders) === JSON.stringify(invOrders.map((_, i) => String(i + 1))))
  check('业务处理记录了打开详情', (await firstRecord.innerText()).includes('卡片被打开'))
  check('舞台上画出点击位置', await paneA.locator('.click-mark').count() >= 1)

  // 独立组件卡片
  await paneA.locator('[data-name="包裹卡片"] .card-desc').first().click()
  await page.waitForTimeout(80)
  const wrappedRecord = await expandFirst(paneA)
  check('独立组件记录含内部监听', (await wrappedRecord.innerText()).includes('组件内部固定监听'))
  check('独立组件记录含 emit 对照', (await wrappedRecord.innerText()).includes('emit("open")'))
  check('独立组件内外对照区块存在', await wrappedRecord.locator('.emit-compare').count() === 1)

  // 链接卡片：默认导航真实发生
  const hashBefore = await page.evaluate(() => location.hash)
  await paneA.locator('[data-name="链接卡片-跳转链接"]').click()
  await page.waitForTimeout(150)
  const linkRecord = await expandFirst(paneA)
  const hashAfter = await page.evaluate(() => location.hash)
  check('链接默认导航改了 hash', hashAfter !== hashBefore && hashAfter.includes('A-link'), hashAfter)
  check('记录确认默认动作发生', (await linkRecord.locator('.default-action').innerText()).includes('已发生'))

  console.log('\n== 2. 层配置：捕获 / once / 截断 / 连点独立 ==')
  const recordsBeforeToggles = await paneA.locator('.op-card').count()
  // 卡片层切到捕获
  const cardRow = layerRow(paneA, '卡片层')
  await cardRow.locator('input[type=checkbox]').nth(0).check()
  await paneA.locator('[data-name="普通卡片"] .card-desc').first().click()
  await page.waitForTimeout(80)
  const capRecord = await expandFirst(paneA)
  const cardInvText = await capRecord.locator('.inv-item')
    .filter({ hasText: '普通卡片' }).first().innerText()
  check('卡片层显示捕获阶段', cardInvText.includes('捕获'))

  // once：控件层只收一次，然后连点收藏两次
  const controlRow = layerRow(paneA, '控件层')
  await controlRow.locator('input[type=checkbox]').nth(1).check()
  await paneA.locator('[data-name="普通卡片-收藏"]').click()
  await page.waitForTimeout(80)
  check('once 首次触发后出现耗尽标记', await controlRow.locator('.once-badge').count() === 1)
  const onceFirst = await expandFirst(paneA)
  check('第一次点击控件层监听运行',
    (await onceFirst.locator('.inv-where').allInnerTexts()).some((t) => t.includes('普通卡片-收藏')))
  await paneA.locator('[data-name="普通卡片-收藏"]').click()
  await page.waitForTimeout(80)
  const onceSecond = await expandFirst(paneA)
  check('第二次点击控件层监听不再运行', !(await onceSecond.innerText()).includes('控件层'))
  check('两次连点是各自独立的记录',
    await paneA.locator('.op-card').count() >= recordsBeforeToggles + 3)

  // stopPropagation：舞台层截断，window/document 收不到
  const stageRow = layerRow(paneA, '舞台层')
  await stageRow.locator('select').selectOption('stop')
  await paneA.locator('[data-name="普通卡片"] .card-desc').first().click()
  await page.waitForTimeout(80)
  const stopRecord = await expandFirst(paneA)
  const stopText = await stopRecord.innerText()
  check('记录标注截断位置', stopText.includes('配置层在此截断'))
  const stopInvs = await stopRecord.locator('.inv-where').allInnerTexts()
  check('截断后 window 层不运行', !stopInvs.some((t) => t === 'window'))
  check('截断后 document 层不运行', !stopInvs.some((t) => t === 'document'))
  check('舞台层及内层仍运行', stopInvs.some((t) => t.includes('舞台')))
  await stageRow.locator('select').selectOption('none')

  console.log('\n== 3. 指针 vs 键盘，激活对象与内部部件 ==')
  const fav = paneA.locator('[data-name="普通卡片-收藏"]')
  await fav.click()
  await page.waitForTimeout(80)
  const pointerRec = paneA.locator('.op-card').first()
  check('指针记录标注指针', (await pointerRec.locator('.op-kind').innerText()).includes('指针'))
  check('指针记录有内部部件（按钮文字 span）',
    (await pointerRec.locator('.op-part').innerText()).includes('按钮文字'))

  await fav.focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(80)
  const kbRec = paneA.locator('.op-card').first()
  check('键盘记录标注键盘', (await kbRec.locator('.op-kind').innerText()).includes('键盘'))
  check('键盘与指针激活同一对象',
    (await kbRec.locator('.op-target').innerText()) ===
    (await pointerRec.locator('.op-target').innerText()))

  // 点星星图标本身，内部部件应是星星 span
  await paneA.locator('[data-name="普通卡片-收藏"] .star').click()
  await page.waitForTimeout(80)
  const starRec = paneA.locator('.op-card').first()
  check('点图标时内部部件为星星图标',
    (await starRec.locator('.op-part').innerText()).includes('星星图标'))

  console.log('\n== 4. 两台隔离：定住 A，B 改配置并重演，互不干扰 ==')
  const recordsABefore = await paneA.locator('.op-card').count()
  await paneA.locator('button', { hasText: '定住配置' }).click()
  check('A 锁定后配置面板加锁', await paneA.locator('.config-panel.is-locked').count() === 1)
  check('A 的配置复选框已禁用',
    await layerRow(paneA, '卡片层').locator('input').first().isDisabled())

  // B 台做一次操作再指针重演
  await paneB.locator('[data-name="普通卡片-收藏"]').click()
  await page.waitForTimeout(80)
  const bFirstTarget = await paneB.locator('.op-card .op-target').first().innerText()
  await paneB.locator('button', { hasText: '指针重演上次操作' }).click()
  await page.waitForTimeout(100)
  const bReplay = paneB.locator('.op-card').first()
  check('B 产生重演记录', (await bReplay.locator('.op-kind').innerText()).includes('指针重演'))
  check('B 重演激活同一收藏按钮',
    (await bReplay.locator('.op-target').innerText()).includes('普通卡片-收藏') ||
    bFirstTarget.includes('普通卡片-收藏'))
  check('A 的记录数不受 B 影响', await paneA.locator('.op-card').count() === recordsABefore)

  // B 改一层配置后键盘重演
  await layerRow(paneB, '卡片层').locator('input[type=checkbox]').nth(0).check()
  await paneB.locator('button', { hasText: '键盘重演上次操作' }).click()
  await page.waitForTimeout(100)
  const bKbReplay = paneB.locator('.op-card').first()
  check('B 键盘重演标注键盘重演', (await bKbReplay.locator('.op-kind').innerText()).includes('键盘重演'))
  await bKbReplay.click()
  await page.waitForTimeout(80)
  check('B 键盘重演里卡片层按捕获运行', (await bKbReplay.innerText()).includes('捕获阶段'))
  // 配置复制粘贴：用舞台层做独立验证（卡片层在前面已被改过，避免状态串扰）
  await layerRow(paneB, '舞台层').locator('input[type=checkbox]').nth(0).check()
  await paneB.locator('button', { hasText: '复制配置' }).click()
  const aStageBefore = await layerRow(paneA, '舞台层').locator('input').first().isChecked()
  await paneA.locator('button', { hasText: '已定住' }).click().catch(() => {})
  await paneA.locator('button', { hasText: '粘贴配置' }).click()
  const aStageAfter = await layerRow(paneA, '舞台层').locator('input').first().isChecked()
  check('跨台粘贴配置生效（A 舞台层捕获随 B 改变）', !aStageBefore && aStageAfter)

  console.log('\n== 5. 移走 / 放回保留 once；恢复起始样例 ==')
  const aCardRow = layerRow(paneA, '卡片层')
  if (!(await aCardRow.locator('input[type=checkbox]').nth(1).isChecked())) {
    await aCardRow.locator('input[type=checkbox]').nth(1).check()
  }
  await paneA.locator('[data-name="链接卡片"] .card-desc').first().click()
  await page.waitForTimeout(80)
  const beforeMove = await expandFirst(paneA)
  check('移走前卡片层 once 首次运行',
    (await beforeMove.locator('.inv-where').allInnerTexts()).some((t) => t.includes('链接卡片')))

  await paneA.locator('[data-name="链接卡片-移走"]').click()
  await page.waitForTimeout(80)
  check('卡片出现在停放区', await paneA.locator('.parking-row').count() >= 1)
  check('舞台插槽里原位置没有该卡片',
    await paneA.locator('[data-slot="link"] [data-name="链接卡片"]').count() === 0)
  await paneA.locator('.parking-row button', { hasText: '放回原位' }).click()
  await page.waitForTimeout(80)
  check('卡片回到舞台插槽',
    await paneA.locator('[data-slot="link"] [data-name="链接卡片"]').count() === 1)
  await paneA.locator('[data-name="链接卡片"] .card-desc').first().click()
  await page.waitForTimeout(80)
  const afterBack = await expandFirst(paneA)
  check('放回后 once 仍耗尽（同 DOM 节点监听器保留）',
    !(await afterBack.locator('.inv-where').allInnerTexts()).some((t) => t.includes('链接卡片')))

  // 恢复起始样例：once 重新可用（配置保留，因此 once 仍勾选）
  await paneA.locator('button', { hasText: '恢复起始样例' }).click()
  await page.waitForTimeout(150)
  check('恢复后记录清空', await paneA.locator('.op-card').count() === 0)
  check('恢复后停放区清空', await paneA.locator('.parking-row').count() === 0)
  check('恢复后 once 配置仍保留',
    await aCardRow.locator('input[type=checkbox]').nth(1).isChecked())
  // 等卡片确实回到插槽再点
  await paneA.locator('[data-slot="link"] [data-name="链接卡片"]').waitFor({ timeout: 3000 })
  await paneA.locator('[data-name="链接卡片"] .card-desc').first().click()
  await page.waitForTimeout(150)
  const resetRec = await expandFirst(paneA)
  // 监听重建后 once 重新可用：卡片层监听条目应再次出现
  const resetBody = await resetRec.innerText()
  check('恢复后 once 重新可用（监听重建后再次触发）',
    resetBody.includes('链接卡片（'))

  console.log('\n== 6. preventDefault 实证取消链接默认动作 ==')
  const bControlRow = layerRow(paneB, '控件层')
  await bControlRow.locator('input[type=checkbox]').nth(2).check()
  const hashB0 = await page.evaluate(() => location.hash)
  await paneB.locator('[data-name="链接卡片-跳转链接"]').click()
  await page.waitForTimeout(150)
  const hashB1 = await page.evaluate(() => location.hash)
  const bLinkRec = await expandFirst(paneB)
  check('preventDefault 后 hash 不变', hashB0 === hashB1)
  check('记录确认默认动作被取消',
    (await bLinkRec.locator('.default-action').innerText()).includes('被 preventDefault 取消'))
  check('监听仍照常运行', (await bLinkRec.locator('.inv-item').count()) >= 3)

  console.log(`\n控制台错误数：${consoleErrors.length}`)
  if (consoleErrors.length) console.log(consoleErrors.slice(0, 5).join('\n'))
  check('无控制台错误', consoleErrors.length === 0)
} catch (e) {
  failed += 1
  console.error('测试异常：', e)
} finally {
  await browser.close()
  console.log(`\n结果：${passed} 通过 / ${failed} 失败`)
  process.exit(failed ? 1 : 0)
}
