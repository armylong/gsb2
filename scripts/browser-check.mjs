/**
 * 浏览器端到端验证（puppeteer-core + 本机 Chrome）：
 * 验证渲染、键盘导航、样例二中段触发、滚动锚定位移、新条跳转/已读、
 * 筛选回位、空状态退回、样例切换与传输控制。
 * 运行：node scripts/browser-check.mjs （需先启动 npm run dev，端口 5173）
 */
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const APP_URL = 'http://127.0.0.1:5173/'
const SHOT_DIR = new URL('../tmp/shots/', import.meta.url).pathname
fs.mkdirSync(SHOT_DIR, { recursive: true })

const results = []
function check(name, cond, extra = '') {
  results.push({ name, ok: Boolean(cond), extra })
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function clickByText(page, selector, text) {
  return page.evaluate(
    ({ selector, text }) => {
      const els = [...document.querySelectorAll(selector)]
      const el = els.find((e) => (e.textContent || '').includes(text))
      if (!el) throw new Error(`未找到 ${selector} 含 “${text}” 的元素`)
      el.click()
      return true
    },
    { selector, text },
  )
}

async function shot(page, name) {
  await page.screenshot({ path: `${SHOT_DIR}${name}.png` })
  console.log(`📸 截图 tmp/shots/${name}.png`)
}

/** 只回传可结构化序列化的纯数据（调试句柄里的 keeper 持有 DOM 引用） */
function getState(page) {
  return page.evaluate(() => {
    const h = window.__rubbing
    if (!h) return null
    const evs = h.feed.events
    const core = evs.find((e) => e.id === 'B-CORE-01')
    return {
      scenarioId: h.feed.scenarioId,
      eventsLength: evs.length,
      status: h.feed.status,
      speed: h.feed.speed,
      following: h.reading.following,
      selectedId: h.reading.selectedId,
      processFilter: h.reading.processFilter,
      abnormalOnly: h.reading.abnormalOnly,
      revisionCount: h.feed.revisionCount,
      gateArmed: h.feed.gateArmed,
      gateFired: h.feed.gateFired,
      lateCount: evs.filter((e) => e.late).length,
      coreDensity: core ? core.facts.find((f) => f.key === 'density')?.value ?? null : null,
      coreRevs: core ? core.revisions.length : 0,
    }
  })
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--window-size=1440,900'],
})

const page = await browser.newPage()
await page.setViewport({ width: 1440, height: 900 })

const pageErrors = []
page.on('pageerror', (err) => pageErrors.push(err.message))
page.on('console', (msg) => {
  if (msg.type() === 'error') console.log('  [console.error]', msg.text().slice(0, 300))
})

try {
  await page.goto(APP_URL, { waitUntil: 'networkidle0', timeout: 30000 })
  await page.waitForSelector('.ev-card', { timeout: 15000 })
  await sleep(2500)
  await shot(page, '01-a-initial')

  // ---------- 1. 样例一：事件持续到达 ----------
  let state = await getState(page)
  check('开发调试句柄可用', Boolean(state))
  check('样例一已开始送达事件', state && state.eventsLength > 40, `events=${state?.eventsLength}`)
  check('默认处于跟随状态', state?.following === true)
  const cardCount1 = await page.$$eval('.ev-card', (els) => els.length)
  check('首屏渲染数十张卡片', cardCount1 > 30, `cards=${cardCount1}`)

  // 键盘下移
  await page.keyboard.press('ArrowDown')
  await sleep(120)
  await page.keyboard.press('ArrowDown')
  await sleep(120)
  await page.keyboard.press('ArrowDown')
  await sleep(300)
  state = await getState(page)
  const selectedId = state?.selectedId
  check('ArrowDown 产生选中条目', Boolean(selectedId), `selected=${selectedId}`)
  const selectedVisible = await page.evaluate((id) => {
    const card = document.querySelector(`[data-event-id="${CSS.escape(id)}"]`)
    const sc = document.querySelector('.feed-scroll')
    if (!card || !sc) return false
    const r = card.getBoundingClientRect()
    const sr = sc.getBoundingClientRect()
    return r.top >= sr.top - 20 && r.bottom <= sr.bottom + 20
  }, selectedId)
  check('键盘选中卡片在滚动视口内', selectedVisible)

  // 暂停 / 继续
  await page.click('.tb-btn.primary')
  await sleep(300)
  state = await getState(page)
  check('暂停后状态为 paused', state?.status === 'paused', state?.status)
  const countPaused = state?.eventsLength ?? 0
  await sleep(900)
  state = await getState(page)
  check('暂停期间事件数不增长', state?.eventsLength === countPaused, `${countPaused} -> ${state?.eventsLength}`)
  await page.click('.tb-btn.primary')
  await sleep(300)
  state = await getState(page)
  check('继续后状态为 running', state?.status === 'running', state?.status)

  // 加速到 4x
  await clickByText(page, '.speed-btn', '4×')
  state = await getState(page)
  check('速度切换为 4x', state?.speed === 4)
  await shot(page, '02-a-fast')

  // ---------- 2. 切换样例二，等待中段闸门 ----------
  await clickByText(page, '.tab', '中段补录')
  await page.waitForSelector('.gate-btn', { timeout: 25000 })
  await sleep(500)
  await shot(page, '03-b-gate-armed')
  state = await getState(page)
  check('样例二载入且闸门已武装', state?.scenarioId === 'midbackfill' && state.gateArmed === true)
  check('样例二前段已有约 120+ 条', (state?.eventsLength ?? 0) >= 120, `events=${state?.eventsLength}`)

  // 点击“模拟翻到中段”（内部会退出跟随、定位 42%、释放闸门）
  await page.click('.gate-btn')
  await sleep(800) // 定位完成、首批补录尚未到达（闸门节拍 900ms + 首组 delay）

  const afterScroll = await page.evaluate(() => ({
    scrollTop: document.querySelector('.feed-scroll').scrollTop,
    following: window.__rubbing.reading.following,
  }))
  check('演示按钮退出跟随并定位中段', afterScroll.following === false && afterScroll.scrollTop > 400,
    `top=${Math.round(afterScroll.scrollTop)}`)

  // 关键基线：中段定位已完成、补录尚未插入，记录视口内卡片相对位置
  const baseline = await page.evaluate(() => {
    const sc = document.querySelector('.feed-scroll')
    const sr = sc.getBoundingClientRect()
    const cards = [...sc.querySelectorAll('[data-event-id]')]
    const visible = cards
      .map((c) => ({ id: c.dataset.eventId, rel: c.getBoundingClientRect().top - sr.top }))
      .filter((x) => x.rel > -120 && x.rel < sc.clientHeight)
    const anchor = visible.filter((x) => x.rel >= 0).sort((a, b) => a.rel - b.rel)[0] ?? visible[0]
    return { scrollTop: sc.scrollTop, anchor, visible: visible.map((v) => ({ id: v.id, rel: Math.round(v.rel * 10) / 10 })) }
  })
  check('补录前找到中段顶部锚点卡片', Boolean(baseline.anchor), `anchor=${baseline.anchor?.id}@${baseline.anchor?.rel}`)

  // 等待 5 组补录 + 更正 + 自动展开完成
  await page.waitForFunction(
    () => window.__rubbing.feed.gateFired && window.__rubbing.feed.revisionCount >= 1,
    { timeout: 20000 },
  )
  await sleep(9000) // 让剩余节拍与异步展开/滚动补偿全部落定
  await shot(page, '04-b-after-backfill-correction')

  state = await getState(page)
  check('样例二 21 条补到全部入库', state?.lateCount === 21, `late=${state?.lateCount}`)
  check('核心条目已被更正（41% → 46%）', state?.coreRevs === 1 && state?.coreDensity === '46%',
    `revs=${state?.coreRevs} density=${state?.coreDensity}`)
  const coreCardExpanded = await page.evaluate(() => {
    const card = document.querySelector('[data-event-id="B-CORE-01"]')
    return Boolean(card && card.querySelector('.rev-list') && card.classList.contains('is-selected'))
  })
  check('更正时核心卡片已展开并显示留痕', coreCardExpanded)
  const jumpBarActive = await page.$('.jump-bar.active') !== null
  check('走开期间新条跳转条出现（有待看）', jumpBarActive)
  const fabVisible = await page.$('.follow-fab') !== null
  check('底部“跟随新消息”悬浮按钮出现', fabVisible)

  // 锚定稳定性：基线锚点卡片最终位移应很小
  const finalPos = await page.evaluate((ids) => {
    const sc = document.querySelector('.feed-scroll')
    const sr = sc.getBoundingClientRect()
    const out = {}
    for (const id of ids) {
      const c = sc.querySelector(`[data-event-id="${CSS.escape(id)}"]`)
      if (c) out[id] = c.getBoundingClientRect().top - sr.top
    }
    return out
  }, baseline.visible.map((v) => v.id))

  const anchorFinal = finalPos[baseline.anchor.id]
  const anchorDelta = Math.abs(anchorFinal - baseline.anchor.rel)
  check('补录插入过程中锚点卡片文字位置稳定（≤6px）', anchorDelta <= 6,
    `“${baseline.anchor.id}” rel ${baseline.anchor.rel.toFixed(1)} → ${anchorFinal?.toFixed(1)}，Δ=${anchorDelta.toFixed(1)}px`)

  const deltas = baseline.visible
    .map((v) => ({ id: v.id, d: Math.abs((finalPos[v.id] ?? NaN) - v.rel) }))
    .filter((x) => Number.isFinite(x.d))
    .sort((a, b) => a.d - b.d)
  const stableNear = deltas.filter((x) => x.d <= 8).length
  check('多数原可见卡片保持稳定（≥60% 位移≤8px）', stableNear / deltas.length >= 0.6, `${stableNear}/${deltas.length}`)

  // ---------- 3. N 键依次跳转新事件 ----------
  const seq = []
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('n')
    await sleep(950)
    const s = await getState(page)
    seq.push(s?.selectedId)
  }
  check('N 键连续跳转产生不同选中条目', new Set(seq).size >= 3, `seq=${seq.join(' → ')}`)
  const allRead = await page.evaluate((ids) => ids.every((id) => id && window.__rubbing.away.read[id]), seq)
  check('跳转过的新条被标记为已浏览', allRead)
  const jumpedCentered = await page.evaluate(() => {
    const id = window.__rubbing.reading.selectedId
    const card = document.querySelector(`[data-event-id="${CSS.escape(id)}"]`)
    const sc = document.querySelector('.feed-scroll')
    if (!card) return false
    const r = card.getBoundingClientRect()
    const sr = sc.getBoundingClientRect()
    const center = r.top + r.height / 2
    return Math.abs(center - (sr.top + sc.clientHeight / 2)) < sc.clientHeight * 0.35
  })
  check('跳转后目标卡片滚动到视口中部附近', jumpedCentered)
  await shot(page, '05-b-jump-new')

  // Shift+N 上一条
  const beforeShift = (await getState(page))?.selectedId
  await page.keyboard.down('Shift')
  await page.keyboard.press('N')
  await page.keyboard.up('Shift')
  await sleep(900)
  const afterShift = (await getState(page))?.selectedId
  check('Shift+N 可回跳上一条', afterShift !== beforeShift, `${beforeShift} → ${afterShift}`)

  // ---------- 4. 筛选 + 解除后回位 ----------
  const topBeforeFilter = await page.evaluate(() => document.querySelector('.feed-scroll').scrollTop)
  await clickByText(page, '.chip-proc', '扑墨上墨')
  await sleep(600)
  state = await getState(page)
  check('工序筛选生效（ink）', state?.processFilter === 'ink')
  const filteredCards = await page.$$eval('.ev-card', (els) => els.length)
  const filteredAllInk = await page.$$eval('.ev-card .proc-tag', (els) =>
    els.every((e) => e.textContent.includes('扑墨上墨')),
  )
  check('筛选后只剩扑墨工序卡片', filteredCards > 0 && filteredAllInk, `cards=${filteredCards}`)
  await shot(page, '06-filter-ink')

  await page.click('.clear-btn')
  await sleep(900)
  const topAfterClear = await page.evaluate(() => document.querySelector('.feed-scroll').scrollTop)
  const restoreDelta = Math.abs(topAfterClear - topBeforeFilter)
  check('清除筛选后回到进入筛选前的滚动位置（≤48px）', restoreDelta <= 48,
    `scrollTop ${Math.round(topBeforeFilter)} → ${Math.round(topAfterClear)}，Δ=${Math.round(restoreDelta)}`)
  state = await getState(page)
  check('筛选状态已重置', state?.processFilter === 'all' && state?.abnormalOnly === false)

  // ---------- 5. 空状态与 Esc 退回 ----------
  await page.evaluate(() => { window.__rubbing.reading.processFilter = '不存在的工序' })
  await sleep(500)
  const emptyShown = await page.$('.empty-state') !== null
  check('无匹配时显示清楚的空状态', emptyShown)
  await shot(page, '07-empty')
  await page.click('.empty-actions .btn-vermilion')
  await sleep(600)
  const emptyGone = await page.$('.empty-state') === null
  check('空状态按钮可清除筛选并退回', emptyGone)

  await page.evaluate(() => { window.__rubbing.reading.abnormalOnly = true })
  await sleep(400)
  await page.keyboard.press('Escape')
  await sleep(400)
  state = await getState(page)
  check('Esc 清除异常筛选', state?.abnormalOnly === false)

  // ---------- 6. 右侧更正动态可定位（当前为样例二，恰有 1 条更正） ----------
  const revItems = await page.$$('.rev-feed-item')
  check('右栏更正动态列表有内容', revItems.length >= 1, `items=${revItems.length}`)
  if (revItems.length > 0) {
    await page.click('.rev-feed-item:first-child')
    await sleep(1000)
    const expandedRev = await page.evaluate(() => {
      const sel = window.__rubbing.reading.selectedId
      const card = document.querySelector(`[data-event-id="${CSS.escape(sel)}"]`)
      return Boolean(card && card.querySelector('.rev-list'))
    })
    check('点击更正动态定位并展开原卡片', expandedRev)
  }
  await shot(page, '08-rail-correction-locate')

  // ---------- 7. 切回样例一 + 重放 ----------
  await clickByText(page, '.tab', '日常快流')
  await sleep(1500)
  state = await getState(page)
  check('切回样例一并自动播放', state?.scenarioId === 'steady' && state.status === 'running')
  const countA = state?.eventsLength ?? 0
  await page.click('.tb-btn[aria-label="重新回放"]')
  // 重放会立即清空；首批在 ~700ms 后才送达，先在重置窗口内确认归零
  await sleep(250)
  const justReset = await getState(page)
  check('重新回放立即重置事件流', (justReset?.eventsLength ?? -1) === 0, `after reset=${justReset?.eventsLength}`)
  await sleep(1400)
  state = await getState(page)
  check('重新回放后事件重新累积播放', (state?.eventsLength ?? 0) > 10 && state.status === 'running',
    `before=${countA} after=${state?.eventsLength} status=${state?.status}`)
  await shot(page, '09-a-replay')

  // ---------- 8. 快捷键帮助弹窗 ----------
  await page.keyboard.press('?')
  await sleep(300)
  const helpShown = await page.$('.modal') !== null
  check('? 打开快捷键说明', helpShown)
  await shot(page, '10-help')
  await page.keyboard.press('Escape')
  await sleep(300)
  const helpClosed = await page.$('.modal') === null
  check('Esc 关闭帮助弹窗', helpClosed)

  // 回到时间线顶部，检查课头横幅与时辰分隔
  await page.evaluate(() => {
    window.__rubbing.reading.following = false
    window.__rubbing.keeper.scrollToRatio(0)
  })
  await sleep(700)
  await shot(page, '11-a-top-banner')

  check('浏览器无未捕获页面错误', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300))
} catch (err) {
  check('浏览器脚本执行异常', false, String(err).slice(0, 500))
  await shot(page, '99-error').catch(() => {})
} finally {
  await browser.close()
}

const passed = results.filter((r) => r.ok).length
const failed = results.length - passed
console.log(`\n===== 浏览器验证：${passed}/${results.length} 通过，${failed} 失败 =====`)
process.exit(failed === 0 ? 0 : 1)
