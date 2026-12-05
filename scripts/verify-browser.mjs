/**
 * 端到端核对脚本（playwright-core + 本机 Chrome / 缓存的 headless shell）。
 * 用法：先启动 `npm run dev`（默认 http://127.0.0.1:5173），再 `npm run verify:browser`。
 * 也可用 `BASE_URL=http://127.0.0.1:4173 node scripts/verify-browser.mjs` 对 preview 跑。
 *
 * 它不依赖页面自己的核对表：直接进入两个 srcdoc iframe，用浏览器 API 量取真实值，
 * 再驱动 UI（载入案例、非法输入、撤销、缩放、独立根字号、框选）验证交互闭环。
 */
import { chromium } from 'playwright-core'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:5173'
const SHOTS_DIR = process.env.SHOTS_DIR || '/tmp/spacing-lab-shots'
fs.mkdirSync(SHOTS_DIR, { recursive: true })

const results = []
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail })
  console.log(`${cond ? '  ✓' : '  ✗'} ${name}${detail ? ` — ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function candidateBrowsers() {
  const home = os.homedir()
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    path.join(home, 'Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell'),
    path.join(home, 'Library/Caches/ms-playwright/chromium-1255/chrome-mac/Chromium.app/Contents/MacOS/Chromium'),
  ].filter(Boolean)
  return candidates.filter((p) => fs.existsSync(p))
}

async function frameForPanel(page, testid) {
  const panel = page.locator(`[data-testid="${testid}"]`)
  const sid = await panel.getAttribute('data-stage-id')
  const frames = page.frames().filter((f) => f.url().startsWith('about:srcdoc'))
  for (const f of frames) {
    const el = await f.frameElement()
    const id = await el.getAttribute('data-stage-id')
    if (id === sid) return { frame: f, sid, panel }
  }
  throw new Error(`找不到 ${testid} 对应的 iframe（sid=${sid}，frames=${frames.length}）`)
}

async function measureInFrame(frame) {
  return frame.evaluate(() => {
    const q = (s) => document.querySelector(s)
    const html = document.documentElement
    const card = q('.card')
    const inner = q('.inner')
    const cs = getComputedStyle(html)
    const cc = getComputedStyle(card)
    const ci = getComputedStyle(inner)
    return {
      root: parseFloat(cs.fontSize),
      card: parseFloat(cc.fontSize),
      inner: parseFloat(ci.fontSize),
      pl: parseFloat(ci.paddingLeft),
      pr: parseFloat(ci.paddingRight),
      cardContent: card.clientWidth - parseFloat(cc.paddingLeft) - parseFloat(cc.paddingRight),
      pageWidth: q('.page').getBoundingClientRect().width,
    }
  })
}

async function waitForMeasure(frame, predicate, timeout = 8000) {
  const start = Date.now()
  let last = null
  while (Date.now() - start < timeout) {
    last = await measureInFrame(frame)
    if (predicate(last)) return last
    await sleep(120)
  }
  return last
}

function approx(a, b, tol = 0.7) {
  return a != null && Math.abs(a - b) <= tol
}

const browsers = candidateBrowsers()
if (browsers.length === 0) {
  console.error('未找到可用的 Chrome / headless shell，可设置 CHROME_PATH')
  process.exit(2)
}
console.log(`使用浏览器：${browsers[0]}`)

const browser = await chromium.launch({ executablePath: browsers[0], headless: true })
const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } })
const pageErrors = []
const consoleErrors = []
page.on('pageerror', (e) => pageErrors.push(String(e)))
page.on('console', (msg) => {
  if (msg.type() === 'error') {
    const url = msg.location()?.url || ''
    consoleErrors.push({ text: msg.text(), url })
  }
})

try {
  await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 20000 })
  await page.waitForSelector('[data-testid="stage-panel-live"]', { timeout: 10000 })
  await page.waitForSelector('[data-testid="stage-panel-reference"]', { timeout: 10000 })

  const live = await frameForPanel(page, 'stage-panel-live')
  const ref = await frameForPanel(page, 'stage-panel-reference')

  // 1. 初始默认：32px 与 2em(内层16) 同值对齐
  let m = await waitForMeasure(live.frame, (x) => approx(x.pl, 32) && approx(x.pr, 32))
  check('初始实验台：左 32px', approx(m.pl, 32), `pl=${m.pl}`)
  check('初始实验台：右 2em×16=32px（不同写法同值）', approx(m.pr, 32), `pr=${m.pr} inner=${m.inner}`)
  check('初始实验台：卡片 20px、内层 16px、根 16', approx(m.card, 20) && approx(m.inner, 16) && approx(m.root, 16), JSON.stringify(m))
  await page.screenshot({ path: path.join(SHOTS_DIR, '01-default-align.png') })

  // 两侧核对表全部一致
  await page.waitForFunction(
    () => {
      const p = document.querySelector('[data-testid="stage-panel-live"]')
      return p && [...p.querySelectorAll('[data-testid^="verify-row-"] .status-tag')].every((t) => t.textContent.includes('一致'))
    },
    null,
    { timeout: 10000 },
  )
  const liveVerifyText = await live.panel.locator('[data-testid="verify-table"]').innerText()
  check('实验台核对表 6 行全部「一致」', (await live.panel.locator('.status-tag.bad').count()) === 0, liveVerifyText.replace(/\n/g, ' | ').slice(0, 220))

  // 2. 案例 A：2rem=32 vs 2em×内层24=48
  await page.click('[data-testid="case-load-live-preset-a"]')
  m = await waitForMeasure(live.frame, (x) => approx(x.pr, 48) && approx(x.pl, 32))
  check('案例 A：左留白 2rem×16=32', approx(m.pl, 32), `pl=${m.pl}`)
  check('案例 A：右留白 2em×内层24=48（两边都写2却不等宽）', approx(m.pr, 48), `pr=${m.pr} inner=${m.inner} card=${m.card}`)
  check('案例 A：内层 1em×卡片24=24', approx(m.inner, 24) && approx(m.card, 24), `inner=${m.inner} card=${m.card}`)
  const padRightExplain = await live.panel.locator('[data-testid="explain-pad-right"]').innerText()
  check('案例 A 解释里写出 2 × 24 = 48 的链路', padRightExplain.includes('24px') && padRightExplain.includes('48'), padRightExplain.replace(/\n/g, ' ').slice(0, 200))

  // 影响标记：案例库按钮在 App 层直接替换配置，StagePanel 应自动建立基线并标出 Δ
  await live.panel.locator('[data-testid="impact-padRight"]').waitFor({ state: 'visible', timeout: 6000 })
  const impactPr = await live.panel.locator('[data-testid="impact-padRight"]').innerText()
  check('案例 A 后右留白标出受影响 Δ+16px（48−32）', impactPr.includes('+16'), impactPr)
  const impactInner = await live.panel.locator('[data-testid="impact-innerFont"]').innerText().catch(() => '')
  check('案例 A 后内层字号标出受影响 Δ+8px（24−16）', impactInner.includes('+8'), impactInner)
  const impactPl = await live.panel.locator('[data-testid="impact-padLeft"]').innerText().catch(() => '')
  check('左留白 32→32 数值未变，不应有影响标记', impactPl === '', `「${impactPl}」`)

  // 解释里的基准胶囊 → 滚动并高亮对应控件
  await live.panel.locator('[data-testid="explain-pad-right"] .base-link').first().click()
  await page.waitForFunction(
    (sid) => {
      const el = document.getElementById(`ctrl-${sid}-innerFont`)
      return !!el && el.classList.contains('ctrl-flash')
    },
    live.sid,
    { timeout: 3000 },
  )
  check('点解释中留白 em 的基准胶囊能回到「内层字号」控件并高亮', true)
  await page.screenshot({ path: path.join(SHOTS_DIR, '02-preset-a.png') })

  // 3. 案例 B：两层字号套娃 → 卡片20 / 内层30 / 留白60 / 内容宽504
  await page.click('[data-testid="case-load-live-preset-b"]')
  m = await waitForMeasure(live.frame, (x) => approx(m.inner, 30) && approx(m.pl, 60))
  check('案例 B：卡片 1.25em×根16=20（第1层）', approx(m.card, 20), `card=${m.card}`)
  check('案例 B：内层 1.5em×卡片20=30（第2层）', approx(m.inner, 30), `inner=${m.inner}`)
  check('案例 B：留白 2em×内层30=60（不是40/32）', approx(m.pl, 60) && approx(m.pr, 60), `pl=${m.pl} pr=${m.pr}`)
  check('案例 B：卡片内容宽 600-96=504', approx(m.cardContent, 504, 1.2), `cardContent=${m.cardContent}`)
  await page.screenshot({ path: path.join(SHOTS_DIR, '03-preset-b.png') })

  // 4. 非法输入：标错且画面保留 60px 布局
  const padLeftInput = live.panel.locator('[data-testid="expr-padLeft"]')
  await padLeftInput.fill('2e')
  await sleep(300)
  const errVisible = await live.panel.locator('[data-testid="expr-padLeft-error"]').isVisible()
  const errText = errVisible ? await live.panel.locator('[data-testid="expr-padLeft-error"]').innerText() : ''
  m = await measureInFrame(live.frame)
  check('非法写法「2e」在输入旁报错', errVisible && errText.includes('px、rem、em、%'), errText.replace(/\n/g, ' ').slice(0, 120))
  check('非法输入时画面保留上次布局（左仍 60）', approx(m.pl, 60), `pl=${m.pl}`)
  await page.screenshot({ path: path.join(SHOTS_DIR, '04-invalid.png') })

  // 合法修改生效
  await padLeftInput.fill('10px')
  m = await waitForMeasure(live.frame, (x) => approx(x.pl, 10))
  check('改为 10px 后画面更新', approx(m.pl, 10), `pl=${m.pl}`)
  const errGone = (await live.panel.locator('[data-testid="expr-padLeft-error"]').count()) === 0
  check('合法后错误提示消失', errGone)

  // 5. 撤销一次「带多项」的修改：载入案例 A 是一条历史，撤销应回到案例 B（含刚才的 10px）
  await page.click('[data-testid="case-load-live-preset-a"]')
  await waitForMeasure(live.frame, (x) => approx(x.pr, 48))
  const undoBtn = live.panel.locator('[data-testid="undo"]')
  check('撤销按钮可用（历史非空）', await undoBtn.isEnabled())
  await undoBtn.click()
  m = await waitForMeasure(live.frame, (x) => approx(x.pr, 60))
  check('撤销整组案例 A 后回到案例 B：右留白恢复 60', approx(m.pr, 60), `pr=${m.pr}`)
  check('撤销恢复同批次的左留白 10px（撤销的是 A 载入，保留此前 10px 编辑）', approx(m.pl, 10), `pl=${m.pl}`)
  // 再撤销一次：撤销 10px 编辑 → 回到 B 的 2em=60
  await undoBtn.click()
  m = await waitForMeasure(live.frame, (x) => approx(x.pl, 60) && approx(x.pr, 60))
  check('再次撤销恢复 10px 之前的 B 设定（左右均 60），标线/解释同源恢复', approx(m.pl, 60) && approx(m.pr, 60), `pl=${m.pl} pr=${m.pr}`)
  const badRowsAfterUndo = await live.panel.locator('.status-tag.bad').count()
  check('撤销后核对表仍全部一致（解释随设定恢复）', badRowsAfterUndo === 0, `bad=${badRowsAfterUndo}`)

  // 6. 缩放只改显示：把实验台缩放调到 60%，iframe 内部实测不变，外框视觉缩放
  const zoomRange = live.panel.locator('[data-testid="zoom-range"]')
  await zoomRange.evaluate((el) => {
    el.value = '0.6'
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await sleep(400)
  m = await measureInFrame(live.frame)
  const frameBox = await live.frame.frameElement().then((h) => h.boundingBox())
  check('缩放面板到 60% 后设定/实测不变（pl=60）', approx(m.pl, 60), `pl=${m.pl}`)
  check('iframe 元素视觉宽度随缩放变为 pageWidth×0.6（案例 B 宽 600 → 360）', frameBox && Math.abs(frameBox.width - m.pageWidth * 0.6) < 6, `boxW=${frameBox?.width} pageWidth=${m.pageWidth}`)
  await page.screenshot({ path: path.join(SHOTS_DIR, '05-zoom.png') })

  // 7. 参照框独立：先把实验台 A 设定快照过去，再单独改参照根字号
  // 先把实验台切到案例 A 作为快照内容
  await page.click('[data-testid="case-load-live-preset-a"]')
  await waitForMeasure(live.frame, (x) => approx(x.pr, 48))
  await ref.panel.locator('[data-testid="pin"]').click()
  m = await waitForMeasure(ref.frame, (x) => approx(x.pr, 48) && approx(x.pl, 32))
  check('📌 快照后参照框获得实验台 A 设定（32/48）', approx(m.pl, 32) && approx(m.pr, 48), JSON.stringify(m))
  // 参照侧根字号 16 → 20：A 的左 2rem 变 40；右 2em 吃卡片 px24 仍 48
  const refRootNumber = ref.panel.locator('[data-testid="root-number"]')
  await refRootNumber.fill('20')
  m = await waitForMeasure(ref.frame, (x) => approx(x.root, 20) && approx(x.pl, 40))
  check('参照侧单独改根字号 20：2rem 左留白 → 40', approx(m.root, 20) && approx(m.pl, 40), `root=${m.root} pl=${m.pl}`)
  check('参照侧右留白 2em 吃卡片 24px 字号，不受根字号影响仍 48', approx(m.pr, 48), `pr=${m.pr} card=${m.card}`)
  const mLive = await measureInFrame(live.frame)
  check('实验台根字号仍是 16、左仍 32（两侧独立）', approx(mLive.root, 16) && approx(mLive.pl, 32), JSON.stringify(mLive))
  // 参照侧改父框宽度 → 卡片内容宽变化（A 没有 % 留白，像素留白不变）
  const refWidthNumber = ref.panel.locator('[data-testid="width-number"]')
  await refWidthNumber.fill('760')
  m = await waitForMeasure(ref.frame, (x) => approx(x.pageWidth, 760))
  check('参照侧父框宽度改为 760，卡片内容宽 = 664', approx(m.cardContent, 664, 1.2), `cardContent=${m.cardContent}`)
  check('宽度变化不影响 rem/em 写出的留白（40/48）', approx(m.pl, 40) && approx(m.pr, 48), `${m.pl}/${m.pr}`)
  await page.screenshot({ path: path.join(SHOTS_DIR, '06-independent-ref.png'), fullPage: false })

  // 8. 点击 iframe 内的页面框 → 父级切换选中层
  await ref.frame.locator('.page-tag').click({ force: true })
  await sleep(300)
  const pageTabActive = await ref.panel.locator('[data-testid="layer-tab-page"]').getAttribute('class')
  const explainHasPage = await ref.panel.locator('[data-testid="explain-panel"]').innerText()
  check('点击 iframe 内页面框 → 选中层切到「页面」', pageTabActive.includes('active') && explainHasPage.includes('父框'), pageTabActive)
  await ref.panel.locator('[data-testid="layer-tab-inner"]').click()
  await sleep(200)

  // 9. 对齐尺填入：把实验台（先重置到默认对齐）左留白填成等价 2rem
  await live.panel.locator('[data-testid="reset"]').click()
  await waitForMeasure(live.frame, (x) => approx(x.pl, 32))
  // 对齐尺第一组是 innerFont；第二组 padLeft 的第一行是 px，第二行通常是 rem
  const rulerRemFill = live.panel.locator('[data-testid="ruler-padLeft"] [data-testid^="ruler-fill-"]').nth(1)
  await rulerRemFill.click()
  m = await waitForMeasure(live.frame, (x) => approx(x.pl, 32))
  const padLeftInputValue = await live.panel.locator('[data-testid="expr-padLeft"]').inputValue()
  check('对齐尺「填入」等价写法 2rem 到左留白，实测仍 32', padLeftInputValue.includes('rem') && approx(m.pl, 32), `input=${padLeftInputValue} pl=${m.pl}`)
  await page.screenshot({ path: path.join(SHOTS_DIR, '07-ruler-fill.png') })

  // 10. 控制台 / 页面错误（favicon 之类的资源 404 不计）
  await sleep(500)
  check('无未捕获页面错误', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300))
  const relevantConsole = consoleErrors.filter((e) => !/favicon/i.test(e.url) && !/favicon/i.test(e.text))
  check('无 console error（favicon 除外）', relevantConsole.length === 0, relevantConsole.map((e) => `${e.text} @ ${e.url}`).join(' | ').slice(0, 300))
} catch (err) {
  console.error('脚本执行异常：', err)
  results.push({ name: '脚本异常', ok: false, detail: String(err) })
} finally {
  await browser.close()
}

const failed = results.filter((r) => !r.ok)
console.log(`\n核对结果：${results.length - failed.length}/${results.length} 通过；截图目录 ${SHOTS_DIR}`)
if (failed.length) {
  console.error('失败项：')
  for (const f of failed) console.error(`  - ${f.name}${f.detail ? `：${f.detail}` : ''}`)
  process.exit(1)
}
