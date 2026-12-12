// 本地生产服务器（零运行时依赖，Node 内置 http）：
//   node server/serve.mjs [--port 4173] [--scenario slow-arrival] [--host 127.0.0.1]
//   PORT=4173 SCENARIO=failure-retry node server/serve.mjs
//
// - 静态托管 dist/（构建产物），文本资源 gzip，哈希资源 immutable；
// - /data/program.json 与 /data/scenes/<场次>.<语言>.json 走数据通道，
//   可按 samples/scenarios.json 注入延迟 / 500 / 404 / 前 N 次失败；
// - 每次请求写 logs/server-access.jsonl（含实际传输字节、场次、语言、场景），
//   并在内存保留 /__requests 供回放脚本与真实页面对照。
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')
const logDir = path.join(root, 'logs')
fs.mkdirSync(logDir, { recursive: true })
const accessLog = path.join(logDir, 'server-access.jsonl')

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : process.env[name.toUpperCase()] ?? fallback
}
const PORT = Number(arg('port', '4173'))
const HOST = arg('host', '127.0.0.1')
const scenarioId = arg('scenario', 'normal')

const scenariosDoc = JSON.parse(fs.readFileSync(path.join(root, 'samples', 'scenarios.json'), 'utf8'))
const scenario = scenariosDoc.cases[scenarioId] ?? { id: 'normal', title: '正常', rules: [] }
scenario.id = scenarioId
/** @type {Map<number, number>} */
const ruleHits = new Map()
const recentRequests = []
const MAX_RECENT = 300

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function matchRule(ctx) {
  const rules = scenario.rules ?? []
  for (let i = 0; i < rules.length; i++) {
    const m = rules[i].match ?? {}
    if (m.scene && m.scene !== ctx.sceneId) continue
    if (m.lang && m.lang !== ctx.lang) continue
    if (m.pathIncludes && !ctx.path.includes(m.pathIncludes)) continue
    return { rule: rules[i], index: i }
  }
  return null
}

function cacheControlFor(p) {
  if (p.startsWith('/data/')) return 'no-store'
  if (/-[0-9A-Za-z_]{8}\.(js|css)$/.test(p)) return 'public, max-age=31536000, immutable'
  if (p.endsWith('.html') || p === '/') return 'no-cache'
  return 'public, max-age=300'
}

function sendResponse(req, res, status, body, type, p, meta = {}) {
  const headers = {
    'Content-Type': type,
    'Cache-Control': cacheControlFor(p),
    'X-Request-Id': meta.reqId ?? '',
  }
  let out = Buffer.isBuffer(body) ? body : Buffer.from(body)
  let enc = 'identity'
  const compressible = /text|javascript|json|svg|css/.test(type)
  if (compressible && out.length > 256 && /gzip/.test(String(req.headers['accept-encoding'] ?? ''))) {
    out = gzipSync(out)
    enc = 'gzip'
    headers['Content-Encoding'] = 'gzip'
  }
  headers['Content-Length'] = out.length
  res.writeHead(status, headers)
  res.end(out)

  const record = {
    t: new Date().toISOString(),
    scenario: scenarioId,
    rid: meta.reqId ?? String(req.headers['x-client-req-id'] ?? ''),
    method: req.method,
    path: p,
    sceneId: meta.sceneId ?? null,
    lang: meta.lang ?? null,
    status,
    bytes: out.length, // 实际在线传输字节（启用 gzip 时为压缩后）
    enc,
    delayMs: meta.delayMs ?? 0,
    ms: meta.ms ?? null,
  }
  recentRequests.push(record)
  if (recentRequests.length > MAX_RECENT) recentRequests.shift()
  fs.appendFile(accessLog, JSON.stringify(record) + '\n', () => {})
  return record
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname)
  if (rel === '/') rel = '/index.html'
  if (rel === '/foh') {
    res.writeHead(302, { Location: '/foh/' })
    return res.end()
  }
  if (rel === '/rehearsal') {
    res.writeHead(302, { Location: '/rehearsal/' })
    return res.end()
  }
  if (rel.endsWith('/')) rel += 'index.html'
  const file = path.normalize(path.join(dist, rel))
  if (!file.startsWith(dist + path.sep) && file !== dist) {
    return sendResponse(req, res, 403, 'forbidden', 'text/plain; charset=utf-8', pathname)
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      return sendResponse(req, res, 404, 'not found', 'text/plain; charset=utf-8', pathname)
    }
    const type = MIME[path.extname(file)] ?? 'application/octet-stream'
    fs.readFile(file, (readErr, buf) => {
      if (readErr) return sendResponse(req, res, 500, 'read error', 'text/plain; charset=utf-8', pathname)
      sendResponse(req, res, 200, buf, type, pathname)
    })
  })
}

async function handleData(req, res, pathname, url) {
  const reqId = String(req.headers['x-client-req-id'] ?? '')
  const progMatch = /^\/data\/program\.json$/.exec(pathname)
  const chunkMatch = /^\/data\/scenes\/([^/]+)\.([a-z]{2})\.json$/.exec(pathname)

  let sceneId = null
  let lang = null
  let dataFile = null
  if (progMatch) {
    dataFile = path.join(dist, 'data', 'program.json')
  } else if (chunkMatch) {
    sceneId = decodeURIComponent(chunkMatch[1])
    lang = chunkMatch[2].toLowerCase()
    dataFile = path.join(dist, 'data', 'scenes', `${sceneId}.${lang}.json`)
  } else {
    return sendResponse(req, res, 404, 'not found', 'text/plain; charset=utf-8', pathname, { reqId })
  }

  const hit = matchRule({ sceneId, lang, path: pathname })
  let delayMs = 0
  let forcedFail = null
  if (hit) {
    const rule = hit.rule
    const hits = (ruleHits.get(hit.index) ?? 0) + 1
    ruleHits.set(hit.index, hits)
    delayMs = rule.delayMs ?? 0
    if (rule.fail && (rule.failTimes == null || hits <= rule.failTimes)) {
      forcedFail = rule.fail
    }
  }
  const t0 = Date.now()
  if (delayMs) await sleep(delayMs)

  if (forcedFail) {
    const body = JSON.stringify({
      error: 'replay-scenario-failure',
      scenario: scenarioId,
      sceneId,
      lang,
      status: forcedFail,
      message: `样例注入：${sceneId}${lang ? `/${lang}` : ''} 第 ${ruleHits.get(hit.index)} 次请求返回 ${forcedFail}`,
    })
    const rec = sendResponse(req, res, forcedFail, body, 'application/json; charset=utf-8', pathname, {
      reqId, sceneId, lang, delayMs, ms: Date.now() - t0,
    })
    console.log(`[scenario:${scenarioId}] ${pathname} -> ${forcedFail} (hit ${ruleHits.get(hit.index)}) ${rec.bytes}B`)
    return
  }

  fs.readFile(dataFile, (err, buf) => {
    if (err) {
      const rec = sendResponse(req, res, 404, JSON.stringify({ error: 'chunk-not-found', sceneId, lang }), 'application/json; charset=utf-8', pathname, {
        reqId, sceneId, lang, delayMs, ms: Date.now() - t0,
      })
      console.log(`[404] ${pathname} -> 404 ${rec.bytes}B`)
      return
    }
    const rec = sendResponse(req, res, 200, buf, 'application/json; charset=utf-8', pathname, {
      reqId, sceneId, lang, delayMs, ms: Date.now() - t0,
    })
    console.log(`[${scenarioId}] ${pathname} -> 200 ${rec.bytes}B gzip=${rec.enc} ${rec.ms}ms`)
  })
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`)
  const pathname = url.pathname
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405)
    return res.end('method not allowed')
  }

  if (pathname === '/__health') {
    return sendResponse(req, res, 200, JSON.stringify({ ok: true, scenario: scenarioId, port: server.address()?.port }), 'application/json', pathname)
  }
  if (pathname === '/__scenario') {
    return sendResponse(req, res, 200, JSON.stringify({ id: scenarioId, title: scenario.title, goal: scenario.goal ?? '', rules: scenario.rules ?? [] }), 'application/json', pathname)
  }
  if (pathname === '/__requests') {
    return sendResponse(req, res, 200, JSON.stringify(recentRequests), 'application/json', pathname)
  }
  if (pathname === '/favicon.ico') {
    res.writeHead(204)
    return res.end()
  }
  if (pathname.startsWith('/data/')) {
    return handleData(req, res, pathname, url)
  }
  serveStatic(req, res, pathname)
})

server.on('error', (err) => {
  console.error('服务器启动失败：', err.message)
  process.exit(1)
})

server.listen(PORT, HOST, () => {
  const actualPort = server.address().port
  console.log(`READY http://${HOST}:${actualPort}/  scenario=${scenarioId}  dist=${dist}`)
  console.log(`  前场页 http://${HOST}:${actualPort}/foh/`)
  console.log(`  联排页 http://${HOST}:${actualPort}/rehearsal/`)
  console.log(`  访问日志 ${accessLog}`)
})

function shutdown() {
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 1500).unref()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
