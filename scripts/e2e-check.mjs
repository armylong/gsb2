/* 轻量 CDP 驱动：点击/输入/截图/读 localStorage，验证关键交互链路 */
const { spawn } = await import('node:child_process')
const { writeFileSync } = await import('node:fs')

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORT = 9223
const URL = 'http://localhost:5175/'

const chrome = spawn(CHROME, [
  '--headless=new',
  '--disable-gpu',
  '--no-sandbox',
  `--remote-debugging-port=${PORT}`,
  '--window-size=1440,2400',
  '--user-data-dir=/tmp/chrome-cdp-profile2',
  URL,
], { stdio: 'ignore' })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
await sleep(2500)

const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
const wsUrl = tabs.find((t) => t.type === 'page').webSocketDebuggerUrl
const ws = new WebSocket(wsUrl)
await new Promise((r) => (ws.onopen = r))

let msgId = 0
const pending = new Map()
const consoleErrors = []
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg.result)
    pending.delete(msg.id)
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '))
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    consoleErrors.push('EXCEPTION: ' + (msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text))
  }
}
function send(method, params = {}) {
  const id = ++msgId
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((r) => pending.set(id, r))
}

await send('Runtime.enable')
await send('Page.enable')

async function evalJs(expr) {
  const res = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
  if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails.exception?.description ?? res.exceptionDetails))
  return res.result.value
}
const norm = (s) => s.replace(/\s+/g, ' ').trim()
async function click(text) {
  return evalJs(`
    (() => {
      const target = ${JSON.stringify(text)}
      const els = [...document.querySelectorAll('button,tr.clickable,input,label')]
      const el = els.find((e) => e.textContent && e.textContent.replace(/\\s+/g,' ').trim().includes(target))
        || [...document.querySelectorAll('button')].find((e) => (e.innerText||'').replace(/\\s+/g,' ').includes(target))
      if (!el) return 'NOT FOUND: ' + target
      el.click()
      return 'clicked: ' + target
    })()
  `)
}
async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(`/tmp/${name}.png`, Buffer.from(data, 'base64'))
  return name
}

const log = []
try {
  await sleep(1200)
  const bodyStart = norm(await evalJs('document.body.innerText')).slice(0, 200)
  log.push('页面开头: ' + bodyStart)

  log.push(await click('初赛 A 组 · 第二场'))
  await sleep(400)
  log.push(await click('听风队'))
  await sleep(400)
  log.push(await click('审题论证'))
  await sleep(400)
  await shot('s2-drill')
  const matrixText = await evalJs(`document.body.innerText.includes('整轮缺席') && document.body.innerText.includes('漏填')`)
  log.push('矩阵同时显示缺席与漏填: ' + matrixText)

  log.push(await click('返回本场排名'))
  await sleep(300)

  log.push(await click('赛例三'))
  await sleep(500)
  await shot('s3-tie')
  log.push('正式同分标记存在: ' + (await evalJs(`document.body.innerText.includes('正式同分')`)))
  log.push('加赛试算过程存在: ' + (await evalJs(`document.body.innerText.includes('本项试算')`)))

  log.push(await click('冻结最终结果'))
  await sleep(400)
  log.push('冻结成功: ' + (await evalJs(`document.body.innerText.includes('已冻结')`)))
  log.push('localStorage 含冻结存档: ' + (await evalJs(`!!JSON.parse(localStorage.getItem('debate-review-v1')).scenarios.s3.freezes.m31`)))
  await shot('s3-frozen')

  await send('Page.reload')
  await sleep(1800)
  log.push('刷新后仍显示已冻结: ' + (await evalJs(`document.body.innerText.includes('已冻结')`)))
  log.push('显示冻结时间与依据: ' + (await evalJs(`document.body.innerText.includes('冻结于')`)))

  log.push(await click('赛例二'))
  await sleep(500)
  log.push('赛例二含已复核标记: ' + (await evalJs(`document.body.innerText.includes('已复核')`)))
  log.push('赛例二含暂定标记: ' + (await evalJs(`document.body.innerText.includes('暂定')`)))
  await shot('s2-overview')
} catch (e) {
  log.push('ERROR: ' + e.message)
}
log.push('控制台错误: ' + (consoleErrors.length ? consoleErrors.join(' | ') : '无'))

console.log(log.join('\n'))
ws.close()
chrome.kill()
process.exit(0)
