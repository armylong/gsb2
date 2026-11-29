/**
 * 零依赖静态服务器, 用来预览导出的核对单与本地样例。
 *
 *   node scripts/serve-checklist.mjs [目录] [端口]
 *
 * 只监听 127.0.0.1, 只提供目录内的只读文件, 不做任何外网访问。
 */
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, join, resolve, sep } from 'node:path'

const dir = resolve(process.argv[2] ?? 'samples')
const port = Number(process.argv[3] ?? process.env.PORT ?? 4174)
const HOST = '127.0.0.1'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', `http://${HOST}`)
    let pathname = decodeURIComponent(url.pathname)
    if (pathname === '/') pathname = '/index.html'
    const target = resolve(join(dir, pathname))
    // 目录穿越防护: 只允许访问 dir 下的文件。
    if (target !== dir && !target.startsWith(dir + sep)) {
      res.writeHead(403).end('forbidden')
      return
    }
    const info = await stat(target).catch(() => null)
    if (!info || !info.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }
    res.writeHead(200, {
      'content-type': MIME[extname(target)] ?? 'application/octet-stream',
      'content-length': info.size,
      'cache-control': 'no-store',
    })
    createReadStream(target).pipe(res)
  } catch (error) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(String(error))
  }
})

server.listen(port, HOST, () => {
  console.log(`核对单/样例预览: http://${HOST}:${port}/  (目录 ${dir})`)
  console.log('Ctrl+C 结束。')
})
