/* 零依赖 CDP 端到端核验：启动本机 Chrome，真实点击 + 读取 getComputedStyle + 截图。
   用法: node scripts/cdp-check.mjs [url] */
import { spawn } from 'node:child_process'
import { writeFileSync, mkdirSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const URL = process.argv[2] ?? 'http://127.0.0.1:5175/'
const PORT = 9333
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PROFILE = '/tmp/cascade-chrome-profile'
mkdirSync('/tmp/cascade-shots', { recursive: true })

let failures = 0
let passes = 0
function check(name, actual, expected) {
  const ok = expected === undefined ? Boolean(actual) : actual === expected
  if (ok) {
    passes++
    console.log(`  PASS  ${name}${expected !== undefined ? `  [${actual}]` : ''}`)
  } else {
    failures++
    console.error(`  FAIL  ${name}  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`)
  }
}

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--window-size=1680,1100',
    'about:blank',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
)
chrome.stderr.on('data', () => {})

async function fetchJson(path) {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`)
  return res.json()
}

async function waitChrome(timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      await fetchJson('/json/version')
      return
    } catch {
      await sleep(300)
    }
  }
  throw new Error('Chrome DevTools endpoint not ready')
}

await waitChrome()
const targets = await fetchJson('/json/list')
const pageTarget = targets.find((t) => t.type === 'page')
if (!pageTarget) throw new Error('no page target')

const ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true })
  ws.addEventListener('error', reject, { once: true })
})

let msgId = 0
const pending = new Map()
const consoleErrors = []
const pageExceptions = []
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg)
    pending.delete(msg.id)
    return
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '))
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    pageExceptions.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text)
  }
})

function send(method, params = {}) {
  const id = ++msgId
  return new Promise((resolve) => {
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
}

async function evalJs(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails) {
    const desc = r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text
    console.error('  [eval exception]', desc)
    return { __evalError: desc }
  }
  return r.result?.result?.value
}

async function waitFor(expr, timeoutMs = 12000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const v = await evalJs(expr)
    if (v && v !== false) return v
    await sleep(300)
  }
  throw new Error(`waitFor timeout: ${expr}`)
}

async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  if (r.result?.data) {
    writeFileSync(`/tmp/cascade-shots/${name}.png`, Buffer.from(r.result.data, 'base64'))
    console.log(`  shot -> /tmp/cascade-shots/${name}.png`)
  }
}

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')

console.log(`\n== 打开 ${URL} ==`)
await send('Page.navigate', { url: URL })
await waitFor(`!!document.querySelector('.pp-pane[data-pane-id="lab"] [data-node-id="card"]')`)
await sleep(2000) // 等 Vite 按需编译 + 引擎核验

const cardBorder = (pane = 'lab', prop = 'borderTopColor') =>
  evalJs(
    `getComputedStyle(document.querySelector('.pp-pane[data-pane-id="${pane}"] [data-node-id="card"]')).${prop}`,
  )

console.log('\n== 练习台默认现场（痛点配置） ==')
check('卡片边线颜色 = 页面青绿', await cardBorder(), 'rgb(15, 118, 110)')
check('卡片边线宽度 = 2px', await cardBorder('lab', 'borderTopWidth'), '2px')
check('卡片边线样式 = solid', await cardBorder('lab', 'borderTopStyle'), 'solid')
check('卡片底色 = 白', await evalJs(`getComputedStyle(document.querySelector('.pp-pane[data-pane-id="lab"] [data-node-id="card"]')).backgroundColor`), 'rgb(255, 255, 255)')
const selfcheck = await evalJs(`document.querySelector('.selfcheck')?.textContent ?? ''`)
check('引擎/浏览器自检全部一致', selfcheck.includes('一致') && !selfcheck.includes('不一致'), true)
check('自检计数 > 0', /一致 \d+\/\d+/.test(selfcheck), true)
console.log(`  selfcheck 文本: ${selfcheck.trim()}`)

console.log('\n== 点开激活状态 → 重算 ==')
await evalJs(`document.querySelector('[data-test="toggle-active-card"]').click()`)
await sleep(500)
check('激活后边线 = 紫色 #7c3aed', await cardBorder(), 'rgb(124, 58, 237)')
await shot('01-lab-active')
await evalJs(`document.querySelector('[data-test="toggle-active-card"]').click()`)
await sleep(400)
check('关闭激活后回到青绿', await cardBorder(), 'rgb(15, 118, 110)')

console.log('\n== 关掉页面规则组 → 新类名规则接管 ==')
await evalJs(`document.querySelector('input[data-group-id="g-page"]').click()`)
await sleep(700)
check('关闭 g-page 后边线 = 我的玫瑰红', await cardBorder(), 'rgb(225, 29, 72)')
const inspectorWinner = await evalJs(`document.querySelector('.inspector')?.textContent.includes('.lesson-card') ?? false`)
check('检查器展示 .lesson-card 规则', inspectorWinner, true)
await shot('02-lab-page-off')
await evalJs(`document.querySelector('input[data-group-id="g-page"]').click()`)
await sleep(600)
check('重新开启 g-page 后恢复青绿', await cardBorder(), 'rgb(15, 118, 110)')

console.log('\n== 打开 !important 组 → 优先级反转 ==')
await evalJs(`document.querySelector('input[data-group-id="g-force"]').click()`)
await sleep(700)
check('重要组开启后边线 = 深红', await cardBorder(), 'rgb(185, 28, 28)')
check('重要边线宽度 = 4px', await cardBorder('lab', 'borderTopWidth'), '4px')
check('重要边线样式 = double', await cardBorder('lab', 'borderTopStyle'), 'double')
await shot('03-lab-important')

console.log('\n== 全局恢复初始试验 ==')
await evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('恢复初始试验'))?.click()`)
await sleep(900)
check('重置后边线恢复青绿', await cardBorder(), 'rgb(15, 118, 110)')
check('g-force 开关回到关闭', await evalJs(`document.querySelector('input[data-group-id="g-force"]').checked`), false)
check('g-page 开关回到开启', await evalJs(`document.querySelector('input[data-group-id="g-page"]').checked`), true)
await shot('00-lab-default')

console.log('\n== 双栏对照：锁定 / 换序 / 比较 ==')
await evalJs(`[...document.querySelectorAll('.tab-btn')].find(b => b.textContent.includes('双栏对照'))?.click()`)
await sleep(1500)
check('两个对照窗格都渲染', await evalJs(`document.querySelectorAll('.pp-pane[data-pane-id^="compare-"]').length`), 2)
check('A 栏卡片边线 = 青绿', await cardBorder('compare-a'), 'rgb(15, 118, 110)')
check('B 栏卡片边线 = 青绿', await cardBorder('compare-b'), 'rgb(15, 118, 110)')
const summary0 = await evalJs(`document.querySelector('.ct-summary')?.textContent ?? ''`)
check('初始对照三项一致', summary0.includes('三项当前一致'), true)

// 在 B 关掉页面组，制造差异
await evalJs(`document.querySelector('input[data-group-id="g-page"]').click()`)
await sleep(800)
check('B 关组后边线 = 玫瑰红', await cardBorder('compare-b'), 'rgb(225, 29, 72)')
check('A 参照仍为青绿（快照冻结）', await cardBorder('compare-a'), 'rgb(15, 118, 110)')
const summary1 = await evalJs(`document.querySelector('.ct-summary')?.textContent ?? ''`)
check('比较表报告 1 项不同', summary1.includes('1 项不同'), true)
console.log(`  比较摘要: ${summary1.trim()}`)
await shot('04-compare-diff')

// 把 B 当前配置锁成 A
await evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('把 B 当前配置锁定为 A 参照'))?.click()`)
await sleep(900)
check('重新锁定后 A 跟随 B = 玫瑰红', await cardBorder('compare-a'), 'rgb(225, 29, 72)')
const summary2 = await evalJs(`document.querySelector('.ct-summary')?.textContent ?? ''`)
check('重新锁定后三项一致', summary2.includes('三项当前一致'), true)
await shot('05-compare-relocked')

console.log('\n== 样例核验页：运行浏览器核验 ==')
await evalJs(`[...document.querySelectorAll('.tab-btn')].find(b => b.textContent.includes('样例核验'))?.click()`)
await sleep(1200)
check('样例运行器渲染', await evalJs(`!!document.querySelector('.case-runner .btn-verify')`), true)
await evalJs(`document.querySelector('.case-runner .btn-verify').click()`)
const summaryCase = await waitFor(`(() => { const t = document.querySelector('.checks-summary')?.textContent ?? ''; return /\\d+ \\/ \\d+ 通过/.test(t) ? t : false })()`, 10000)
console.log(`  c-rename 核验摘要: ${summaryCase}`)
check('c-rename 4/4 通过', /4 \/ 4 通过/.test(summaryCase), true)
check('c-rename 四条详情全 ok', await evalJs(`document.querySelectorAll('.check-detail.ok').length`), 4)
await shot('06-case-rename-verified')

// 切到顺序样例
await evalJs(`[...document.querySelectorAll('.case-chip')].find(b => b.textContent.includes('同特异性：顺序在后'))?.click()`)
await sleep(1000)
await evalJs(`document.querySelector('.case-runner .btn-verify').click()`)
const summaryOrder = await waitFor(`(() => { const t = document.querySelector('.checks-summary')?.textContent ?? ''; return /\\d+ \\/ \\d+ 通过/.test(t) ? t : false })()`, 10000)
console.log(`  c-order 核验摘要: ${summaryOrder}`)
check('c-order 2/2 通过', /2 \/ 2 通过/.test(summaryOrder), true)
await shot('07-case-order-verified')

// 切到 important 样例并核验
await evalJs(`[...document.querySelectorAll('.case-chip')].find(b => b.textContent.includes('!important 改写一切'))?.click()`)
await sleep(1000)
await evalJs(`document.querySelector('.case-runner .btn-verify').click()`)
const summaryImp = await waitFor(`(() => { const t = document.querySelector('.checks-summary')?.textContent ?? ''; return /\\d+ \\/ \\d+ 通过/.test(t) ? t : false })()`, 10000)
console.log(`  c-important 核验摘要: ${summaryImp}`)
check('c-important 2/2 通过', /2 \/ 2 通过/.test(summaryImp), true)

console.log('\n== 浏览器控制台错误 ==')
if (pageExceptions.length) {
  failures += pageExceptions.length
  console.error('页面异常:')
  for (const e of pageExceptions) console.error('  ', e)
} else {
  passes++
  console.log('  PASS  无 Runtime 异常')
}
const realConsoleErrors = consoleErrors.filter((e) => !/favicon|Failed to load resource.*favicon/i.test(e))
if (realConsoleErrors.length) {
  failures += realConsoleErrors.length
  console.error('console.error:')
  for (const e of realConsoleErrors.slice(0, 10)) console.error('  ', e.slice(0, 300))
} else {
  passes++
  console.log('  PASS  无控制台 error（favicon 除外）')
}

console.log(`\n================ 结果: ${passes} 通过, ${failures} 失败 ================`)
ws.close()
chrome.kill()
process.exit(failures ? 1 : 0)
