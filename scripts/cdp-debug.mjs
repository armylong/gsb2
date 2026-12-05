import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const PORT = 9344
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const URL = process.argv[2] ?? 'http://127.0.0.1:5175/'

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=/tmp/chrome-debug-profile-${Date.now()}`,
  '--window-size=1680,1100', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] })
chrome.stderr.on('data', (d) => process.stderr.write(`[chrome] ${d}`))

for (let i = 0; i < 50; i++) {
  try { await fetch(`http://127.0.0.1:${PORT}/json/version`); break } catch { await sleep(300) }
}
const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const t = targets.find((x) => x.type === 'page')
const ws = new WebSocket(t.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))

let id = 0
const pending = new Map()
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  if (m.method === 'Runtime.consoleAPICalled') {
    console.log(`[console.${m.params.type}]`, m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '))
  }
  if (m.method === 'Runtime.exceptionThrown') {
    console.log('[EXCEPTION]', m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)
  }
  if (m.method === 'Log.entryAdded') {
    console.log('[log]', m.params.entry.level, m.params.entry.text)
  }
})
const send = (method, params = {}) => new Promise((resolve) => {
  const mid = ++id
  pending.set(mid, resolve)
  ws.send(JSON.stringify({ id: mid, method, params }))
})
await send('Runtime.enable')
await send('Log.enable')
await send('Page.enable')
await send('Page.navigate', { url: URL })
await sleep(6000)
const bodyLen = await send('Runtime.evaluate', { expression: `document.body.innerHTML.length`, returnByValue: true })
console.log('body innerHTML length:', bodyLen.result?.result?.value)
const appHtml = await send('Runtime.evaluate', { expression: `document.getElementById('app')?.innerHTML?.slice(0, 800)`, returnByValue: true })
console.log('#app html head:\n', appHtml.result?.result?.value)
const rootCount = await send('Runtime.evaluate', { expression: `document.querySelectorAll('.pp-pane').length`, returnByValue: true })
console.log('.pp-pane count:', rootCount.result?.result?.value)
ws.close()
chrome.kill()
process.exit(0)
