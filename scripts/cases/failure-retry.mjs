// 样例 2：失败与重试。s04/en 第一次请求被注入 HTTP 500（仅前 1 次），重试成功。
// 验证：失败有可操作的重试态；同场中文与前场提示不受影响；重试到位锚行不跳；
// 换语言定位同一发言；复核位置重开恢复。
import { correlate } from '../lib/harness.mjs'
import { checkFohOperable } from './_foh.mjs'

const CASE_ID = 'failure-retry'
const SCENE = 's04'
const LINE = 's04-l03'

export async function run(api) {
  const { page, base, trace, assert, sleep, network } = api
  trace.caseId = CASE_ID

  await page.goto(`${base}/rehearsal/`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__REH__?.getSnapshot().ready === true)

  await page.click(`[data-scene="${SCENE}"]`)
  await page.waitForSelector(`[data-scene="${SCENE}"][aria-current="true"]`)
  await page.click('[data-mode="both"]')

  // 英文首次 500
  await page.waitForFunction(
    () => window.__REH__.getSnapshot().chunks['s04:en']?.status === 'error',
    null,
    { timeout: 8000 },
  )
  const failedSnap = await page.evaluate(() => window.__REH__.getSnapshot())
  assert('s04/en 首次请求被服务端判为 500', failedSnap.chunks['s04:en']?.statusCode === 500,
    `statusCode=${failedSnap.chunks['s04:en']?.statusCode}`)
  await page.waitForSelector('[data-retry="s04:en"]', { timeout: 3000 })
  const failReq = network.records.filter((r) => r.sceneId === SCENE && r.lang === 'en')
  assert('网络记录中能对照到失败的 s04/en 请求', failReq.some((r) => r.status === 500),
    failReq.map((r) => `${r.path}:${r.status}`).join(', '))

  // 中文另一份文本仍可操作
  await page.waitForSelector(`#reader .line-row[data-line-id="${LINE}"] [data-line-text]`, { timeout: 8000 })
  const zhText = await page.evaluate((id) => document.querySelector(`#reader [data-lang-cell="zh"] [data-line-text="${id}"]`)?.textContent ?? '', LINE)
  assert('英文失败时 s04 中文文本完整可读', zhText.length > 40, `zh长度=${zhText.length}`)
  await page.evaluate((id) => window.__REH__.placeLine(id, 200), LINE)
  await page.evaluate((id) => window.__REH__.setAnchor(id), LINE)
  await sleep(200)
  await page.evaluate((id) => window.__REH__.pinLine(id, 'zh'), LINE)
  trace.checkpoints.push({ phase: 'en-500-zh-operable', snapshot: await page.evaluate(() => window.__REH__.getSnapshot()) })
  await correlate(trace, page, network, 's04/en 500，中文行 s04-l03 仍在阅读并已标记', { scene: SCENE, lang: 'zh' })

  // 前场提示同时可操作（s04 正是提示牌的下一场）
  await checkFohOperable(api, { nextScene: 's04', pickScene: 's07' })
  await page.bringToFront()

  // 记录重试前锚行位置，点重试
  const rectBefore = await page.evaluate((id) => {
    const row = document.querySelector(`#reader .line-row[data-line-id="${id}"]`)
    const sc = document.querySelector('#reader-scroll').getBoundingClientRect()
    return row ? Math.round((row.getBoundingClientRect().top - sc.top) * 100) / 100 : null
  }, LINE)
  await page.click('[data-retry="s04:en"]')

  // 第二次请求成功（服务端 failTimes=1）
  await page.waitForFunction(
    (id) => {
      const s = window.__REH__.getSnapshot()
      return s.chunks['s04:en']?.status === 'ready' &&
        Boolean(document.querySelector(`#reader [data-lang-cell="en"] [data-line-text="${id}"]`))
    },
    LINE,
    { timeout: 10000 },
  )
  await sleep(500)
  const okSnap = await page.evaluate(() => window.__REH__.getSnapshot())
  const enReqs = network.records.filter((r) => r.sceneId === SCENE && r.lang === 'en')
  assert('重试后 s04/en 请求成功（共两次：500→200）',
    okSnap.chunks['s04:en']?.lineCount === 8 && enReqs.length >= 2 && enReqs.some((r) => r.status === 200),
    enReqs.map((r) => `${r.status}`).join('→'))
  assert('重试成功后重试按钮消失', (await page.locator('[data-retry="s04:en"]').count()) === 0)

  const rectAfter = okSnap.currentRowRect?.relativeTop ?? null
  const drift = rectBefore != null && rectAfter != null ? Math.abs(rectAfter - rectBefore) : null
  const comp = okSnap.metrics.compensations.filter((c) => c.lineId === LINE).at(-1)
  trace.measurements = { rectBefore, rectAfter, directDriftPx: drift, compensation: comp ?? null }
  assert('失败→重试内容到位后当前行位置偏差 ≤3px', drift != null && drift <= 3,
    `before=${rectBefore} after=${rectAfter} Δ=${drift}`)
  assert('重试提交的锚定补偿残差 ≤3px', comp?.residualPx != null && comp.residualPx <= 3,
    comp ? `residual=${comp.residualPx}px` : '无补偿记录')
  await correlate(trace, page, network, '重试成功，英文到位，锚行仍为 s04-l03', { scene: SCENE, lang: 'en' })

  // 切英文单语，定位同一行
  await page.click('[data-mode="en"]')
  await page.waitForSelector(`#reader[data-reader-mode="en"] .line-row[data-line-id="${LINE}"] [data-line-text]`, { timeout: 8000 })
  await sleep(250)
  const enSnap = await page.evaluate(() => window.__REH__.getSnapshot())
  assert('重试后切 English 仍定位 s04-l03', enSnap.anchorLineId === LINE, `anchor=${enSnap.anchorLineId}`)
  await correlate(trace, page, network, '重试后换语言定位同一发言', { scene: SCENE, lang: 'en' })

  // 重开恢复
  await page.goto(`${base}/rehearsal/`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(
    () => {
      const s = window.__REH__?.getSnapshot()
      return s?.storageReview?.sceneId === 's04' && s.mode === 'zh' &&
        document.querySelector('#reader .line-row[data-pinned="true"][data-line-id="s04-l03"]')
    },
    null,
    { timeout: 10000 },
  )
  await sleep(250)
  const restored = await page.evaluate(() => window.__REH__.getSnapshot())
  assert('失败样例重开后恢复 s04 / zh / s04-l03',
    restored.sceneId === 's04' && restored.mode === 'zh' && restored.storageReview?.lineId === LINE,
    JSON.stringify(restored.storageReview))
  trace.checkpoints.push({ phase: 'reopen-restored', snapshot: restored })
  await correlate(trace, page, network, '关闭再打开：复核位置仍对应 s04/zh/s04-l03', { scene: SCENE, lang: 'zh' })
}
