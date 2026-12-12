// 需求 4 的权威测量：真实 Chrome 冷开前场页，用 CDP Network 事件统计
// 首屏 Script 与 Font 资源「实际传输」字节（encodedDataLength，冷上下文 + 禁用缓存）。
// 同时给出 ResourceTiming transferSize 与构建原始/gzip 体积交叉对照。
import fs from 'node:fs'
import path from 'node:path'
import { root, reportsDir, startServer, launchBrowser, sleep } from './lib/harness.mjs'

export const BUDGET_LIMIT = 110 * 1024

export async function measureFohBudget({ base, browser }) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })

  /** @type {Map<string,{type:string,url:string}>} */
  const reqMeta = new Map()
  /** @type {Record<string,{bytes:number,requests:Array<{url:string,bytes:number}>}>} */
  const byType = {}
  cdp.on('Network.requestWillBeSent', (e) => {
    reqMeta.set(e.requestId, { type: e.type, url: e.request.url })
  })
  cdp.on('Network.loadingFinished', (e) => {
    const meta = reqMeta.get(e.requestId)
    if (!meta) return
    byType[meta.type] ??= { bytes: 0, requests: [] }
    byType[meta.type].bytes += e.encodedDataLength
    byType[meta.type].requests.push({ url: meta.url, bytes: e.encodedDataLength })
  })

  await page.goto(`${base}/foh/`, { waitUntil: 'load' })
  await page.waitForSelector('[data-foh-next]', { timeout: 8000 })
  await sleep(1000) // 等首屏所有脚本/字体落地

  const timing = await page.evaluate(() =>
    performance.getEntriesByType('resource').map((e) => ({
      name: e.name.split('/').slice(-2).join('/'),
      initiatorType: e.initiatorType,
      transferSize: e.transferSize,
      encodedBodySize: e.encodedBodySize,
    })),
  )
  await context.close()

  const scriptBytes = byType.Script?.bytes ?? 0
  const fontBytes = byType.Font?.bytes ?? 0
  const scriptFontTotal = scriptBytes + fontBytes
  const timingScriptFont = timing
    .filter((t) => t.initiatorType === 'script' || t.initiatorType === 'font' || /\.(woff2?|ttf|otf)(\?|$)/.test(t.name))
    .reduce((s, t) => s + (t.transferSize || 0), 0)

  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'dist', 'build-manifest.json'), 'utf8'))
  const result = {
    measuredAt: new Date().toISOString(),
    page: `${base}/foh/`,
    method: 'Chrome CDP Network.loadingFinished.encodedDataLength; fresh context; cache disabled',
    limitBytes: BUDGET_LIMIT,
    cdpByType: Object.fromEntries(Object.entries(byType).map(([k, v]) => [k, { bytes: v.bytes, requests: v.requests }])),
    scriptWireBytes: scriptBytes,
    fontWireBytes: fontBytes,
    scriptFontWireBytes: scriptFontTotal,
    scriptFontKib: Math.round((scriptFontTotal / 1024) * 100) / 100,
    resourceTimingScriptFontTransferBytes: timingScriptFont,
    buildFohJsRawBytes: manifest.budget.fohScriptRawBytes,
    buildFohJsGzipBytes: manifest.budget.fohScriptGzipBytes,
    fontFilesReferenced: timing.filter((t) => /\.(woff2?|ttf|otf)(\?|$)/.test(t.name)).length,
    pass: scriptFontTotal <= BUDGET_LIMIT,
  }
  fs.writeFileSync(path.join(reportsDir, 'budget.json'), JSON.stringify(result, null, 2) + '\n')
  return result
}

// 独立运行：node scripts/budget.mjs
if (import.meta.url === `file://${process.argv[1]}`) {
  if (!fs.existsSync(path.join(root, 'dist', 'foh', 'index.html'))) {
    console.error('请先运行 npm run build')
    process.exit(2)
  }
  const server = await startServer({ scenario: 'normal' })
  const browser = await launchBrowser()
  try {
    const r = await measureFohBudget({ base: server.base, browser })
    console.log('\n== 前场冷开首屏传输（CDP 实际字节）==')
    for (const [type, info] of Object.entries(r.cdpByType)) {
      console.log(`  ${type.padEnd(10)} ${(info.bytes / 1024).toFixed(2)} KiB`)
      for (const req of info.requests) console.log(`      ${req.bytes} B  ${req.url.replace(server.base, '')}`)
    }
    console.log(`\n脚本+字体合计 ${r.scriptFontKib} KiB / 预算 110 KiB -> ${r.pass ? 'PASS' : 'FAIL'}`)
    console.log(`构建 FOH JS raw=${(r.buildFohJsRawBytes / 1024).toFixed(2)}KiB gzip=${(r.buildFohJsGzipBytes / 1024).toFixed(2)}KiB；字体文件数=${r.fontFilesReferenced}`)
    process.exitCode = r.pass ? 0 : 1
  } finally {
    await browser.close()
    await server.stop()
  }
}
