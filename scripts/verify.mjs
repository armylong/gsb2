// 一键复核：npm run verify
//   1) 生产构建 + 数据行 id 跨语言对齐静态检查
//   2) 真实 Chrome CDP 测量前场冷开脚本+字体实际传输（≤110KiB）
//   3) 前场页独立可用、不请求注释 chunk
//   4) 联排按场次/语言懒加载、换语言定位同一行、复核位置重开恢复
//   5) 对抗竞态：慢响应落在切场之后绝不上屏；失败重试
//   6) 执行全部可重放样例并汇总 samples/traces 断言
// 报告：logs/verify-report.txt 与 reports/verify-result.json
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { root, startServer, launchBrowser, attachNetwork, sleep } from './lib/harness.mjs'
import { measureFohBudget } from './budget.mjs'

const lines = []
const results = []
function say(s = '') { console.log(s); lines.push(s) }
function check(name, pass, detail = '') {
  results.push({ name, pass: Boolean(pass), detail: String(detail ?? '') })
  say(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  return Boolean(pass)
}

const reportFile = path.join(root, 'logs', 'verify-report.txt')
const resultFile = path.join(root, 'reports', 'verify-result.json')
fs.mkdirSync(path.dirname(reportFile), { recursive: true })

let server = null
let browser = null
let exitCode = 0

try {
  /* ---------- 0. 构建 ---------- */
  say('== 0. 生产构建 ==')
  const build = spawnSync(process.execPath, ['build.mjs'], { cwd: root, encoding: 'utf8' })
  process.stdout.write(build.stdout ?? '')
  if (build.status !== 0) {
    process.stderr.write(build.stderr ?? '')
    throw new Error('构建失败')
  }
  check('构建产出 dist/foh 与 dist/rehearsal 两个入口',
    fs.existsSync(path.join(root, 'dist', 'foh', 'index.html')) &&
    fs.existsSync(path.join(root, 'dist', 'rehearsal', 'index.html')))

  /* ---------- 0b. 数据一致性 ---------- */
  const program = JSON.parse(fs.readFileSync(path.join(root, 'src', 'data', 'program.json'), 'utf8'))
  let alignOk = true
  const alignDetails = []
  for (const s of program.scenes) {
    if (!s.langs.includes('en')) continue
    const zh = JSON.parse(fs.readFileSync(path.join(root, 'src', 'data', 'scenes', `${s.id}.zh.json`), 'utf8'))
    const en = JSON.parse(fs.readFileSync(path.join(root, 'src', 'data', 'scenes', `${s.id}.en.json`), 'utf8'))
    const zIds = zh.lines.map((l) => l.id).join(',')
    const eIds = en.lines.map((l) => l.id).join(',')
    if (zIds !== eIds) { alignOk = false; alignDetails.push(`${s.id} id 不一致`) }
  }
  check('所有双语场次 zh/en 行 id 集合与顺序完全一致', alignOk, alignDetails.join('；') || `${program.scenes.filter((s) => s.langs.includes('en')).length} 个双语场次对齐`)
  check('节目单 cue 指向的场次存在', program.scenes.some((s) => s.id === program.cue.currentSceneId) &&
    program.scenes.some((s) => s.id === program.cue.nextSceneId),
    `current=${program.cue.currentSceneId} next=${program.cue.nextSceneId}`)

  server = await startServer({ scenario: 'normal' })
  browser = await launchBrowser()

  /* ---------- 1. 预算 ---------- */
  say('\n== 1. 前场冷开传输预算（真实 Chrome CDP） ==')
  const budget = await measureFohBudget({ base: server.base, browser })
  check(`首屏脚本+字体实际传输 ≤ 110 KiB（实测 ${budget.scriptFontKib} KiB；字体 ${budget.fontWireBytes}B）`,
    budget.pass,
    `Script=${(budget.scriptWireBytes / 1024).toFixed(2)}KiB Font=${budget.fontWireBytes}B CDP合计=${budget.scriptFontKib}KiB`)

  /* ---------- 2. 前场页独立可用 ---------- */
  say('\n== 2. 前场页（只读） ==')
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
    const net = attachNetwork(ctx)
    const page = await ctx.newPage()
    await page.goto(`${server.base}/foh/`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-foh-next="s04"]', { timeout: 8000 })
    await page.waitForFunction(() => window.__FOH__?.getState?.().ready)
    await sleep(300)
    const fohState = await page.evaluate(() => window.__FOH__.getState())
    check('提示牌默认展示下一场 s04 且有提示文案', fohState.nextSceneId === 's04', `next=${fohState.nextSceneId}`)
    check('前场冷开只请求 program.json，无任何 scenes chunk',
      net.records.filter((r) => r.path.startsWith('/data/')).every((r) => r.path === '/data/program.json') &&
      !net.records.some((r) => r.path.includes('/data/scenes/')),
      net.records.filter((r) => r.path.startsWith('/data')).map((r) => r.path).join(', '))

    await page.click('[data-foh-view="program"]')
    await page.waitForSelector('.scene-item')
    const sceneCount = await page.locator('.scene-item').count()
    check('长节目单列出全部 8 个场次', sceneCount === program.scenes.length, `count=${sceneCount}`)
    await page.click('[data-foh-scene="s07"]')
    await page.waitForSelector('#scene-detail [data-cue-field="headline"]')
    const detail = await page.evaluate(() => document.querySelector('#scene-detail [data-cue-field="headline"]')?.textContent?.trim() ?? '')
    check('长节目单中点选 s07 显示该场提示', detail.length > 10 && detail.includes('合唱'), detail.slice(0, 40))
    await ctx.close()
  }

  /* ---------- 3. 联排：懒加载 / 身份 / 持久化 ---------- */
  say('\n== 3. 联排视图：按需加载、跨语言定位、复核恢复 ==')
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
    const net = attachNetwork(ctx)
    const page = await ctx.newPage()
    await page.goto(`${server.base}/rehearsal/`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.__REH__?.getSnapshot().ready)
    await page.waitForSelector('#reader .line-row[data-line-id="s03-l01"]')
    await sleep(200)

    const bootReqs = net.records.filter((r) => r.path.startsWith('/data/scenes/')).map((r) => r.path)
    check('打开联排页只加载默认当前场 s03 的中文 chunk（不整套下载）',
      bootReqs.length === 1 && bootReqs[0] === '/data/scenes/s03.zh.json', bootReqs.join(', '))

    await page.click('[data-scene="s01"]')
    await page.waitForSelector('#reader[data-reader-scene="s01"] .line-row[data-line-id="s01-l08"]')
    await sleep(200)
    const s01zh = net.records.filter((r) => r.path === '/data/scenes/s01.zh.json')
    check('切到 s01 时按当时场次+中文发起请求', s01zh.length >= 1, `s01/zh 请求=${s01zh.length}`)
    check('中文模式下不预取 s01/en', !net.records.some((r) => r.path === '/data/scenes/s01.en.json'))

    await page.click('[data-mode="en"]')
    await page.waitForSelector('#reader[data-reader-mode="en"] .line-row[data-line-id="s01-l08"] [data-line-text]')
    await sleep(200)
    check('切 English 才请求 s01/en', net.records.some((r) => r.path === '/data/scenes/s01.en.json'))

    // 跨语言定位同一发言
    await page.click('[data-scene="s03"]')
    await page.waitForSelector('#reader .line-row[data-line-id="s03-l05"] [data-line-text]')
    await page.evaluate(() => window.__REH__.placeLine('s03-l05', 200))
    await page.evaluate(() => window.__REH__.setAnchor('s03-l05'))
    await page.click('[data-mode="en"]')
    await page.waitForSelector('#reader[data-reader-mode="en"] .line-row[data-line-id="s03-l05"] [data-line-text]')
    await sleep(300)
    const idAfterLang = await page.evaluate(() => window.__REH__.getSnapshot().anchorLineId)
    const enFound = await page.evaluate(() => Boolean(document.querySelector('#reader[data-reader-mode="en"] [data-line-text="s03-l05"]')))
    check('换语言后锚点仍是同一发言 s03-l05', idAfterLang === 's03-l05' && enFound, `anchor=${idAfterLang} enFound=${enFound}`)

    // 标记复核位置并重开
    await page.evaluate(() => window.__REH__.pinLine('s03-l05', 'en'))
    await page.goto(`${server.base}/rehearsal/`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => {
      const s = window.__REH__?.getSnapshot()
      return s?.storageReview?.lineId === 's03-l05' && s.mode === 'en' &&
        document.querySelector('#reader .line-row[data-pinned="true"][data-line-id="s03-l05"]')
    }, null, { timeout: 10000 })
    await sleep(300)
    const restored = await page.evaluate(() => window.__REH__.getSnapshot())
    check('重开恢复原场次 s03 / 语言 en / 行 s03-l05',
      restored.sceneId === 's03' && restored.mode === 'en' && restored.storageReview.lang === 'en' &&
      restored.storageReview.lineId === 's03-l05',
      JSON.stringify(restored.storageReview))
    await ctx.close()
  }

  /* ---------- 4. 对抗竞态：慢响应落在切场之后 ---------- */
  say('\n== 4. 竞态防护：迟到旧响应不得上屏 ==')
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
    const net = attachNetwork(ctx)
    const page = await ctx.newPage()
    await page.route('**/data/scenes/s02.zh.json', async (route) => {
      await sleep(2600)
      await route.continue()
    })
    await page.goto(`${server.base}/rehearsal/`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.__REH__?.getSnapshot().ready)
    await page.click('[data-scene="s02"]')
    await page.waitForFunction(() => window.__REH__.getSnapshot().chunks['s02:zh']?.status === 'loading', null, { timeout: 5000 })
    await sleep(250)
    // 注释还没到就快速切到 s04
    await page.click('[data-scene="s04"]')
    await page.waitForSelector('#reader[data-reader-scene="s04"] .line-row', { timeout: 8000 })
    await sleep(3200) // 等 s02 慢响应落地
    const readerScene = await page.getAttribute('#reader', 'data-reader-scene')
    const s02Rows = await page.locator('#reader [data-line-id^="s02-"]').count()
    const snap = await page.evaluate(() => window.__REH__.getSnapshot())
    const s02Net = snap.net.filter((r) => r.sceneId === 's02' && r.lang === 'zh').at(-1)
    check('切到 s04 后阅读区始终是 s04，无 s02 旧内容', readerScene === 's04' && s02Rows === 0,
      `readerScene=${readerScene} s02Rows=${s02Rows}`)
    check('s02 迟到响应被纪元守卫标记为未上屏（applied=false）',
      s02Net?.state === 'ok' && s02Net?.applied === false,
      `state=${s02Net?.state} applied=${s02Net?.applied}`)
    check('探针仍保留该请求的场次/语言对照记录', Boolean(s02Net?.reqId && s02Net.url.includes('/data/scenes/s02.zh.json')))

    // 再切回 s02：缓存已落地，正常渲染，身份不串
    await page.click('[data-scene="s02"]')
    await page.waitForSelector('#reader[data-reader-scene="s02"] .line-row[data-line-id="s02-l08"]', { timeout: 8000 })
    check('切回 s02 时缓存内容正确渲染（无串场）', (await page.locator('#reader .line-row').count()) === 8)
    await page.unroute('**/data/scenes/s02.zh.json')
    await ctx.close()
  }

  /* ---------- 5. 路由级失败 → 重试 ---------- */
  say('\n== 5. 失败链路（路由注入 500 一次后放行） ==')
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
    const page = await ctx.newPage()
    let failOnce = true
    await page.route('**/data/scenes/s06.en.json', async (route) => {
      if (failOnce) {
        failOnce = false
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'injected-500' }) })
      } else {
        await route.continue()
      }
    })
    await page.goto(`${server.base}/rehearsal/`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.__REH__?.getSnapshot().ready)
    await page.click('[data-scene="s06"]')
    await page.click('[data-mode="both"]')
    await page.waitForSelector('[data-retry="s06:en"]', { timeout: 8000 })
    check('注入 500 后出现重试入口且中文仍渲染',
      (await page.locator('#reader [data-lang-cell="zh"] .line-text').count()) === 8)
    await page.click('[data-retry="s06:en"]')
    await page.waitForFunction(() => window.__REH__.getSnapshot().chunks['s06:en']?.status === 'ready', null, { timeout: 8000 })
    await page.waitForSelector('#reader [data-lang-cell="en"] [data-line-text="s06-l08"]')
    check('重试后 s06/en 成功渲染 8 行', (await page.locator('#reader [data-lang-cell="en"] .line-text').count()) === 8)
    await page.unroute('**/data/scenes/s06.en.json')
    await ctx.close()
  }

  await browser.close()
  browser = null
  await server.stop()
  server = null

  /* ---------- 6. 交付样例回放 ---------- */
  say('\n== 6. 重放慢速/失败/缺稿样例（真实页面 + HAR + 对照 trace） ==')
  const replay = spawnSync(process.execPath, ['scripts/replay.mjs', 'all'], { cwd: root, encoding: 'utf8', timeout: 240000 })
  process.stdout.write(replay.stdout ?? '')
  if (replay.stderr) process.stderr.write(replay.stderr)
  check('replay.mjs all 退出码为 0', replay.status === 0, `status=${replay.status}`)

  for (const id of ['slow-arrival', 'failure-retry', 'missing-language']) {
    const tracePath = path.join(root, 'samples', 'traces', `${id}.json`)
    if (!fs.existsSync(tracePath)) { check(`样例 ${id} trace 存在`, false); continue }
    const trace = JSON.parse(fs.readFileSync(tracePath, 'utf8'))
    const passed = trace.assertions.filter((a) => a.pass).length
    check(`样例 ${id} 全部断言通过（${passed}/${trace.assertions.length}，含 ${trace.correlation?.length ?? 0} 条对照）`,
      !trace.fatal && passed === trace.assertions.length,
      trace.fatal ? String(trace.fatal).slice(0, 160) : `correlation=${trace.correlation?.length ?? 0}`)
    if (id === 'slow-arrival') {
      const m = trace.measurements?.pixel
      check('慢速样例 3px 漂移证据落盘', m && m.driftAfterPx <= 3 && m.maxFrameDeviationPx <= 3,
        m ? `driftAfter=${m.driftAfterPx}px maxFrame=${m.maxFrameDeviationPx}px frames=${m.sampleCount}` : '缺像素测量')
    }
  }

  const failed = results.filter((r) => !r.pass).length
  say(`\n== 复核结果：${results.length - failed}/${results.length} 项通过 ==`)
  fs.writeFileSync(reportFile, lines.join('\n') + '\n')
  fs.writeFileSync(resultFile, JSON.stringify({
    generatedAt: new Date().toISOString(),
    total: results.length,
    passed: results.length - failed,
    failed,
    results,
    budget,
  }, null, 2) + '\n')
  if (failed) {
    exitCode = 1
    console.error(`\n${failed} 项未通过，报告：${path.relative(root, reportFile)}`)
  } else {
    console.log(`\n全部通过。报告：${path.relative(root, reportFile)}`)
  }
} catch (err) {
  exitCode = 1
  say(`\n复核脚本异常：${err?.stack ?? err}`)
  fs.writeFileSync(reportFile, lines.join('\n') + `\n\nFATAL: ${err?.stack ?? err}\n`)
  console.error(err)
} finally {
  if (browser) await browser.close().catch(() => {})
  if (server) await server.stop().catch(() => {})
  process.exit(exitCode)
}
