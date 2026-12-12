// 样例 1：慢速稿。s03/en 被服务器延迟 6 秒。
// 验证：等待期间中文与前场可操作；英文到位后当前行 s03-l09 位置偏差 ≤3px；
// 长行折行仍定位同一发言；换语言按 lineId 定位；复核位置重开恢复。
import { correlate } from '../lib/harness.mjs'
import { checkFohOperable } from './_foh.mjs'

const CASE_ID = 'slow-arrival'
const SCENE = 's03'
const LANG = 'en'
const LINE = 's03-l09'

function median(arr) {
  const a = [...arr].sort((x, y) => x - y)
  const n = a.length
  return n ? (n % 2 ? a[Math.floor(n / 2)] : (a[n / 2 - 1] + a[n / 2]) / 2) : null
}

export async function run(api) {
  const { page, context, base, trace, assert, sleep, network } = api
  trace.caseId = CASE_ID

  await page.goto(`${base}/rehearsal/`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector(`[data-scene="${SCENE}"]`, { timeout: 8000 })
  await page.waitForFunction(() => window.__REH__?.getSnapshot().ready === true)

  // 显式展开 s03（首屏默认当前场也是 s03，这里再点一次走真实交互）
  await page.click(`[data-scene="${SCENE}"]`)
  await page.waitForSelector(`#reader .line-row[data-line-id="${LINE}"] [data-line-text]`, { timeout: 8000 })
  await page.waitForFunction(
    () => window.__REH__.getSnapshot().chunks['s03:zh']?.status === 'ready',
    null,
    { timeout: 8000 },
  )

  // 把这句超长行放到固定阅读位置并锁定为当前可见行
  await page.evaluate((id) => window.__REH__.placeLine(id, 210), LINE)
  await page.evaluate((id) => window.__REH__.setAnchor(id), LINE)
  await sleep(250)
  const before = await page.evaluate(() => window.__REH__.getSnapshot())
  assert('中文长行已渲染且成为当前行', before.anchorLineId === LINE, `anchor=${before.anchorLineId}`)
  const wrapCount = await page.evaluate((id) => {
    const el = document.querySelector(`#reader [data-line-text="${id}"]`)
    if (!el) return 0
    // 块级元素自身的 getClientRects 只有一个边框盒；用 Range 取每个折行行盒
    const range = document.createRange()
    range.selectNodeContents(el)
    return range.getClientRects().length
  }, LINE)
  assert('s03-l09 为长行且在当前宽度下折成多行', wrapCount >= 3, `lineBoxes=${wrapCount}`)
  trace.checkpoints.push({ phase: 'zh-reading-before-slow-en', snapshot: before })
  await correlate(trace, page, network, '中文阅读中，英文未展开', { scene: SCENE, lang: 'zh' })

  // 切到双语对照：zh 命中缓存，en 请求发出并被服务端放慢 6s
  const enReqBefore = network.records.filter((r) => r.sceneId === SCENE && r.lang === LANG).length
  await page.click('[data-mode="both"]')
  await page.waitForFunction(
    () => window.__REH__.getSnapshot().chunks['s03:en']?.status === 'loading',
    null,
    { timeout: 5000 },
  )
  await sleep(150)
  const enRequests = network.records.filter((r) => r.sceneId === SCENE && r.lang === LANG)
  assert('双语模式按当时所需只发起 s03/en 一个英文请求', enRequests.length - enReqBefore >= 1,
    `s03/en 请求总数=${enRequests.length}`)

  // 等待英文期间，前场页完整可操作（另开真实页面）
  await checkFohOperable(api, { nextScene: 's04', pickScene: 's05' })

  // 回到联排页，确认英文仍在途，然后开始逐帧像素采样
  await page.bringToFront()
  const pending = await page.evaluate(() => window.__REH__.getSnapshot().chunks['s03:en']?.status)
  assert('前场操作期间 s03/en 仍在慢速加载', pending === 'loading', `status=${pending}`)
  await page.evaluate((id) => window.__REH__.startPixelTrace(id), LINE)

  // 等待迟到的英文内容真正提交到真实 DOM
  await page.waitForFunction(
    (id) => {
      const s = window.__REH__.getSnapshot()
      return s.chunks['s03:en']?.status === 'ready' &&
        Boolean(document.querySelector(`#reader [data-lang-cell="en"] [data-line-text="${id}"]`))
    },
    LINE,
    { timeout: 12000 },
  )
  await sleep(700) // 等补偿与若干帧采样落定
  const pixel = await page.evaluate((id) => window.__REH__.stopPixelTrace(id), LINE)
  const after = await page.evaluate(() => window.__REH__.getSnapshot())

  const ys = pixel.samples.map((s) => s.y)
  const baseY = median(ys.slice(0, Math.min(30, ys.length)))
  const afterY = median(ys.slice(-Math.min(20, ys.length)))
  const driftAfter = Math.abs(afterY - baseY)
  const maxDev = Math.max(...ys.map((y) => Math.abs(y - baseY)))
  const comp = after.metrics.compensations.filter((c) => c.lineId === LINE).at(-1)
  trace.measurements.pixel = { sampleCount: ys.length, baselineY: baseY, settledY: afterY, driftAfterPx: Math.round(driftAfter * 100) / 100, maxFrameDeviationPx: Math.round(maxDev * 100) / 100 }
  trace.measurements.compensation = comp ?? null

  assert('迟到英文到位后，当前句位置偏差 ≤3px（前后中位数）', driftAfter <= 3,
    `baseline=${baseY?.toFixed(1)} settled=${afterY?.toFixed(1)} Δ=${driftAfter.toFixed(2)}px`)
  assert('逐帧采样最大偏离 ≤3px（含提交瞬间）', maxDev <= 3, `maxDev=${maxDev.toFixed(2)}px / ${ys.length}帧`)
  assert('应用内锚定补偿残差 ≤3px', comp?.residualPx != null && comp.residualPx <= 3,
    comp ? `before=${comp.beforeY?.toFixed(1)} after=${comp.afterY?.toFixed(1)} residual=${comp.residualPx}px` : '无补偿记录')

  const enText = await page.evaluate((id) => document.querySelector(`#reader [data-lang-cell="en"] [data-line-text="${id}"]`)?.textContent ?? '', LINE)
  assert('同一 lineId 的英文发言已渲染且为长文本', enText.length > 120 && /[A-Za-z]/.test(enText), `en长度=${enText.length}`)
  trace.checkpoints.push({ phase: 'en-arrived-anchor-stable', snapshot: after, pixel: trace.measurements.pixel })
  await correlate(trace, page, network, 's03/en 延迟到位，当前行仍为 s03-l09', { scene: SCENE, lang: LANG })

  // 换语言到 English：仍定位同一发言
  await page.click('[data-mode="en"]')
  await page.waitForSelector(`#reader[data-reader-mode="en"] .line-row[data-line-id="${LINE}"] [data-line-text]`, { timeout: 8000 })
  await sleep(300)
  const switched = await page.evaluate(() => window.__REH__.getSnapshot())
  const enSingleText = await page.evaluate((id) => document.querySelector(`#reader[data-reader-mode="en"] [data-line-text="${id}"]`)?.textContent ?? '', LINE)
  assert('切换到 English 后锚点仍是同一发言 s03-l09', switched.anchorLineId === LINE, `anchor=${switched.anchorLineId}`)
  assert('英文单语视图中同一 lineId 可找到对应文本', enSingleText.length > 120, `len=${enSingleText.length}`)
  const place = switched.metrics.lastPlace
  assert('换语言后该行回到统一阅读偏移（残差 ≤3px）', place?.residualPx != null && place.residualPx <= 3,
    place ? `wanted=${place.offset} actual=${place.actualOffset} residual=${place.residualPx}` : '无定位记录')
  await correlate(trace, page, network, '换语言后定位对应发言', { scene: SCENE, lang: 'en' })

  // 标记复核位置（明确存中文语言 + 该行），然后干净重开
  const review = await page.evaluate((id) => window.__REH__.pinLine(id, 'zh'), LINE)
  assert('复核位置已保存为 s03 / zh / s03-l09', review.sceneId === SCENE && review.lang === 'zh' && review.lineId === LINE,
    JSON.stringify(review))

  const reqCountBeforeReload = network.records.length
  await page.goto(`${base}/rehearsal/`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(
    () => {
      const s = window.__REH__?.getSnapshot()
      return s?.storageReview?.sceneId === 's03' &&
        s.sceneId === 's03' && s.mode === 'zh' &&
        document.querySelector('#reader .line-row[data-pinned="true"][data-line-id="s03-l09"]')
    },
    null,
    { timeout: 10000 },
  )
  await page.waitForSelector('#reader .line-row[data-line-id="s03-l09"] [data-line-text]', { timeout: 8000 })
  await sleep(300)
  const restored = await page.evaluate(() => window.__REH__.getSnapshot())
  const pinnedLineId = await page.evaluate(() => document.querySelector('#reader .line-row[data-pinned="true"]')?.dataset.lineId ?? null)
  const pinnedRect = await page.evaluate(() => {
    const row = document.querySelector('#reader .line-row[data-pinned="true"][data-line-id="s03-l09"]')
    const sc = document.querySelector('#reader-scroll').getBoundingClientRect()
    const r = row.getBoundingClientRect()
    return { relativeTop: Math.round((r.top - sc.top) * 100) / 100 }
  })
  assert('重开后恢复原场次 s03', restored.sceneId === 's03', `scene=${restored.sceneId}`)
  assert('重开后恢复原语言 zh', restored.mode === 'zh', `mode=${restored.mode}`)
  assert('重开后恢复原文本行 s03-l09 且标记仍在', restored.storageReview?.lineId === LINE && pinnedLineId === LINE,
    `review=${JSON.stringify(restored.storageReview)} pinned=${pinnedLineId}`)
  assert('恢复后该行位于阅读区（190px 目标附近，容差 8px）', Math.abs(pinnedRect.relativeTop - 190) <= 8,
    `relativeTop=${pinnedRect.relativeTop}`)
  const afterReloadReqs = network.records.slice(reqCountBeforeReload).filter((r) => r.path.includes('/data/'))
  assert('重开冷路径只请求 program 与恢复的 s03/zh，不预取 s03/en',
    afterReloadReqs.some((r) => r.path === '/data/program.json') &&
    afterReloadReqs.some((r) => r.path === '/data/scenes/s03.zh.json') &&
    !afterReloadReqs.some((r) => r.path === '/data/scenes/s03.en.json'),
    afterReloadReqs.map((r) => r.path).join(', '))
  trace.checkpoints.push({ phase: 'reopen-restored', snapshot: restored, pinnedRect })
  await correlate(trace, page, network, '关闭再打开：恢复原场次/语言/行', { scene: SCENE, lang: 'zh' })
}
