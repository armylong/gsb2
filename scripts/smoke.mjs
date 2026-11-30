/**
 * Browser smoke test for the prompter. Requires `npm run dev` on :5173.
 * Run with: npm run test:e2e
 */
import { chromium } from 'playwright'

const BASE = process.env.BASE_URL ?? 'http://localhost:5173/'
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text())
})

let failures = 0
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures++
}

await page.goto(BASE)
await page.evaluate(() => localStorage.clear())
await page.reload()
await page.waitForSelector('.rehearse')

// 1. Start, pause freezes the clock, resume continues.
await page.getByRole('button', { name: /开始排练/ }).click()
await page.waitForTimeout(1200)
await page.keyboard.press('Space')
const pausedA = await page.locator('.stage-head .clock .value').nth(1).innerText()
await page.waitForTimeout(1200)
const pausedB = await page.locator('.stage-head .clock .value').nth(1).innerText()
check('pause freezes accumulated time', pausedA === pausedB, `${pausedA} → ${pausedB}`)
await page.keyboard.press('Space')

// 2. Keyboard navigation.
await page.keyboard.press('ArrowRight')
await page.waitForTimeout(200)
const afterNext = await page.locator('.prompt-title').innerText()
await page.keyboard.press('ArrowLeft')
await page.waitForTimeout(200)
const afterRewind = await page.locator('.prompt-title').innerText()
check('arrow → advances, arrow ← rewinds', afterNext !== afterRewind, `${afterNext} ↔ ${afterRewind}`)
await page.keyboard.press('s')
await page.waitForTimeout(200)
check('S skips', (await page.locator('.prompt-title').innerText()) === afterNext)

// 3. Jump to the next speaker.
await page.keyboard.press('n')
await page.waitForTimeout(300)
const speakerTitle = await page.locator('.prompt-title').innerText()
check('N jumps to next speaker', speakerTitle.includes('对谈'), speakerTitle)

// 4. Edit while rehearsing: revision stays pending and the clock is paused in the editor.
const totalBeforeEdit = await page.locator('.stage-head .clock .value').nth(1).innerText()
await page.getByRole('button', { name: '改稿' }).click()
await page.waitForTimeout(1000)
await page.getByRole('button', { name: /载入临时换稿样例/ }).click()
await page.waitForTimeout(300)
check('pending revision is offered', (await page.getByRole('button', { name: /接收改稿/ }).count()) === 1)
await page.getByRole('button', { name: /接收改稿/ }).click()
await page.waitForSelector('.dialog')
const verdict = await page.locator('.dialog .verdict').first().innerText()
check('dialog reports the changed current paragraph', /不能|重新/.test(verdict), verdict.split('\n')[1])
await page.waitForTimeout(1200)
await page.getByRole('button', { name: /接收并/ }).click()
await page.waitForTimeout(300)
await page.getByRole('button', { name: '继续排练' }).click()
await page.waitForTimeout(300)
const totalAfterEdit = await page.locator('.stage-head .clock .value').nth(1).innerText()
check('editor/dialog time is not charged', totalBeforeEdit === totalAfterEdit, `${totalBeforeEdit} → ${totalAfterEdit}`)
check('revision applied to the outline', (await page.locator('.outline').innerText()).includes('过渡'))

// 5. Refresh restores position and accumulated time.
const totalBeforeRefresh = await page.locator('.stage-head .clock .value').nth(1).innerText()
const titleBeforeRefresh = await page.locator('.prompt-title').innerText()
await page.reload()
await page.waitForSelector('.rehearse')
await page.waitForTimeout(300)
check(
  'refresh restores position and time',
  (await page.locator('.stage-head .clock .value').nth(1).innerText()) === totalBeforeRefresh &&
    (await page.locator('.prompt-title').innerText()) === titleBeforeRefresh,
)

// 6. End and reconcile the report.
await page.getByRole('button', { name: /^结束$/ }).click()
await page.waitForTimeout(400)
const report = await page.locator('.report').innerText()
check('report lists skips and rewinds', report.includes('跳过 / 换讲者记录') && report.includes('回退记录'))

check('no runtime errors', errors.length === 0, errors.join(' | '))
await browser.close()
process.exit(failures === 0 ? 0 : 1)
