// 可重放的慢速/失败样例入口：
//   node scripts/replay.mjs                 # 跑全部交付样例
//   node scripts/replay.mjs slow-arrival    # 只跑一个
//   npm run replay:slow | replay:failure | replay:missing
// 每个样例：独立场景服务器 + 独立浏览器上下文（带 HAR）+ 真实页面操作，
// 产物写入 samples/traces/<case>.{json,md,har}。
import fs from 'node:fs'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { root, tracesDir, startServer, launchBrowser, attachNetwork, sleep, makeAssert } from './lib/harness.mjs'
import { writeTraceArtifacts } from './lib/trace-report.mjs'

const ALL_CASES = ['slow-arrival', 'failure-retry', 'missing-language']
const args = process.argv.slice(2)
const requested = args.filter((a) => !a.startsWith('--') && a !== 'all')
const cases = requested.length ? requested : ALL_CASES
const unknown = cases.filter((c) => !ALL_CASES.includes(c))
if (unknown.length) {
  console.error(`未知样例：${unknown.join(', ')}。可选：${ALL_CASES.join(', ')}`)
  process.exit(2)
}

// 确保生产构建存在（replay 也可以在未构建时直接跑）
if (!fs.existsSync(path.join(root, 'dist', 'rehearsal', 'index.html')) ||
    !fs.existsSync(path.join(root, 'dist', 'foh', 'index.html'))) {
  console.log('dist/ 不存在，先执行生产构建…')
  execSync('node build.mjs', { cwd: root, stdio: 'inherit' })
}

const scenariosDoc = JSON.parse(fs.readFileSync(path.join(root, 'samples', 'scenarios.json'), 'utf8'))

const browser = await launchBrowser()
const summaries = []
let hasFailure = false

for (const caseId of cases) {
  const meta = scenariosDoc.cases[caseId]
  console.log(`\n${'='.repeat(72)}\n▶ 回放样例 ${caseId}：${meta?.title ?? ''}\n${'='.repeat(72)}`)
  const server = await startServer({ scenario: caseId })
  const harPath = path.join(tracesDir, `${caseId}.har`)
  fs.rmSync(harPath, { force: true })

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    recordHar: { path: harPath, mode: 'full' },
  })
  const network = attachNetwork(context)
  const page = await context.newPage()
  const consoleErrors = []
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()) })
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))

  const trace = {
    caseId,
    title: meta?.title ?? caseId,
    goal: meta?.goal ?? '',
    startedAt: new Date().toISOString(),
    base: server.base,
    scenarioRules: meta?.rules ?? [],
    assertions: [],
    checkpoints: [],
    correlation: [],
    measurements: {},
    network: [],
    consoleErrors,
    fatal: null,
  }
  const assert = makeAssert(trace)
  const api = { page, context, browser, base: server.base, trace, assert, sleep, network }

  try {
    const mod = await import(`./cases/${caseId}.mjs`)
    await mod.run(api)
  } catch (err) {
    trace.fatal = `${err?.stack ?? err}`
    console.error(`样例 ${caseId} 执行异常：`, err)
  } finally {
    trace.network = network.records.map(({ _startTs, ...r }) => r)
    await context.close().catch(() => {}) // 触发 HAR 落盘
    await server.stop()
  }

  const { passed, total } = writeTraceArtifacts(trace)
  const ok = !trace.fatal && passed === total
  summaries.push({ caseId, passed, total, ok, md: path.relative(root, path.join(tracesDir, `${caseId}.md`)) })
  if (!ok) hasFailure = true
  console.log(`\n样例 ${caseId}：${passed}/${total} 断言通过${trace.fatal ? '（有脚本异常）' : ''}`)
  console.log(`  报告 samples/traces/${caseId}.md  数据 samples/traces/${caseId}.json  HAR samples/traces/${caseId}.har`)
}

await browser.close()

console.log(`\n${'='.repeat(72)}\n回放汇总`)
for (const s of summaries) {
  console.log(`${s.ok ? '✅' : '❌'} ${s.caseId}: ${s.passed}/${s.total}  -> ${s.md}`)
}
process.exit(hasFailure ? 1 : 0)
