import puppeteer from 'puppeteer-core'

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const URL = process.env.URL ?? 'http://127.0.0.1:4783/'
const OUT = process.env.OUT ?? '/tmp/verify'

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  defaultViewport: { width: 1440, height: 900 },
  args: ['--no-sandbox'],
})
const page = await browser.newPage()
page.on('pageerror', (e) => check('无运行时异常', false, e.message))
await page.goto(URL, { waitUntil: 'networkidle0' })
await page.waitForFunction(() => !!window.__reader, { timeout: 10000 }).catch(() => {
  throw new Error('未找到 window.__reader：dev 服务器需以 npm run dev 启动（生产构建不暴露调试句柄）')
})
await new Promise((r) => setTimeout(r, 500))

const st = () => page.evaluate(() => {
  const d = window.__reader.debugState()
  return {
    L: Math.round(document.querySelector('.left-column .pane-scroll').scrollTop),
    R: Math.round(document.querySelector('.right-column .pane-scroll').scrollTop),
    left: document.querySelector('.left-column .status-text').textContent,
    right: document.querySelector('.right-column .status-text').textContent,
    leftKey: d.leftReading?.anchor.key,
    rightBlock: d.rightReading?.block.id,
    rightCard: d.rightReading?.cardSectionId,
    active: d.activeSource,
    link: d.linkEnabled,
  }
})

const leftTop = (key) => page.evaluate((key) => {
  const n = document.querySelector(`[data-anchor="${key}"]`)
  if (!n) return null
  const base = document.querySelector('.left-column .pane-inner').getBoundingClientRect().top
  return Math.round(n.getBoundingClientRect().top - base)
}, key)

async function wheelTo(side, target) {
  const sel = side === 'left' ? '.left-column .pane-scroll' : '.right-column .pane-scroll'
  for (let i = 0; i < 60; i++) {
    const cur = await page.evaluate((s) => document.querySelector(s).scrollTop, sel)
    const delta = target - cur
    if (Math.abs(delta) < 3) break
    const b = await (await page.$(sel)).boundingBox()
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    await page.mouse.wheel({ deltaY: delta })
    await new Promise((r) => setTimeout(r, 80))
  }
  await new Promise((r) => setTimeout(r, 220))
}

// 1. 小节 ↔ 图版：§4.1 对应图 4-A，§4.2 对应图 4-B
await wheelTo('left', (await leftTop('p:p41a')) - 110)
let s = await st()
check('小节 4.1 对位图 4-A', s.rightBlock === 'plate:f4a', s.rightBlock)
await wheelTo('left', (await leftTop('p:p42a')) - 110)
s = await st()
check('小节 4.2 对位图 4-B', s.rightBlock === 'plate:f4b', s.rightBlock)

// 2. 共享图版：三节共用 2-A，右栏只出现一次
const f2aCount = await page.evaluate(() => document.querySelectorAll('.right-column [data-block="plate:f2a"]').length)
check('共用图版在右栏只出现一次', f2aCount === 1, `count=${f2aCount}`)
await wheelTo('left', (await leftTop('p:p22a')) - 110)
s = await st()
check('§2.2 读到共用图 2-A', s.rightBlock === 'plate:f2a', s.rightBlock)
const ordinal = await page.evaluate(() => document.querySelector('.statusbar').textContent.replace(/\s+/g, ' '))
check('共用图显示引用序号', /全图第 3 \/ 6 处/.test(ordinal), ordinal.slice(0, 80))

// 3. 连续无图：三节都在一个无图区间，卡片随小节推进
const stretchIds = await page.evaluate(() => [...document.querySelectorAll('.right-column [data-block^="stretch:"]')].map((n) => n.dataset.block))
check('连续无图三段合并为一个区间', stretchIds.includes('stretch:s31') && !stretchIds.includes('stretch:s32') && !stretchIds.includes('stretch:s33'), stretchIds.join(','))
const cards = []
for (const key of ['p:p31a', 'p:p32a', 'p:p33a']) {
  await wheelTo('left', (await leftTop(key)) - 110)
  const cur = await st()
  cards.push(`${cur.leftKey}→${cur.rightCard}`)
}
check('无图区间内卡片跟随小节', cards.join('|').includes('s31') && cards.join('|').includes('s32') && cards.join('|').includes('s33'), cards.join(' | '))

// 4. 右栏引导左栏
await wheelTo('right', 2400)
s = await st()
check('右栏引导：左栏跟到引用处', s.active === 'right' && (s.leftKey ?? '').startsWith('p:'), `${s.active} ${s.leftKey}`)

// 5. 关闭联动后独立滚动
await page.click('[data-link-toggle]')
await new Promise((r) => setTimeout(r, 200))
const lockR = (await st()).R
await wheelTo('left', 3200)
s = await st()
check('关闭联动时右栏不动', s.link === false && s.R === lockR, `R=${s.R} lock=${lockR}`)
await page.click('[data-link-toggle]')
await new Promise((r) => setTimeout(r, 400))

// 6. 跨章引用跳转 + 回退
await wheelTo('left', (await leftTop('p:p33a')) - 110)
const beforeJump = await st()
await page.evaluate(() => document.querySelector('[data-xref="section:s53"]').click())
await new Promise((r) => setTimeout(r, 450))
s = await st()
check('引用跳转到 §5.3', (s.leftKey ?? '').startsWith('sec:s53') || (s.leftKey ?? '').startsWith('p:p53'), `${s.leftKey} / ${s.rightBlock}`)
check('跳转后回退可用', await page.evaluate(() => !document.querySelector('[data-back]').disabled))
await page.click('[data-back]')
await new Promise((r) => setTimeout(r, 500))
s = await st()
check('回退恢复阅读位置', Math.abs(s.L - beforeJump.L) <= 4 && Math.abs(s.R - beforeJump.R) <= 4, `L ${s.L}/${beforeJump.L} R ${s.R}/${beforeJump.R}`)

// 7. 图注展开保持左栏段落
await wheelTo('left', (await leftTop('p:p24a')) - 110)
const beforeExpand = await st()
await page.click('[data-caption-toggle="f1a"]')
await new Promise((r) => setTimeout(r, 450))
s = await st()
check('展开图注后左栏停在原段', Math.abs(s.L - beforeExpand.L) <= 4 && s.leftKey === beforeExpand.leftKey, `${s.leftKey} ${s.L}/${beforeExpand.L}`)

// 8. 窗口缩放保持段落
const anchorBefore = s.leftKey
await page.setViewport({ width: 1120, height: 720 })
await new Promise((r) => setTimeout(r, 800))
s = await st()
check('缩放后仍停在原段', s.leftKey === anchorBefore, `${s.leftKey} vs ${anchorBefore}`)
await page.setViewport({ width: 1440, height: 900 })
await new Promise((r) => setTimeout(r, 800))

// 9. 目录当前对应
await wheelTo('left', (await leftTop('p:p52b')) - 110)
const toc = await page.evaluate(() => ({
  left: document.querySelector('[data-current-left]').textContent,
  right: document.querySelector('[data-current-right]').textContent,
  activeRow: document.querySelector('.toc-row.current')?.dataset.tocSection,
}))
check('目录显示左右当前对应', toc.left.includes('§5.2') && toc.right.includes('无图'), `${toc.left} → ${toc.right}`)
check('目录高亮当前小节', toc.activeRow === 's52', toc.activeRow)

// 10. 无图章节仍可阅读：跳到最后一段
await wheelTo('left', (await leftTop('p:p33b')) - 110)
s = await st()
check('无图末段仍是可对位落点', s.leftKey === 'p:p33b' && s.rightBlock === 'stretch:s31', `${s.leftKey} / ${s.rightBlock}`)

await page.screenshot({ path: `${OUT}-final.png` })
await browser.close()

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
if (failed.length > 0) {
  console.log('FAILED:', failed.map((f) => f.name).join('; '))
  process.exitCode = 1
}
