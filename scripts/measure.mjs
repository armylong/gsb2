// 用真实 Chrome 在相同视口 + 慢网下，对比处理前（?fix=0）与处理后（?fix=1）：
// 字体请求、文字出现时间、公告元素（标题/发布时间/按钮）分阶段的实际位移，
// 并单独验证"快速来回切换时晚到的中文字体不改当前公告"。
// 运行前先启动 dev server：npm run dev，然后 npm run measure
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const BASE = process.env.BASE_URL || 'http://localhost:5173'
const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'measurements')

// 相同条件：手机视口 + 慢网（约 Slow 3G），两跑一致
const VIEWPORT = { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
const NETWORK = { latency: 400, downloadThroughput: 50 * 1024, uploadThroughput: 20 * 1024 }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(page, fn, timeout = 45000, label = 'condition') {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await page.evaluate(fn)) return true
    await sleep(200)
  }
  throw new Error(`timeout waiting for ${label}`)
}

async function newThrottledPage(browser) {
  const page = await browser.newPage()
  await page.setViewport(VIEWPORT)
  const cdp = await page.createCDPSession()
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', { offline: false, ...NETWORK })
  return page
}

function watchRequests(page, requests) {
  page.on('requestfinished', (req) => {
    const url = req.url()
    if (url.includes('/fonts/') || url.includes('notice-')) {
      const res = req.response()
      requests.push({
        url: url.replace(BASE, ''),
        type: req.resourceType(),
        fromCache: res ? res.fromCache() : null,
      })
    }
  })
}

const snapshot = (page) => page.evaluate(() => window.__noticeMetrics.snapshot())
const mark = (page, name) => page.evaluate((n) => window.__noticeMetrics.mark(n), name)

// 时间线在 [t0, t1] 窗口内的最大垂直位移（含窗口前最后一个采样作基线）
function phaseShift(timeline, t0, t1) {
  const before = timeline.filter((p) => p.t < t0)
  const ys = timeline.filter((p) => p.t >= t0 && p.t <= t1).map((p) => p.y)
  if (before.length) ys.unshift(before[before.length - 1].y)
  return ys.length > 1 ? Math.round((Math.max(...ys) - Math.min(...ys)) * 10) / 10 : 0
}

// 字体换上瞬间（swapT 前后 600ms 窗口）元素的垂直跳动
function shiftAt(timeline, swapT, windowMs = 600) {
  const before = timeline.filter((p) => p.t <= swapT)
  const after = timeline.filter((p) => p.t > swapT && p.t <= swapT + windowMs)
  if (!before.length || !after.length) return 0
  return Math.round((after[0].y - before[before.length - 1].y) * 10) / 10
}

async function run(fix) {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-first-run', '--hide-scrollbars'],
  })
  const page = await newThrottledPage(browser)
  const requests = []
  watchRequests(page, requests)

  await page.goto(`${BASE}/?fix=${fix}`, { waitUntil: 'load', timeout: 60000 })

  // 阶段一：首次访问，等英文标题字体换上（慢网 + 服务端字体延迟下明显晚于 FCP）
  await waitFor(
    page,
    () => window.__noticeMetrics?.snapshot().fontSwaps.some((s) => s.family === 'NoticeEn'),
    45000,
    'NoticeEn font swap'
  )
  await sleep(800)
  await mark(page, 'en-ready')

  // 阶段二：切到中文，首次加载中文样式与字体
  await page.evaluate(() => window.__switchLocale('zh'))
  await waitFor(
    page,
    () => window.__noticeMetrics.snapshot().fontSwaps.some((s) => s.family === 'NoticeZh'),
    45000,
    'NoticeZh font swap'
  )
  await sleep(800)
  await mark(page, 'zh-ready')

  // 阶段三：回切英文再切回中文，验证不重复请求
  await page.evaluate(() => window.__switchLocale('en'))
  await sleep(1500)
  await page.evaluate(() => window.__switchLocale('zh'))
  await sleep(1500)
  await mark(page, 'zh-again')

  const snap = await snapshot(page)
  const result = {
    meta: {
      fix,
      url: `${BASE}/?fix=${fix}`,
      viewport: VIEWPORT,
      network: NETWORK,
      chrome: await browser.version(),
      recordedAt: new Date().toISOString(),
    },
    requests,
    snapshot: snap,
  }
  await browser.close()
  return result
}

// 竞态验证：切中文后立刻切回英文，中文 CSS/字体晚到，
// 不得把当前（英文）公告的样式或高度改回去
async function runRace() {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-first-run', '--hide-scrollbars'],
  })
  const page = await newThrottledPage(browser)
  const requests = []
  watchRequests(page, requests)

  await page.goto(`${BASE}/?fix=1`, { waitUntil: 'load', timeout: 60000 })
  await waitFor(
    page,
    () => window.__noticeMetrics?.snapshot().fontSwaps.some((s) => s.family === 'NoticeEn'),
    45000,
    'NoticeEn font swap'
  )
  await sleep(800)
  // 切到中文，等中文 CSS 生效、字体请求已发出（但字体还没下载完）
  await page.evaluate(() => window.__switchLocale('zh'))
  await waitFor(
    page,
    () => document.documentElement.dataset.locale === 'zh',
    30000,
    'zh css applied'
  )
  // 等中文字体请求真正发出（字体还在下载中）
  {
    const start = Date.now()
    while (!requests.some((q) => q.url.includes('notice-zh.woff2'))) {
      if (Date.now() - start > 30000) throw new Error('timeout waiting for zh font request')
      await sleep(100)
    }
  }
  // 字体还在路上就切回英文
  await page.evaluate(() => window.__switchLocale('en'))
  await sleep(500) // 等英文公告重排稳定，之后的位移只能来自晚到的中文字体
  await mark(page, 'race-start')
  // 等"上一次"的中文字体晚到
  await waitFor(
    page,
    () => window.__noticeMetrics.snapshot().fontSwaps.some((s) => s.family === 'NoticeZh'),
    45000,
    'late NoticeZh font arrival'
  )
  await sleep(1200)
  await mark(page, 'race-end')

  const snap = await snapshot(page)
  const t0 = snap.marks.find((m) => m.name === 'race-start').t
  const t1 = snap.marks.find((m) => m.name === 'race-end').t
  const result = {
    meta: {
      url: `${BASE}/?fix=1`,
      viewport: VIEWPORT,
      network: NETWORK,
      chrome: await browser.version(),
      recordedAt: new Date().toISOString(),
    },
    localeAfterLateFont: snap.locale,
    localeUnchanged: snap.locale === 'en',
    shiftDuringLateArrivalPx: {
      time: phaseShift(snap.positions['notice-time'].timeline, t0, t1),
      cta: phaseShift(snap.positions['notice-cta'].timeline, t0, t1),
    },
    requests,
    snapshot: snap,
  }
  await browser.close()
  return result
}

function summarize(r) {
  const s = r.snapshot
  const marks = Object.fromEntries(s.marks.map((m) => [m.name, m.t]))
  const fcp = s.paints.find((p) => p.name === 'first-contentful-paint')
  const fontCount = {}
  for (const q of r.requests.filter((q) => q.type === 'font')) {
    fontCount[q.url] = (fontCount[q.url] || 0) + 1
  }
  const enSwap = s.fontSwaps.find((x) => x.family === 'NoticeEn')?.t ?? null
  const zhSwap = s.fontSwaps.find((x) => x.family === 'NoticeZh')?.t ?? null
  return {
    fix: r.meta.fix,
    fcpMs: fcp ? fcp.t : null,
    enSwapMs: enSwap,
    zhSwapMs: zhSwap,
    clsTotal: s.cls,
    // 字体换上瞬间，时间/按钮被顶下去多少（正数=向下挪）
    shiftAtEnSwapPx: {
      time: enSwap ? shiftAt(s.positions['notice-time'].timeline, enSwap) : 0,
      cta: enSwap ? shiftAt(s.positions['notice-cta'].timeline, enSwap) : 0,
    },
    shiftAtZhSwapPx: {
      time: zhSwap ? shiftAt(s.positions['notice-time'].timeline, zhSwap) : 0,
      cta: zhSwap ? shiftAt(s.positions['notice-cta'].timeline, zhSwap) : 0,
    },
    // 首次访问阶段：字体换上把下面的时间/按钮顶下去多少
    initialShiftPx: {
      time: phaseShift(s.positions['notice-time'].timeline, 0, marks['en-ready']),
      cta: phaseShift(s.positions['notice-cta'].timeline, 0, marks['en-ready']),
    },
    // 切中文阶段：中文字体换上造成的位移（含文本变化，两种模式相同内容，可对比）
    zhPhaseShiftPx: {
      time: phaseShift(s.positions['notice-time'].timeline, marks['en-ready'], marks['zh-ready']),
      cta: phaseShift(s.positions['notice-cta'].timeline, marks['en-ready'], marks['zh-ready']),
    },
    fontRequestCount: fontCount,
    layoutShiftSources: [
      ...new Set(
        s.layoutShifts
          .filter((e) => e.t <= (marks['en-ready'] ?? 0))
          .flatMap((e) => e.sources.map((src) => src.selector))
          .filter(Boolean)
      ),
    ],
    selectors: Object.fromEntries(Object.entries(s.positions).map(([k, v]) => [k, v.selector])),
  }
}

fs.mkdirSync(OUT_DIR, { recursive: true })

const results = []
for (const fix of ['0', '1']) {
  console.log(`--- running fix=${fix} ---`)
  const r = await run(fix)
  results.push(r)
  fs.writeFileSync(path.join(OUT_DIR, `fix-${fix}.json`), JSON.stringify(r, null, 2))
  console.log(`fix=${fix} done -> measurements/fix-${fix}.json`)
}

console.log('--- running race check ---')
const race = await runRace()
fs.writeFileSync(path.join(OUT_DIR, 'race.json'), JSON.stringify(race, null, 2))
console.log(`race done -> measurements/race.json (locale unchanged: ${race.localeUnchanged})`)

const summaries = results.map(summarize)
fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify({ runs: summaries, race: {
  localeUnchanged: race.localeUnchanged,
  localeAfterLateFont: race.localeAfterLateFont,
  shiftDuringLateArrivalPx: race.shiftDuringLateArrivalPx,
} }, null, 2))

const [a, b] = summaries
const allFonts = [...new Set([...Object.keys(a.fontRequestCount), ...Object.keys(b.fontRequestCount)])]
const md = `# 公告字体位移测量报告

- 视口: ${VIEWPORT.width}×${VIEWPORT.height} @${VIEWPORT.deviceScaleFactor}x（两跑一致）
- 网络: 延迟 ${NETWORK.latency}ms, 下行 ${NETWORK.downloadThroughput / 1024}KB/s, 上行 ${NETWORK.uploadThroughput / 1024}KB/s（两跑一致；dev server 另对 /fonts/* 加固定延迟，见 vite.config.js）
- Chrome: ${results[0].meta.chrome}
- 时间: ${results[0].meta.recordedAt}

## 首次访问（英文入口，慢网，字体被拖慢）

| 指标 | 处理前 fix=0 | 处理后 fix=1 |
|---|---|---|
| 正文可读（FCP） | ${a.fcpMs}ms | ${b.fcpMs}ms |
| 标题字体换上 | ${a.enSwapMs}ms | ${b.enSwapMs}ms |
| 字体换上瞬间：发布时间挪动 | ${a.shiftAtEnSwapPx.time}px | ${b.shiftAtEnSwapPx.time}px |
| 字体换上瞬间：按钮挪动 | ${a.shiftAtEnSwapPx.cta}px | ${b.shiftAtEnSwapPx.cta}px |

## 切换到中文（首次取中文样式与字体）

| 指标 | 处理前 fix=0 | 处理后 fix=1 |
|---|---|---|
| 中文字体换上 | ${a.zhSwapMs}ms | ${b.zhSwapMs}ms |
| 字体换上瞬间：发布时间挪动 | ${a.shiftAtZhSwapPx.time}px | ${b.shiftAtZhSwapPx.time}px |
| 字体换上瞬间：按钮挪动 | ${a.shiftAtZhSwapPx.cta}px | ${b.shiftAtZhSwapPx.cta}px |
| 全程 CLS | ${a.clsTotal} | ${b.clsTotal} |

## 字体请求次数（含回切，不应重复请求）

| 字体 | 处理前 fix=0 | 处理后 fix=1 |
|---|---|---|
${allFonts.map((u) => `| ${u} | ${a.fontRequestCount[u] ?? 0} | ${b.fontRequestCount[u] ?? 0} |`).join('\n')}

## 竞态验证（切中文立刻切回英文，中文字体晚到）

- 晚到后当前语言仍是英文: ${race.localeUnchanged ? '是' : '否（data-locale=' + race.localeAfterLateFont + '）'}
- 晚到窗口内发布时间位移: ${race.shiftDuringLateArrivalPx.time}px，按钮位移: ${race.shiftDuringLateArrivalPx.cta}px

## 位移来源元素（首次访问阶段，可定位到公告元素）

- 处理前: ${a.layoutShiftSources.join(' ; ') || '无'}
- 处理后: ${b.layoutShiftSources.join(' ; ') || '无'}

公告元素选择器: ${Object.values(a.selectors).join(' ; ')}

详细数据见 fix-0.json / fix-1.json / race.json（含每个公告元素的 y 坐标时间线与阶段打点）。
`
fs.writeFileSync(path.join(OUT_DIR, 'report.md'), md)
console.log('\n' + md)
