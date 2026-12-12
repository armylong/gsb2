// 样例 3：缺译。s05/en 在数据中不存在，场景规则再强制 404（一直失败）。
// 验证：一种语言未到时明确提示且可重试；中文文本可滚动/标记；前场不受影响；重开恢复。
import { correlate } from '../lib/harness.mjs'
import { checkFohOperable } from './_foh.mjs'

const CASE_ID = 'missing-language'
const SCENE = 's05'
const LINE = 's05-l02'

export async function run(api) {
  const { page, base, trace, assert, sleep, network } = api
  trace.caseId = CASE_ID

  await page.goto(`${base}/rehearsal/`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__REH__?.getSnapshot().ready === true)

  await page.click(`[data-scene="${SCENE}"]`)
  await page.click('[data-mode="both"]')

  await page.waitForFunction(
    () => window.__REH__.getSnapshot().chunks['s05:en']?.status === 'missing',
    null,
    { timeout: 8000 },
  )
  const missSnap = await page.evaluate(() => window.__REH__.getSnapshot())
  assert('s05/en 被识别为未到达（404 missing）', missSnap.chunks['s05:en']?.statusCode === 404,
    `statusCode=${missSnap.chunks['s05:en']?.statusCode}`)
  await page.waitForSelector('[data-retry="s05:en"]', { timeout: 3000 })
  const missReq = network.records.filter((r) => r.sceneId === SCENE && r.lang === 'en')
  assert('请求对照中存在 s05/en 且状态 404', missReq.some((r) => r.status === 404),
    missReq.map((r) => `${r.path}:${r.status}`).join(', '))

  // 中文另一份文本照常可读、可定位、可标记
  await page.waitForSelector(`#reader .line-row[data-line-id="${LINE}"] [data-line-text]`, { timeout: 8000 })
  const zhText = await page.evaluate((id) => document.querySelector(`#reader [data-lang-cell="zh"] [data-line-text="${id}"]`)?.textContent ?? '', LINE)
  assert('英文缺稿时 s05 中文文本仍可操作', zhText.includes('苏晴') || zhText.length > 30, `zh长度=${zhText.length}`)
  await page.evaluate((id) => window.__REH__.placeLine(id, 200), LINE)
  await page.evaluate((id) => window.__REH__.setAnchor(id), LINE)
  const review = await page.evaluate((id) => window.__REH__.pinLine(id, 'zh'), LINE)
  assert('在缺稿场次仍可保存中文复核位置', review.sceneId === SCENE && review.lineId === LINE, JSON.stringify(review))
  trace.checkpoints.push({ phase: 'en-missing-zh-pinned', snapshot: await page.evaluate(() => window.__REH__.getSnapshot()) })
  await correlate(trace, page, network, 's05/en 404，中文 s05-l02 已标记', { scene: SCENE, lang: 'zh' })

  // 前场页不受缺稿影响（s05 是节目单中的真实场次）
  await checkFohOperable(api, { nextScene: 's04', pickScene: 's06' })
  await page.bringToFront()

  // 重试仍然 404（稿子确实不存在），界面保持可用而不是崩溃
  await page.click('[data-retry="s05:en"]')
  await sleep(900)
  const afterRetry = await page.evaluate(() => window.__REH__.getSnapshot())
  assert('重试后仍是未到达状态，错误态保持可理解', afterRetry.chunks['s05:en']?.status === 'missing',
    `status=${afterRetry.chunks['s05:en']?.status}`)
  assert('中文行在重试后仍在 DOM 中', (await page.locator(`#reader .line-row[data-line-id="${LINE}"]`).count()) === 1)
  await correlate(trace, page, network, '缺稿重试仍 404，中文阅读不中断', { scene: SCENE, lang: 'en' })

  // 重开恢复
  await page.goto(`${base}/rehearsal/`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(
    () => {
      const s = window.__REH__?.getSnapshot()
      return s?.storageReview?.sceneId === 's05' &&
        s.sceneId === 's05' && s.mode === 'zh' &&
        document.querySelector('#reader .line-row[data-pinned="true"][data-line-id="s05-l02"]')
    },
    null,
    { timeout: 10000 },
  )
  await sleep(250)
  const restored = await page.evaluate(() => window.__REH__.getSnapshot())
  assert('缺稿样例重开后恢复 s05 / zh / s05-l02',
    restored.sceneId === 's05' && restored.mode === 'zh' && restored.storageReview?.lineId === LINE,
    JSON.stringify(restored.storageReview))
  trace.checkpoints.push({ phase: 'reopen-restored', snapshot: restored })
  await correlate(trace, page, network, '重开后复核位置仍对应 s05/zh/s05-l02', { scene: SCENE, lang: 'zh' })
}
