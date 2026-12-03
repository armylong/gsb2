import puppeteer from 'puppeteer-core'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const URL = 'http://localhost:5173/'
const shot = (n: string) => `/tmp/relay-shots/${n}.png`

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--window-size=1440,1100'],
})
const page = await browser.newPage()
await page.setViewport({ width: 1440, height: 1100 })

const errors: string[] = []
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console: ${m.text()}`)
})

await page.goto(URL, { waitUntil: 'networkidle0' })
await sleep(400)

// 1. 初始 A1：判定徽标应为“压线存疑”
const initialBadge = await page.$eval('.lane-chip.active .badge', (el) => el.textContent)
console.log('1) 初始 A1 徽标:', initialBadge)
if (!initialBadge?.includes('压线存疑')) throw new Error('A1 初始判定应为压线存疑')

// 2. 切到第 8 帧（压线帧），检查关系条
await page.$$eval('.frame-btn', (btns) => (btns[7] as HTMLElement).click())
await sleep(200)
const banner8 = await page.$eval('.note-banner', (el) => el.textContent)
console.log('2) 第8帧关系条:', banner8?.replace(/\s+/g, ' ').trim())
if (!banner8?.includes('棒身跨出口线（压线）')) throw new Error('第8帧应显示压线')

// 3. 切外侧视角（第8帧外侧可见，正常画面）；再切内侧（第8帧内侧被挡）
await page.$$eval('.side-toggle button', (btns) => (btns[0] as HTMLElement).click()) // 内侧
await sleep(200)
await page.screenshot({ path: shot('02-inner-blocked-frame8') })
const blockedText = await page.$eval('.track-svg', (el) => el.textContent)
console.log('3) 内侧第8帧遮挡提示:', blockedText?.includes('视线被挡'))
if (!blockedText?.includes('视线被挡')) throw new Error('内侧第8帧应显示遮挡提示')

await page.$$eval('.side-toggle button', (btns) => (btns[2] as HTMLElement).click()) // 外侧
await sleep(200)
await page.screenshot({ path: shot('03-outer-frame8') })
const outerText = await page.$eval('.track-svg', (el) => el.textContent)
console.log('   外侧第8帧无遮挡:', !outerText?.includes('视线被挡'))

await page.$$eval('.side-toggle button', (btns) => (btns[1] as HTMLElement).click()) // 双侧

// 4. 冲突清单应含第 8 帧，点击跳帧
const conflictCount = await page.$$eval('.conflict-item', (els) => els.length)
console.log('4) A1 冲突条目数:', conflictCount)
if (conflictCount < 1) throw new Error('A1 应有冲突帧')
await page.$eval('.conflict-item', (el) => (el as HTMLElement).click())
await sleep(200)
const activeFrame = await page.$eval('.frame-btn.active', (el) => el.textContent?.replace(/\s+/g, ' '))
console.log('   点击冲突后激活帧:', activeFrame)

// 5. 补一条人工观察：钉定第 8 帧（index 7）完全松开 → 严格口径应变犯规
await page.$$eval('.frame-btn', (btns) => (btns[7] as HTMLElement).click())
await sleep(100)
await page.select('.inline-form select:nth-of-type(1)', 'inner') // 观察侧（第一个 select）
await page.evaluate(() => {
  const selects = document.querySelectorAll('.inline-form select')
  // 第二个 select = 约束事件
  const ev = selects[1] as HTMLSelectElement
  ev.value = 'fullRelease'
  ev.dispatchEvent(new Event('change', { bubbles: true }))
})
await sleep(100)
await page.type('.inline-form textarea', '补看确认：第8帧交棒人手指已张开，棒正压在出口线上')
const beforeBadge = await page.$eval('.lane-chip.active .badge', (el) => el.textContent)
const btns = await page.$$('.inline-form button')
await btns[0]!.click()
await sleep(300)
const afterBadge = await page.$eval('.lane-chip.active .badge', (el) => el.textContent)
console.log('5) 补观察前徽标:', beforeBadge, '→ 补观察后:', afterBadge)
if (!afterBadge?.includes('犯规')) throw new Error('钉定压线帧松开后严格口径应判犯规')
await page.screenshot({ path: shot('04-after-observation-foul') })

// 6. 切宽松压线口径 → 应回到有效
const checks = await page.$$('.rule-row input[type=checkbox]')
await checks[1]!.click() // strictLine 关闭
await sleep(200)
const looseBadge = await page.$eval('.lane-chip.active .badge', (el) => el.textContent)
console.log('6) 宽松口径徽标:', looseBadge)
if (!looseBadge?.includes('有效')) throw new Error('宽松口径下应判有效')
await checks[1]!.click() // 恢复严格
await sleep(100)

// 7. 相邻帧对比：双击帧 8、9
await page.$$eval('.frame-btn', (all) => {
  ;(all[7] as HTMLElement).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
})
await sleep(100)
await page.$$eval('.frame-btn', (all) => {
  ;(all[8] as HTMLElement).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
})
await sleep(200)
const diffRows = await page.$$eval('table.diff tbody tr', (els) =>
  els.map((tr) => tr.textContent?.replace(/\s+/g, ' ').trim()),
)
console.log('7) 相邻帧对比行数:', diffRows.length)
const changedCells = await page.$$eval('table.diff td.changed', (els) => els.length)
console.log('   变化单元格数:', changedCells)
if (changedCells < 3) throw new Error('帧8→9 至少应有棒位置/持棒等多个变化格')
await page.screenshot({ path: shot('05-diff-8-9') })

// 8. 改一个虚构事实：出口线外移到 27m，只影响本跑道
const zoneInputs = await page.$$('.fact-editor input[type=number]')
await zoneInputs[1]!.evaluate((el) => {
  const input = el as HTMLInputElement
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, '27')
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
await zoneInputs[1]!.evaluate((el) => (el as HTMLInputElement).blur())
await sleep(300)
const zoneVal = await zoneInputs[1]!.evaluate((el) => (el as HTMLInputElement).value)
console.log('   出口线输入值:', zoneVal)
if (zoneVal !== '27') throw new Error('出口线应被改为 27')
await sleep(300)
const editedBadge = await page.$eval('.lane-chip.active .badge', (el) => el.textContent)
console.log('8) 出口线改27m后徽标:', editedBadge)
await page.screenshot({ path: shot('06-zone-edited') })

// 9. 切到 A2 对照跑道，应不受影响仍为有效
const laneChips = await page.$$('.lane-chip')
await laneChips[1]!.click()
await sleep(300)
const a2Badge = await page.$eval('.lane-chip.active .badge', (el) => el.textContent)
console.log('9) A2 对照跑道徽标:', a2Badge)
if (!a2Badge?.includes('有效')) throw new Error('A2 不应受 A1 事实编辑影响')

// 10. 场景 B：B1 掉棒
const tabs = await page.$$('.tab')
await tabs[1]!.click()
await sleep(300)
const b1Badge = await page.$eval('.lane-chip.active .badge', (el) => el.textContent)
console.log('10) B1 掉棒徽标:', b1Badge)
if (!b1Badge?.includes('掉棒')) throw new Error('B1 应判掉棒中断')
// 跳到末帧看掉棒标记
const frameBtns = await page.$$('.frame-btn')
await frameBtns[frameBtns.length - 1]!.click()
await sleep(200)
await page.screenshot({ path: shot('07-b1-drop-frame') })
const dropText = await page.$eval('.track-svg', (el) => el.textContent)
console.log('    末帧有掉棒标记:', dropText?.includes('棒落地'))

// B2 重交跑道
const chipsB = await page.$$('.lane-chip')
await chipsB[1]!.click()
await sleep(300)
const b2Badge = await page.$eval('.lane-chip.active .badge', (el) => el.textContent)
console.log('11) B2 重交徽标:', b2Badge)
const b2Conflicts = await page.$$eval('.conflict-item', (els) => els.length)
console.log('    B2 冲突条目数:', b2Conflicts)

// 12. 深色模式
await page.evaluate(() => {
  const btns = Array.from(document.querySelectorAll('header button'))
  btns.find((b) => b.textContent?.includes('深色'))?.click()
})
await sleep(200)
const theme = await page.evaluate(() => document.documentElement.dataset.theme)
console.log('12) 主题切换:', theme)
await page.screenshot({ path: shot('08-dark-b2') })

console.log('\n浏览器错误:', errors.length ? errors : '无')
await browser.close()
console.log('\n✅ 交互验证全部通过')
