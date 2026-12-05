// 临时视觉检查：截取关键状态的画布 / 解释面板 / 移动端布局
import { chromium } from 'playwright-core'
import fs from 'node:fs'

const DIR = '/tmp/spacing-lab-shots'
fs.mkdirSync(DIR, { recursive: true })
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } })
await page.goto('http://127.0.0.1:5199/', { waitUntil: 'networkidle' })
await page.waitForSelector('[data-testid="stage-panel-live"]')
await new Promise((r) => setTimeout(r, 1500))

async function liveFrame() {
  const sid = await page.locator('[data-testid="stage-panel-live"]').getAttribute('data-stage-id')
  for (const f of page.frames().filter((f) => f.url().startsWith('about:srcdoc'))) {
    const el = await f.frameElement()
    if ((await el.getAttribute('data-stage-id')) === sid) return f
  }
  throw new Error('no live frame')
}
async function waitVal(pred) {
  const f = await liveFrame()
  for (let i = 0; i < 80; i++) {
    const m = await f.evaluate(() => {
      const c = getComputedStyle(document.querySelector('.inner'))
      return { pl: parseFloat(c.paddingLeft), pr: parseFloat(c.paddingRight), inner: parseFloat(c.fontSize) }
    })
    if (pred(m)) return m
    await new Promise((r) => setTimeout(r, 120))
  }
  throw new Error('waitVal timeout')
}

// 案例 A 画布
await page.click('[data-testid="case-load-live-preset-a"]')
await waitVal((m) => Math.abs(m.pr - 48) < 0.7)
await page.locator('[data-testid="stage-panel-live"] [data-testid="canvas-viewport"]').scrollIntoViewIfNeeded()
await page.evaluate(() => window.scrollBy(0, -120))
await new Promise((r) => setTimeout(r, 600))
await page.screenshot({ path: `${DIR}/check-a-canvas.png` })
await page.locator('[data-testid="stage-panel-live"] [data-testid="explain-panel"]').screenshot({ path: `${DIR}/check-a-explain.png` })

// 案例 B 画布 + 控件区
await page.click('[data-testid="case-load-live-preset-b"]')
await waitVal((m) => Math.abs(m.pl - 60) < 0.7)
await page.locator('[data-testid="stage-panel-live"] [data-testid="canvas-viewport"]').scrollIntoViewIfNeeded()
await page.evaluate(() => window.scrollBy(0, -120))
await new Promise((r) => setTimeout(r, 600))
await page.screenshot({ path: `${DIR}/check-b-canvas.png` })
await page.locator('[data-testid="stage-panel-live"] [data-testid="control-panel"]').screenshot({ path: `${DIR}/check-b-controls.png` })

// 非法输入状态
await page.locator('[data-testid="stage-panel-live"] [data-testid="expr-padLeft"]').fill('2e')
await new Promise((r) => setTimeout(r, 400))
await page.locator('[data-testid="stage-panel-live"] [data-testid="control-panel"]').screenshot({ path: `${DIR}/check-invalid.png` })

// 移动端
await page.setViewportSize({ width: 390, height: 844 })
await page.evaluate(() => window.scrollTo(0, 0))
await new Promise((r) => setTimeout(r, 800))
await page.screenshot({ path: `${DIR}/check-mobile-top.png` })
await page.locator('[data-testid="stage-panel-live"]').screenshot({ path: `${DIR}/check-mobile-panel.png` })

await browser.close()
console.log('shots done ->', DIR)
