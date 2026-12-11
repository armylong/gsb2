// 生产构建：node build.mjs --version v1
//
// 产物布局（两版构建可并存，被不同窗口同时使用）：
//   dist/b/<version>/            本版页面：index.html / manifest.json / main-<hash>.js / chunks/
//   dist/assets/img/             全版本共享的内容寻址图纸：<name>-<sha10>.svg
// 图纸按内容哈希命名：只换某一张柜门图时，未变化的图解 URL 不变、缓存不丢。
import * as esbuild from 'esbuild'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))
const arg = (name) => {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const version = arg('--version') ?? 'v1'
if (!/^[a-z0-9][a-z0-9-]*$/.test(version)) {
  console.error(`非法版本号: ${version}`)
  process.exit(1)
}

const outDir = path.join(root, 'dist', 'b', version)
const imgDir = path.join(root, 'dist', 'assets', 'img')
fs.rmSync(outDir, { recursive: true, force: true }) // 只清理本版目录，旧版构建与共享图纸保留
fs.mkdirSync(outDir, { recursive: true })
fs.mkdirSync(imgDir, { recursive: true })

/* 1. 图纸 → 共享内容寻址目录 */
const manualsSrc = JSON.parse(fs.readFileSync(path.join(root, 'manuals', 'manuals.json'), 'utf8'))
const manuals = manualsSrc.manuals.map((m) => ({
  ...m,
  diagrams: m.diagrams.map((d) => {
    const buf = fs.readFileSync(path.join(root, 'manuals', 'diagrams', d.file))
    const hash = createHash('sha256').update(buf).digest('hex').slice(0, 10)
    const name = `${path.basename(d.file, '.svg')}-${hash}.svg`
    fs.writeFileSync(path.join(imgDir, name), buf)
    const vb = /viewBox="0 0 (\d+) (\d+)"/.exec(buf.toString('utf8'))
    return {
      key: d.key,
      label: d.label,
      src: `/assets/img/${name}`,
      width: Number(vb?.[1] ?? 800),
      height: Number(vb?.[2] ?? 600),
    }
  }),
}))

/* 2. 打包：入口 + 样式为首屏；图解程序是动态 import 的独立 chunk */
const result = await esbuild.build({
  entryPoints: [path.join(root, 'src', 'main.ts')],
  bundle: true,
  minify: true,
  splitting: true,
  format: 'esm',
  target: 'es2020',
  outdir: outDir,
  entryNames: '[name]-[hash]',
  chunkNames: 'chunks/[name]-[hash]',
  metafile: true,
  logLevel: 'silent',
})

const outputs = Object.entries(result.metafile.outputs).map(([file, meta]) => ({
  file: path.resolve(root, file),
  rel: path.relative(root, file),
  ...meta,
}))
const entry = outputs.find((o) => o.entryPoint?.endsWith('src/main.ts'))
const css = outputs.find((o) => o.rel.endsWith('.css'))
const chunks = outputs.filter((o) => o.rel.includes(`${path.sep}chunks${path.sep}`))
if (!entry || !css) {
  console.error('构建产物不完整：缺少入口 JS 或 CSS')
  process.exit(1)
}

/* 3. index.html：只引用首屏入口与样式；图解程序、图纸一律不预加载 */
const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>车站设备检查表</title>
<link rel="stylesheet" href="./${path.basename(css.rel)}">
</head>
<body>
<header class="top">
  <h1>车站设备检查表</h1>
  <p class="sub">构建版本 <b id="build-ver">…</b> · 总进度 <span id="total-prog">已检 0/0</span></p>
</header>
<main id="app" tabindex="-1"><p class="loading">检查表加载中…</p></main>
<div id="live" class="sr-only" role="status" aria-live="polite"></div>
<script type="module" src="./${path.basename(entry.rel)}"></script>
</body>
</html>
`
fs.writeFileSync(path.join(outDir, 'index.html'), html)
fs.writeFileSync(
  path.join(outDir, 'manifest.json'),
  JSON.stringify({ version, builtAt: new Date().toISOString(), manuals }, null, 2),
)

/* 4. 首屏体积预算：入口 JS + 样式 gzip 传输量 ≤ 90KB（图解 chunk 不计入，但单独列出） */
const BUDGET = 90 * 1024
const gz = (file) => gzipSync(fs.readFileSync(file)).length
const rows = []
let firstScreen = 0
for (const o of [entry, css]) {
  const g = gz(o.file)
  firstScreen += g
  rows.push(`  首屏  ${path.basename(o.rel)}  ${(o.bytes / 1024).toFixed(1)}KB  gzip ${(g / 1024).toFixed(1)}KB`)
}
for (const o of chunks) {
  rows.push(`  按需  ${path.relative(outDir, o.file)}  ${(o.bytes / 1024).toFixed(1)}KB  gzip ${(gz(o.file) / 1024).toFixed(1)}KB`)
}
console.log(`构建 ${version} -> dist/b/${version}/`)
console.log(rows.join('\n'))
console.log(`首屏 JS+CSS gzip: ${(firstScreen / 1024).toFixed(1)}KB / 90KB`)
if (firstScreen > BUDGET) {
  console.error(`超过 90KB 首屏预算，构建失败`)
  process.exit(1)
}
