// 真实浏览器复核：首屏体积、请求发起时机、焦点返回、布局偏移、两版并存。
// 使用系统 Chrome（playwright-core channel: chrome），结果写入 logs/verify-report.txt。
import { chromium } from 'playwright-core'
import { execSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const logFile = path.join(root, 'logs', 'access.log')
const reportFile = path.join(root, 'logs', 'verify-report.txt')
const PORT = 4173
const BASE = `http://127.0.0.1:${PORT}`

const results = []
const lines = []
function say(s = '') {
  console.log(s)
  lines.push(s)
}
function check(name, pass, detail = '') {
  results.push({ name, pass })
  say(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}
const run = (cmd) => execSync(cmd, { cwd: root, encoding: 'utf8' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let server = null
let browser = null

try {
  /* ---------- 0. 构建 v1 并启动服务器 ---------- */
  say('== 构建 v1 ==')
  say(run('node build.mjs --version v1').trim())
  fs.mkdirSync(path.join(root, 'logs'), { recursive: true })
  fs.writeFileSync(logFile, '') // 清空访问日志，本次复核只统计之后的记录
  server = spawn('node', ['server/serve.mjs'], {
    cwd: root,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => String(d).includes('serving') && resolve())
    server.on('exit', () => reject(new Error('服务器提前退出')))
  })

  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1100, height: 750 } })
  await context.addInitScript(() => {
    // 全程累计布局偏移（CLS）
    window.__cls = 0
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value
    }).observe({ type: 'layout-shift', buffered: true })
  })

  const page = await context.newPage()
  const reqs = []
  page.on('request', (r) => reqs.push(r.url()))
  const count = (frag) => reqs.filter((u) => u.includes(frag)).length
  const focusKey = () =>
    page.evaluate(() => document.activeElement?.dataset?.focusKey ?? document.activeElement?.tagName ?? '')

  /* ---------- 1. 首屏 ---------- */
  say('\n== 首屏：体积与请求时机 ==')
  await page.goto(`${BASE}/b/v1/`)
  await page.waitForSelector('.manual')
  await sleep(300)

  const html = await (await fetch(`${BASE}/b/v1/`)).text()
  check('HTML 不含 preload/prefetch/modulepreload', !/rel="(preload|prefetch|modulepreload)"/.test(html))
  check('首屏无图解图片请求', count('/assets/img/') === 0, `图片请求数=${count('/assets/img/')}`)
  check('首屏无图解程序 chunk 请求', count('/chunks/') === 0, `chunk 请求数=${count('/chunks/')}`)

  const access = fs.readFileSync(logFile, 'utf8').trim().split('\n').map(JSON.parse)
  const firstScreenBytes = access
    .filter((l) => /^\/b\/v1\/main-.*\.(js|css)$/.test(l.path))
    .reduce((s, l) => s + l.bytes, 0)
  check(
    '首屏 JS+CSS 压缩传输量 ≤ 90KB（按访问日志实际字节）',
    firstScreenBytes > 0 && firstScreenBytes <= 90 * 1024,
    `${(firstScreenBytes / 1024).toFixed(1)}KB`,
  )

  /* ---------- 2. 打开图解：按需加载 + 焦点进入 + CLS ---------- */
  say('\n== 打开图解 ==')
  const clickT = await page.evaluate(() => performance.now())
  await page.click('[data-focus-key="open:gate-controller"]')
  await page.waitForSelector('.diagram-panel img:not([hidden])')
  const lateRes = await page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter((e) => e.name.includes('/assets/img/') || e.name.includes('/chunks/'))
      .map((e) => ({ n: e.name.split('/').pop(), start: Math.round(e.startTime) })),
  )
  check(
    '图解程序与图片在点击后才发起请求',
    lateRes.length >= 2 && lateRes.every((e) => e.start >= clickT - 1),
    lateRes.map((e) => `${e.n}@${e.start}ms(点击@${Math.round(clickT)}ms)`).join(', '),
  )
  check(
    '打开后焦点进入图解面板',
    await page.evaluate(() => Boolean(document.activeElement?.closest('.diagram-panel'))),
  )
  check('柜门图已请求', count('door-a') === 1)

  await page.keyboard.press('ArrowRight')
  await page.waitForSelector('.diagram-panel img:not([hidden])')
  check('键盘 → 切换到走线图并发起请求', count('wiring-a') === 1)
  const tab2 = await page.getAttribute('.dp-tab:nth-of-type(2)', 'aria-selected')
  check('走线页签为选中态', tab2 === 'true')

  await page.keyboard.press('ArrowLeft')
  await sleep(300)
  check('切回柜门图不重复下载（缓存命中）', count('door-a') === 1, `door-a 请求数=${count('door-a')}`)

  const cls1 = await page.evaluate(() => window.__cls)
  check('图出现时整页布局偏移 < 0.05', cls1 < 0.05, `CLS=${cls1.toFixed(4)}`)

  // 图解打开时主页面检查表仍可操作
  await page.check('#cb-gate-controller-led')
  check('图解打开时检查表仍可勾选', await page.isChecked('#cb-gate-controller-led'))

  await page.keyboard.press('Escape')
  await page.waitForSelector('.diagram-panel', { state: 'detached' })
  check('Esc 关闭后焦点回到本次触发按钮', (await focusKey()) === 'open:gate-controller', await focusKey())

  // 再次进入同一说明：图片命中缓存，不重复下载（在任何路由拦截之前检查）
  await page.click('[data-focus-key="open:gate-controller"]')
  await page.waitForSelector('.diagram-panel img:not([hidden])')
  check('再次打开同一说明不重复下载图片', count('door-a') === 1, `door-a 请求数=${count('door-a')}`)
  await page.keyboard.press('Escape')
  await page.waitForSelector('.diagram-panel', { state: 'detached' })

  /* ---------- 3. 快速连续切换：旧图回调不得抢回焦点/已选项/按键 ---------- */
  say('\n== 快速切换与迟到加载 ==')
  await page.route('**/assets/img/**', async (route) => {
    await sleep(400) // 放慢图片，让加载完成落在面板关闭之后
    await route.continue()
  })
  await page.click('[data-focus-key="open:fare-gate"]')
  await page.waitForSelector('.diagram-panel')
  await page.keyboard.press('ArrowRight') // 立即切走线图
  await page.keyboard.press('Escape') // 图还没到就关闭
  await sleep(1200) // 等迟到的加载全部完成
  await page.unroute('**/assets/img/**')
  check('迟到的旧图加载不重建面板', (await page.locator('.diagram-panel').count()) === 0)
  check('迟到的旧图加载不抢走焦点', (await focusKey()) === 'open:fare-gate', await focusKey())
  check('已勾选项未被旧状态带回', await page.isChecked('#cb-gate-controller-led'))
  await page.keyboard.press('ArrowRight')
  await sleep(200)
  check('关闭后旧按键响应已失效', (await page.locator('.diagram-panel').count()) === 0)
  const cls2 = await page.evaluate(() => window.__cls)
  check('快速切换全程布局偏移 < 0.05', cls2 < 0.05, `CLS=${cls2.toFixed(4)}`)

  /* ---------- 5. 加载失败：恢复到触发位置 ---------- */
  say('\n== 加载失败 ==')
  await page.route('**/assets/img/door-c*', (route) => route.abort())
  await page.click('[data-focus-key="open:screen-door"]')
  await sleep(700)
  await page.unroute('**/assets/img/door-c*')
  check('图片加载失败后面板自动关闭', (await page.locator('.diagram-panel').count()) === 0)
  check('失败后焦点回到本次触发位置', (await focusKey()) === 'open:screen-door', await focusKey())
  const liveText = await page.textContent('#live')
  check('失败通过状态播报提示', /失败/.test(liveText ?? ''), (liveText ?? '').trim())

  /* ---------- 6. 第二版构建：更换一张柜门图 ---------- */
  say('\n== 两版构建并存 ==')
  const doorA = path.join(root, 'manuals', 'diagrams', 'door-a.svg')
  const origDoorA = fs.readFileSync(doorA, 'utf8')
  fs.writeFileSync(doorA, origDoorA.replaceAll('#1f6feb', '#d6336c')) // 更换 SC-01 柜门示意图
  say(run('node build.mjs --version v2').trim())
  fs.writeFileSync(doorA, origDoorA) // 还原源文件；dist 中两版构建与共享图纸均保留

  const m1 = JSON.parse(fs.readFileSync(path.join(root, 'dist/b/v1/manifest.json'), 'utf8'))
  const m2 = JSON.parse(fs.readFileSync(path.join(root, 'dist/b/v2/manifest.json'), 'utf8'))
  const urlOf = (m, mid, key) =>
    m.manuals.find((x) => x.id === mid).diagrams.find((d) => d.key === key).src
  check(
    '被更换的柜门图获得新 URL',
    urlOf(m1, 'gate-controller', 'door') !== urlOf(m2, 'gate-controller', 'door'),
  )
  const unchanged = [
    ['gate-controller', 'wiring'],
    ['fare-gate', 'door'],
    ['fare-gate', 'wiring'],
    ['screen-door', 'door'],
    ['screen-door', 'wiring'],
  ]
  check(
    '未变化的图解 URL 全部保持不变',
    unchanged.every(([a, b]) => urlOf(m1, a, b) === urlOf(m2, a, b)),
  )
  check(
    '两版构建同时可访问',
    (await (await fetch(`${BASE}/b/v1/`)).ok) && (await (await fetch(`${BASE}/b/v2/`)).ok),
  )

  // 全新会话验证两版并存与缓存复用（不受前面路由拦截对缓存的影响）
  const ctx2 = await browser.newContext({ viewport: { width: 1100, height: 750 } })
  const reqs2 = []
  ctx2.on('request', (r) => reqs2.push(r.url()))
  const count2 = (frag) => reqs2.filter((u) => u.includes(frag)).length

  const pv1 = await ctx2.newPage()
  await pv1.goto(`${BASE}/b/v1/`)
  await pv1.waitForSelector('.manual')
  await pv1.click('[data-focus-key="open:gate-controller"]')
  await pv1.waitForSelector('.diagram-panel img:not([hidden])')
  await pv1.keyboard.press('ArrowRight') // 走线图也下载一次，进入缓存
  await pv1.waitForSelector('.diagram-panel img:not([hidden])')
  await sleep(300)

  const pv2 = await ctx2.newPage()
  await pv2.goto(`${BASE}/b/v2/`)
  await pv2.waitForSelector('.manual')
  await pv2.click('[data-focus-key="open:gate-controller"]')
  await pv2.waitForSelector('.diagram-panel img:not([hidden])')
  await pv2.keyboard.press('ArrowRight')
  await pv2.waitForSelector('.diagram-panel img:not([hidden])')
  await sleep(300)
  // 跨页面缓存是否命中以服务器访问日志为准（渲染进程命中磁盘缓存时
  // 浏览器仍会上报 request 事件，但不产生真实网络请求）
  const hits = (frag, ref) =>
    fs
      .readFileSync(logFile, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(JSON.parse)
      .filter((l) => l.path.includes(frag) && l.ref.includes(ref)).length
  check('v2 请求更换后的柜门图（新 URL）', hits('door-a', '/b/v2/') === 1, `v2 窗口 door-a 网络请求=${hits('door-a', '/b/v2/')}`)
  check('v2 复用未变化的走线图缓存，不再下载', hits('wiring-a', '/b/v2/') === 0, `v2 窗口 wiring-a 网络请求=${hits('wiring-a', '/b/v2/')}`)

  // v1 旧窗口在新版部署后仍然可用
  await pv1.bringToFront()
  await pv1.keyboard.press('Escape')
  await pv1.click('[data-focus-key="open:fare-gate"]')
  await pv1.waitForSelector('.diagram-panel img:not([hidden])')
  check('v1 旧窗口在新版部署后仍可正常读图解', true)
  await ctx2.close()

  /* ---------- 汇总 ---------- */
  const failed = results.filter((r) => !r.pass).length
  say(`\n== 结果：${results.length - failed}/${results.length} 项通过 ==`)
  say(`访问日志：logs/access.log（含每次请求的时间、路径、实际传输字节）`)
} catch (err) {
  say(`\n复核脚本异常：${err?.stack ?? err}`)
  results.push({ name: '脚本执行完成', pass: false })
} finally {
  if (browser) await browser.close()
  if (server) server.kill()
  fs.writeFileSync(reportFile, lines.join('\n') + '\n')
  const failed = results.filter((r) => !r.pass).length
  console.log(`\n报告已写入 logs/verify-report.txt，${failed} 项未通过`)
  process.exitCode = failed ? 1 : 0
}
