// 本地静态服务器：gzip 传输、按内容哈希的 immutable 缓存、JSONL 访问日志。
// 访问日志（logs/access.log）是复核首屏体积与请求发起时机的依据。
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')
const logDir = path.join(root, 'logs')
fs.mkdirSync(logDir, { recursive: true })
const logFile = path.join(logDir, 'access.log')
const port = Number(process.env.PORT ?? 4173)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

function cacheControl(p) {
  // 内容寻址的共享图纸与带哈希的脚本/样式：一年 immutable，命中即不再请求
  if (p.startsWith('/assets/')) return 'public, max-age=31536000, immutable'
  if (/-[0-9A-Za-z_]{8,}\.(js|css)$/.test(p) || p.includes('/chunks/')) {
    return 'public, max-age=31536000, immutable'
  }
  // index.html / manifest.json：每次校验，旧版窗口仍能读到自己的说明数据
  return 'no-cache'
}

function send(req, res, status, body, type, p) {
  const headers = { 'Content-Type': type, 'Cache-Control': cacheControl(p) }
  let out = body
  let enc = 'identity'
  const compressible = /text|javascript|json|svg/.test(type)
  if (compressible && body.length > 256 && /gzip/.test(String(req.headers['accept-encoding'] ?? ''))) {
    out = gzipSync(body)
    enc = 'gzip'
    headers['Content-Encoding'] = 'gzip'
  }
  headers['Content-Length'] = out.length
  res.writeHead(status, headers)
  res.end(out)
  const line = JSON.stringify({
    t: new Date().toISOString(),
    method: req.method,
    path: p,
    status,
    bytes: out.length, // 实际传输的字节数（gzip 后）
    enc,
    ref: String(req.headers.referer ?? ''),
  })
  fs.appendFile(logFile, line + '\n', () => {})
  console.log(line)
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  let p = decodeURIComponent(url.pathname)

  if (p === '/') {
    // 版本列表：两版构建分别开窗口使用
    const versDir = path.join(dist, 'b')
    const vers = fs.existsSync(versDir) ? fs.readdirSync(versDir).sort() : []
    const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>可用构建</title>
<h1>可用构建</h1><ul>${vers.map((v) => `<li><a href="/b/${v}/">/b/${v}/</a></li>`).join('')}</ul>`
    return send(req, res, 200, Buffer.from(html), 'text/html; charset=utf-8', p)
  }
  if (p === '/favicon.ico') {
    res.writeHead(204)
    return res.end()
  }
  if (p.endsWith('/')) p += 'index.html'

  const file = path.join(dist, p)
  if (!file.startsWith(dist) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return send(req, res, 404, Buffer.from('not found'), 'text/plain; charset=utf-8', p)
  }
  const type = MIME[path.extname(file)] ?? 'application/octet-stream'
  send(req, res, 200, fs.readFileSync(file), type, p)
})

server.listen(port, () => {
  console.log(`serving dist/ on http://127.0.0.1:${port} (access log: logs/access.log)`)
})
