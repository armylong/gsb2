// 回放/复核脚本共用的浏览器与服务器工具：
// 起真实生产服务器（可挂场景）、驱动系统 Chrome、收集真实网络记录。
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const tracesDir = path.join(root, 'samples', 'traces')
export const reportsDir = path.join(root, 'reports')
fs.mkdirSync(tracesDir, { recursive: true })
fs.mkdirSync(reportsDir, { recursive: true })

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port
      srv.close(() => resolve(p))
    })
    srv.on('error', reject)
  })
}

// 启动 server/serve.mjs；stdout 出现 READY 即就绪。
export async function startServer({ scenario = 'normal', port = null } = {}) {
  const usePort = port ?? (await freePort())
  const child = spawn(process.execPath, ['server/serve.mjs', '--port', String(usePort), '--scenario', scenario], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`服务器就绪超时\n${output}`)), 20000)
    child.stdout.on('data', (d) => {
      output += d
      if (output.includes('READY ')) {
        clearTimeout(timer)
        resolve()
      }
    })
    child.stderr.on('data', (d) => { output += d })
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`服务器进程退出 code=${code}\n${output}`))
    })
  })
  await ready
  const base = `http://127.0.0.1:${usePort}`
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${base}/__health`)
      if (r.ok) break
    } catch { /* 等端口 */ }
    await sleep(100)
  }
  return {
    child,
    port: usePort,
    base,
    scenario,
    output: () => output,
    async stop() {
      if (child.killed) return
      child.kill('SIGTERM')
      await new Promise((r) => {
        const t = setTimeout(r, 1500)
        child.on('exit', () => { clearTimeout(t); r() })
      })
      try { child.kill('SIGKILL') } catch { /* 已退出 */ }
    },
  }
}

// 优先驱动本机系统 Chrome（与交付文档一致），失败再退 Playwright 自带 chromium。
export async function launchBrowser() {
  const attempts = [
    { label: 'system-chrome-channel', fn: () => chromium.launch({ channel: 'chrome', headless: true, args: ['--no-first-run', '--no-default-browser-check'] }) },
    { label: 'system-chrome-path', fn: () => chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true }) },
    { label: 'playwright-chromium', fn: () => chromium.launch({ headless: true }) },
  ]
  let lastErr = null
  for (const a of attempts) {
    try {
      const browser = await a.fn()
      console.log(`  浏览器：${a.label}`)
      return browser
    } catch (err) {
      lastErr = err
      console.warn(`  启动方式 ${a.label} 失败：${String(err.message ?? err).split('\n')[0]}`)
    }
  }
  throw lastErr ?? new Error('没有可用的浏览器')
}

export function parseSceneLang(url) {
  const m = /\/data\/scenes\/([^/?#]+)\.([a-z]{2})\.json/.exec(url)
  if (!m) return null
  return { sceneId: decodeURIComponent(m[1]), lang: m[2] }
}

// 在 context 级收集所有页面（含前场页）的真实请求。
export function attachNetwork(context) {
  const records = []
  const byRequest = new Map()
  context.on('request', (req) => {
    const meta = parseSceneLang(req.url())
    const rec = {
      seq: records.length + 1,
      url: req.url(),
      path: new URL(req.url()).pathname,
      method: req.method(),
      type: req.resourceType(),
      sceneId: meta?.sceneId ?? null,
      lang: meta?.lang ?? null,
      state: 'request',
      status: null,
      ms: null,
      failure: null,
      startedAt: new Date().toISOString(),
      _startTs: Date.now(),
    }
    records.push(rec)
    byRequest.set(req, rec)
  })
  context.on('response', (res) => {
    const rec = byRequest.get(res.request())
    if (!rec) return
    rec.status = res.status()
    rec.state = 'response'
    let ms = null
    try {
      const timing = res.request().timing()
      if (Number.isFinite(timing.responseEnd) && timing.responseEnd > timing.startTime) {
        ms = Math.round(timing.responseEnd - timing.startTime)
      }
    } catch { /* 计时不可用 */ }
    rec.ms = ms ?? Math.max(0, Date.now() - rec._startTs)
    delete rec._startTs
  })
  context.on('requestfailed', (req) => {
    const rec = byRequest.get(req)
    if (rec) {
      rec.state = 'failed'
      rec.failure = req.failure()?.errorText ?? 'failed'
    }
  })
  return { records }
}

export async function snapshotRehearsal(page) {
  return page.evaluate(() => (window.__REH__ ? window.__REH__.getSnapshot() : null))
}

// 生成一条“请求 ↔ 场次/语言 ↔ 当前可见行 ↔ 保存复核位置”对照记录。
export async function correlate(trace, page, network, phase, match = {}) {
  const snap = await snapshotRehearsal(page)
  const reqs = network.records.filter((r) => r.sceneId || r.path.includes('/data/program.json'))
  const matched = reqs
    .filter((r) => (match.scene ? r.sceneId === match.scene : true))
    .filter((r) => (match.lang ? r.lang === match.lang : true))
    .at(-1) ?? null
  const row = {
    phase,
    at: new Date().toISOString(),
    request: matched
      ? { seq: matched.seq, path: matched.path, sceneId: matched.sceneId, lang: matched.lang, status: matched.status, state: matched.state, ms: matched.ms, failure: matched.failure }
      : null,
    visibleLine: snap?.visibleLine
      ? { lineId: snap.visibleLine.lineId, offsetY: snap.visibleLine.offsetY, anchorLineId: snap.anchorLineId }
      : null,
    savedReview: snap?.storageReview ? { sceneId: snap.storageReview.sceneId, lang: snap.storageReview.lang, lineId: snap.storageReview.lineId } : null,
  }
  trace.correlation.push(row)
  return row
}

export function makeAssert(trace) {
  return (name, pass, detail = '') => {
    const rec = { name, pass: Boolean(pass), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) }
    trace.assertions.push(rec)
    console.log(`${rec.pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${rec.detail}` : ''}`)
    return rec.pass
  }
}
