// 本地生产构建：
//   node build.mjs
// 产物：
//   dist/index.html               入口导航
//   dist/foh/index.html           前场只读页（独立入口，冷开只含 foh 脚本/样式）
//   dist/foh/main-<hash>.js/.css
//   dist/rehearsal/index.html     导演联排视图（独立入口）
//   dist/rehearsal/main-<hash>.js/.css
//   dist/data/program.json        前场冷开数据（长节目单 + 当前提示）
//   dist/data/scenes/<id>.<lang>.json  联排展开时按需请求的双语注释 chunk
// 构建同时执行数据生成，保证 src/data 与 data/source.mjs 一致。
import * as esbuild from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(root, 'dist')
const KIB = 1024
// 需求 4：只读前场冷开，首屏「脚本 + 字体」实际传输合计 ≤ 110 KiB。
// 本项目不使用任何网络字体（系统 CJK 字体栈，字体传输为 0）；
// 这里对未压缩脚本做硬门槛（即使对手用不压缩的静态服务器也达标），
// 权威的线上传输字节由 scripts/budget.mjs 用真实 Chrome CDP 测量。
const FOH_SCRIPT_RAW_BUDGET = 110 * KIB

function rmrf(p) {
  fs.rmSync(p, { recursive: true, force: true })
}
function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true })
  fs.cpSync(src, dst, { recursive: true })
}

// 1. 生成数据 chunk
console.log('== 生成节目数据 ==')
execSync('node scripts/gen-data.mjs', { cwd: root, stdio: 'inherit' })

// 2. 清理并准备 dist
rmrf(dist)
fs.mkdirSync(dist, { recursive: true })

async function buildApp({ name, entry, template }) {
  const outDir = path.join(dist, name)
  fs.mkdirSync(outDir, { recursive: true })
  const result = await esbuild.build({
    entryPoints: [path.join(root, entry)],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2020',
    outdir: outDir,
    entryNames: 'main-[hash]',
    assetNames: 'assets/[name]-[hash]',
    metafile: true,
    logLevel: 'silent',
  })
  const outputs = Object.entries(result.metafile.outputs).map(([file, meta]) => ({
    file: path.resolve(root, file),
    rel: path.relative(root, file),
    ...meta,
  }))
  const js = outputs.find((o) => o.rel.endsWith('.js') && o.entryPoint) ?? outputs.find((o) => o.rel.endsWith('.js'))
  const css = outputs.find((o) => o.rel.endsWith('.css'))
  if (!js) throw new Error(`${name}: 缺少 JS 产物`)

  const tplPath = path.join(root, template)
  let html = fs.readFileSync(tplPath, 'utf8')
  const cssTag = css ? `<link rel="stylesheet" href="./${path.basename(css.rel)}">` : ''
  const jsTag = `<script type="module" src="./${path.basename(js.rel)}"></script>`
  html = html.replace('<!--BUILD:HEAD-->', cssTag).replace('<!--BUILD:BODY-->', jsTag)
  fs.writeFileSync(path.join(outDir, 'index.html'), html)

  const gz = (f) => gzipSync(fs.readFileSync(f)).length
  return {
    name,
    html: path.relative(root, path.join(outDir, 'index.html')),
    js: { file: path.basename(js.rel), bytes: js.bytes, gzip: gz(js.file) },
    css: css ? { file: path.basename(css.rel), bytes: css.bytes, gzip: gz(css.file) } : null,
  }
}

console.log('\n== 打包前端入口 ==')
const foh = await buildApp({ name: 'foh', entry: 'src/foh/main.js', template: 'src/foh/index.html' })
const rehearsal = await buildApp({ name: 'rehearsal', entry: 'src/rehearsal/main.js', template: 'src/rehearsal/index.html' })

// 3. 落地页与数据
fs.copyFileSync(path.join(root, 'src', 'landing.html'), path.join(dist, 'index.html'))
copyDir(path.join(root, 'src', 'data'), path.join(dist, 'data'))

// 4. 清单与预算
const manifest = {
  name: 'festival-rehearsal-cue',
  builtAt: new Date().toISOString(),
  pages: {
    foh: { url: '/foh/', ...foh },
    rehearsal: { url: '/rehearsal/', ...rehearsal },
  },
  budget: {
    rule: 'FOH cold path: first-screen Script + Font actual transferred bytes <= 110 KiB',
    fohScriptRawBytes: foh.js.bytes,
    fohScriptGzipBytes: foh.js.gzip,
    fohFontBytes: 0,
    limitBytes: FOH_SCRIPT_RAW_BUDGET,
    rawPass: foh.js.bytes <= FOH_SCRIPT_RAW_BUDGET,
  },
}
fs.writeFileSync(path.join(dist, 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n')

const kb = (n) => `${(n / KIB).toFixed(2)} KiB`
console.log(`  FOH        ${foh.js.file}  raw ${kb(foh.js.bytes)} / gzip ${kb(foh.js.gzip)}${foh.css ? `  · CSS ${kb(foh.css.bytes)} / gzip ${kb(foh.css.gzip)}` : ''}`)
console.log(`  Rehearsal  ${rehearsal.js.file}  raw ${kb(rehearsal.js.bytes)} / gzip ${kb(rehearsal.js.gzip)}${rehearsal.css ? `  · CSS ${kb(rehearsal.css.bytes)} / gzip ${kb(rehearsal.css.gzip)}` : ''}`)
console.log(`  data       dist/data/program.json + dist/data/scenes/*.json (15 chunks)`)
console.log(`\nFOH 首屏脚本原始体积 ${kb(foh.js.bytes)} / 预算 110 KiB，字体传输 0 —— ${manifest.budget.rawPass ? 'PASS' : 'FAIL'}`)
if (!manifest.budget.rawPass) {
  console.error('FOH 脚本超过 110KiB 硬预算，构建失败')
  process.exit(1)
}
console.log('构建完成 -> dist/（npm run serve 启动本地生产服务器）')
