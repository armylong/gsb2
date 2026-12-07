// 端到端浏览器验证：系统 Chrome + puppeteer-core。
// 用法：先 npm run preview（或 dev），再 node scripts/browser-check.mjs [url]
import puppeteer from 'puppeteer-core'
import { mkdirSync } from 'node:fs'

const URL = process.argv[2] ?? 'http://127.0.0.1:5180/'
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const SHOT_DIR = 'tmp/shots'
mkdirSync(SHOT_DIR, { recursive: true })

const errors = []
const consoleErrors = []
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-first-run', '--no-default-browser-check', '--disable-extensions'],
})
const page = await browser.newPage()
await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 })

page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text())
})

let failures = 0
function assert(cond, label, extra = '') {
  if (cond) {
    console.log(`  ✓ ${label}`)
  } else {
    failures++
    console.error(`  ✗ ${label} ${extra}`)
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function shotCard(name) {
  await page.evaluate(() => window.scrollTo(0, 0))
  await sleep(250)
  const card = await page.$('.scene-card')
  await card.screenshot({ path: `${SHOT_DIR}/${name}.png` })
}

async function clickByText(selector, text) {
  const handle = await page.evaluateHandle(
    ({ selector, text }) => {
      const els = Array.from(document.querySelectorAll(selector))
      return els.find((el) => (el.textContent || '').includes(text)) ?? null
    },
    { selector, text },
  )
  const el = handle.asElement()
  if (!el) throw new Error(`未找到包含 “${text}” 的 ${selector}`)
  await el.click()
  await handle.dispose()
}
async function clickExample(n) {
  const cards = await page.$$('.example-card')
  const btn = await cards[n]?.$('button.btn-primary')
  if (!btn) throw new Error(`例题按钮 ${n} 不存在`)
  await btn.click()
}
const lab = () =>
  page.evaluate(() => {
    const l = window.__lab
    // 只取纯数据快照，避免跨 CDP 序列化 Vue reactive 代理
    return JSON.parse(
      JSON.stringify({
        presetId: l.presetId,
        mode: l.mode,
        pourMl: l.pourMl,
        V: l.V,
        lost: l.lost,
        theta: l.theta,
        selectedHitId: l.selectedHitId,
        zoom: l.zoom,
        frames: l.frames,
        cursor: l.cursor,
        playing: l.playing,
        dir: l.dir,
        stepDeg: l.stepDeg,
        maxDeg: l.maxDeg,
        freezes: l.freezes,
      }),
    )
  })
const text = (sel) => page.$eval(sel, (el) => el.textContent.trim()).catch(() => null)

try {
  console.log('打开页面', URL)
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await page.waitForSelector('.box-scene', { timeout: 15000 })
  await sleep(600)
  await page.screenshot({ path: `${SHOT_DIR}/01-initial.png` })

  const st0 = await lab()
  assert(st0.presetId === 'tall', `初始盒子为瘦高盒（实际 ${st0.presetId}）`)
  assert(st0.frames.length === 1 && st0.cursor === 0, '演示时间轴已初始化第 0 帧')
  const v0 = await text('.stat-water .stat-value')
  console.log('  初始体积读数:', v0)
  assert(Number(v0) > 179 && Number(v0) < 181, `初始体积 ≈180 mL（实际 ${v0}）`)

  // ---- 例题一 ----
  console.log('例题一：载入并核对')
  await clickExample(0)
  await page.waitForSelector('.check-summary.pass, .check-summary.fail', { timeout: 5000 })
  await sleep(300)
  const sum1 = await page.$$eval('.check-summary', (els) => els[0]?.textContent ?? '')
  const rows1 = await page.$$eval('.example-card', (cards) => {
    const card = cards[0]
    return { pass: card.querySelectorAll('.check-row.pass').length, fail: card.querySelectorAll('.check-row.fail').length }
  })
  console.log('  ', sum1, JSON.stringify(rows1))
  assert(rows1.fail === 0 && rows1.pass >= 8, `例题一全部核对行通过（${rows1.pass} pass / ${rows1.fail} fail）`)
  const stEx1 = await lab()
  assert(Math.abs(stEx1.theta - 45) < 1e-6 && stEx1.mode === 'sealed', '例题一姿态 = 密闭 45°')
  await page.screenshot({ path: `${SHOT_DIR}/02-example1.png` })
  await shotCard('02b-ex1-canvas')

  // ---- 例题二 ----
  console.log('例题二：载入并核对')
  await clickExample(1)
  await sleep(400)
  const cards = await page.$$('.example-card')
  const rows2 = await cards[1].$$eval('.check-row', (els) => ({
    pass: els.filter((e) => e.classList.contains('pass')).length,
    fail: els.filter((e) => e.classList.contains('fail')).length,
  }))
  const sum2 = await cards[1].$eval('.check-summary', (el) => el.textContent).catch(() => '')
  console.log('  ', sum2, JSON.stringify(rows2))
  assert(rows2.fail === 0 && rows2.pass >= 8, `例题二全部核对行通过（${rows2.pass} pass / ${rows2.fail} fail）`)
  const stEx2 = await lab()
  assert(stEx2.mode === 'open' && Math.abs(stEx2.theta - 30) < 1e-6, '例题二姿态 = 开口 30°')
  assert(Math.abs(stEx2.lost - 30 * Math.sqrt(3)) < 0.05, `累计流失 ≈51.96 mL（实际 ${stEx2.lost.toFixed(2)}）`)
  assert(Math.abs(stEx2.V - (300 - 30 * Math.sqrt(3))) < 0.05, `留存 ≈248.04 mL（实际 ${stEx2.V.toFixed(2)}）`)
  // 液面两个交点在屏幕上必须等高（液面与真实重力垂直）
  const chordYs = await page.$$eval('.scene-wrap .hit-marker .hit-dot', (els) =>
    els.map((e) => {
      const b = e.getBoundingClientRect()
      return b.y + b.height / 2
    }),
  )
  assert(chordYs.length === 2 && Math.abs(chordYs[0] - chordYs[1]) < 1.5,
    `例题二液面在屏幕上水平（两点 y=${chordYs.map((y) => y.toFixed(1)).join(', ')}）`)
  const vEx2 = await text('.stat-water .stat-value')
  const lostEx2 = await text('.stat-lost .stat-value')
  assert(Math.abs(Number(vEx2) - 248.0) < 0.15, `结果面板体积显示 248.0（实际 ${vEx2}）`)
  assert(Math.abs(Number(lostEx2) - 52.0) < 0.15, `结果面板流失显示 52.0（实际 ${lostEx2}）`)
  await page.screenshot({ path: `${SHOT_DIR}/03-example2.png` })
  await shotCard('03b-ex2-canvas')

  // ---- 演示：推进到溢流后回看，换方向分叉 ----
  console.log('演示时间线：推进 → 回看溢出前 → 反向分叉')
  await clickByText('.preset-card', '瘦高刻度盒')
  await clickByText('.scene-toolbar .seg button', '开口盒') // 例题一曾切到密闭，显式回到开口
  await page.evaluate(() => window.scrollTo(0, 0))
  await clickByText('.demo-controls .btn', '从头重置')
  for (let i = 0; i < 20; i++) await clickByText('.demo-controls .btn', '单步')
  let st = await lab()
  assert(st.frames.length === 21, `20 次单步后共 21 帧（实际 ${st.frames.length}）`)
  const spillIdx = st.frames.findIndex((f) => f.spill)
  assert(spillIdx === 18, `首次溢流在第 18 索引帧 θ=54°（实际 idx=${spillIdx}, θ=${st.frames[spillIdx]?.theta}）`)

  await clickByText('.demo-controls .btn', '回看溢出前一刻')
  st = await lab()
  assert(st.cursor === 17, `回看后游标 = 17（实际 ${st.cursor}）`)
  assert(Math.abs(st.theta - 51) < 1e-9 && Math.abs(st.lost) < 1e-9, `选中帧 θ=51°、流失=0（实际 θ=${st.theta}, lost=${st.lost}）`)
  const frameInfo = await text('.demo-frame-info')
  assert(frameInfo.includes('51.0°') && frameInfo.includes('0.0 mL'), `帧信息显示选中帧（${frameInfo.replace(/\s+/g, ' ').trim()}）`)

  await clickByText('.demo-controls .seg button', '向左倾')
  for (let i = 0; i < 40; i++) await clickByText('.demo-controls .btn', '单步')
  st = await lab()
  assert(st.theta < -60 && st.theta > -75, `反向分叉后 θ≈-69°（实际 ${st.theta.toFixed(2)}）`)
  assert(st.lost > 1, `另一方向已发生流失（累计 ${st.lost.toFixed(2)} mL）`)
  assert(st.frames.length === 18 + 40, `旧分支被截断，新时间线 58 帧（实际 ${st.frames.length}）`)
  assert(st.cursor === st.frames.length - 1, '游标在新分支末尾')
  const lastFrame = st.frames[st.frames.length - 1]
  assert(lastFrame.spill && lastFrame.spillCorner === 'TL', `左倾溢流点为 TL（实际 ${lastFrame.spillCorner}）`)

  // 恢复竖直：流失的水不会回来，只剩当前留存（需求 2 的关键语义）
  await clickByText('.scene-card .demo-controls .btn', '回正竖直')
  st = await lab()
  assert(Math.abs(st.theta) < 0.01, `回正后 θ≈0（实际 ${st.theta}）`)
  assert(st.V > 95.5 && st.V < 96.5, `回正后盒内只剩约 95.97 mL（实际 ${st.V.toFixed(2)}）`)
  assert(st.lost > 83.9 && st.lost < 84.2, `累计流失保持约 84.03 mL 不回退（实际 ${st.lost.toFixed(2)}）`)
  assert(Math.abs(st.V + st.lost - 180) < 0.2, `留存+流失=初始 180（实际 ${(st.V + st.lost).toFixed(2)}）`)
  const vUpright = await text('.stat-water .stat-value')
  const lUpright = await text('.stat-lost .stat-value')
  assert(Number(vUpright) > 95 && Number(vUpright) < 97, `结果面板回正体积 ≈96.0（实际 ${vUpright}）`)
  assert(Number(lUpright) > 83 && Number(lUpright) < 85, `结果面板累计流失 ≈84.0（实际 ${lUpright}）`)
  await shotCard('04c-upright-after-spill')
  await page.screenshot({ path: `${SHOT_DIR}/04-demo-branch.png` })
  await shotCard('04b-branch-canvas')

  // 播放/暂停（先确保向右方向）
  await clickByText('.demo-controls .seg button', '向右倾')
  await clickByText('.demo-controls .btn', '从头重置')
  await clickByText('.demo-controls .btn', '播放')
  await sleep(1100)
  await clickByText('.demo-controls .btn', '暂停')
  st = await lab()
  assert(st.playing === false, '暂停后 playing=false')
  assert(st.theta > 6 && st.theta < 18, `播放约 1 秒推进到 θ≈+12°（实际 ${st.theta.toFixed(1)}）`)

  // ---- 冻结 A/B ----
  console.log('冻结两个姿态')
  // A 冻结当前（播放暂停后的 ~12° 姿态）；随后回正，再冻结 B
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'))
    btns.find((b) => b.textContent?.includes('冻结当前姿态 → A'))?.click()
  })
  await clickByText('.scene-card .demo-controls .btn', '回正竖直')
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'))
    btns.find((b) => b.textContent?.includes('冻结当前姿态 → B'))?.click()
  })
  await sleep(200)
  const filled = await page.$$eval('.freeze-slot', (els) => els.filter((e) => e.classList.contains('filled')).length)
  assert(filled === 2, `两个冻结槽都已填充（实际 ${filled}）`)
  const diff = await text('.freeze-diff')
  assert(!!diff && diff.includes('倾角差'), `对比说明出现（${(diff ?? '').slice(0, 60)}…）`)
  const thumbSvgs = await page.$$eval('.fs-thumb .box-scene', (els) => els.length)
  assert(thumbSvgs === 2, `两个冻结小图已渲染（${thumbSvgs}）`)
  const freezePanel = await page.$('.freeze-panel')
  await freezePanel?.screenshot({ path: `${SHOT_DIR}/05b-freeze-panel.png` })
  await page.screenshot({ path: `${SHOT_DIR}/05-freeze.png`, fullPage: false })

  // ---- 缩放不影响数值 ----
  console.log('缩放不变性')
  const vBefore = await text('.stat-water .stat-value')
  await page.click('button[title="放大"]')
  await page.click('button[title="放大"]')
  await page.click('button[title="放大"]')
  await sleep(200)
  const zoomLabel = await text('.zoom-label')
  const vAfter = await text('.stat-water .stat-value')
  assert(Number(zoomLabel.replace('%', '')) > 140, `缩放标签 >140%（实际 ${zoomLabel}）`)
  assert(vBefore === vAfter, `缩放前后体积数值不变（${vBefore} → ${vAfter}）`)
  await page.screenshot({ path: `${SHOT_DIR}/06-zoomed.png` })
  await page.click('button[title="重置缩放"]')

  // ---- 画布拖拽旋转 ----
  console.log('画布指针拖拽')
  const box = await page.$eval('.scene-wrap .box-scene', (el) => {
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height }
  })
  const angBefore = (await text('.angle-val')) ?? ''
  await page.mouse.move(box.x + box.w / 2 + 10, box.y + box.h / 2 + 120)
  await page.mouse.down()
  await page.mouse.move(box.x + box.w / 2 + 150, box.y + box.h / 2 + 30, { steps: 14 })
  await page.mouse.up()
  await sleep(200)
  const angAfter = await text('.angle-val')
  assert(angBefore !== angAfter, `拖拽改变倾角（${angBefore} → ${angAfter}）`)
  await page.screenshot({ path: `${SHOT_DIR}/07-drag.png` })

  // ---- 交点选择（回到例题一 45° 角点状态） ----
  console.log('交点选择与读数核对')
  await clickExample(0)
  await sleep(400)
  const markerCount = await page.$$eval('.scene-wrap .hit-marker', (els) => els.length)
  assert(markerCount === 2, `45° 对角线状态有 2 个交点标记（实际 ${markerCount}）`)
  await page.click('.scene-wrap .hit-marker > circle[fill="transparent"]')
  await sleep(200)
  const detail = await text('.selected-detail')
  assert(!!detail && detail.includes('已选交点'), `选中交点后显示详情（${(detail ?? '').slice(0, 50)}…）`)
  const tableCorner = await page.$$eval('.read-table .status-pill', (els) => els.map((e) => e.textContent.trim()))
  assert(tableCorner.filter((t) => t.includes('角点')).length === 4, `读数表中 4 个边行显示角点/交点状态（实际 ${JSON.stringify(tableCorner)}）`)

  // ---- 整页截图 ----
  await page.evaluate(() => window.scrollTo(0, 0))
  await sleep(300)
  await page.screenshot({ path: `${SHOT_DIR}/00-full.png`, fullPage: true })

  console.log('\n控制台错误:', consoleErrors.length, '页面异常:', errors.length)
  for (const e of consoleErrors.slice(0, 10)) console.log('  console.error:', e.slice(0, 200))
  for (const e of errors.slice(0, 10)) console.log('  pageerror:', e.slice(0, 200))
  assert(errors.length === 0, '无未捕获页面异常')
  // Vue 的 warning 走 console.warn 不算 error；这里只看 error 级别
  assert(consoleErrors.filter((t) => !t.includes('favicon')).length === 0, '无 console error（favicon 除外）')
} catch (e) {
  failures++
  console.error('脚本异常:', e)
  await page.screenshot({ path: `${SHOT_DIR}/99-error.png` }).catch(() => {})
} finally {
  await browser.close()
}

console.log(failures === 0 ? '\n浏览器端验证全部通过 ✅' : `\n存在 ${failures} 个失败 ❌`)
process.exit(failures === 0 ? 0 : 1)
