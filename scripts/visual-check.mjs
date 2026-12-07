/* 最终视觉与录入检查：全新 profile 启动 Chrome，验证 TimeInput 提交、新的偏差标记密度策略，并截图。 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORT = 9335
const PROFILE = '/tmp/dualclock-visual-profile'
const SHOTS = '/tmp/dualclock-shots'
mkdirSync(SHOTS, { recursive: true })
rmSync(PROFILE, { recursive: true, force: true })

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' })

const exceptions = []

async function cdpUrl() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`)
      const list = await r.json()
      const p = list.find((t) => t.type === 'page')
      if (p?.webSocketDebuggerUrl) return p.webSocketDebuggerUrl
    } catch {}
    await sleep(250)
  }
  throw new Error('cdp not ready')
}

const ws = new WebSocket(await cdpUrl())
let mid = 0
const pending = new Map()
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id)
    pending.delete(m.id)
    m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result)
  } else if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text)
  }
}
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
function send(method, params = {}) {
  const id = ++mid
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
}
async function evalJs(expression, awaitPromise = false) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}
async function clickButton(text) {
  return evalJs(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes(${JSON.stringify(text)})); if(!b) return false; b.click(); return true })()`)
}
async function shot(name, full = false) {
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full })
  writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(data, 'base64'))
  console.log('shot', name)
}

try {
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: 'http://127.0.0.1:5173/' })
  const ready = await evalJs(`new Promise(r=>{const t=setInterval(()=>{if(window.__dualClock){clearInterval(t);r(1)}},100);setTimeout(()=>{clearInterval(t);r(0)},15000)})`, true)
  if (!ready) throw new Error('hook missing')
  await sleep(1200)

  await evalJs('window.scrollTo(0,0)')
  await shot('visual-01-pristine-full', true)

  // 固定 -> 演练 +30s（复现需求 4 流程）
  console.log('pin:', await clickButton('固定当前时间线'))
  await sleep(500)
  console.log('shift:', await clickButton('钟 A 末次对时 +30s'))
  await sleep(1000)
  await evalJs('window.scrollTo(0,0)')
  await shot('visual-02-compact-markers')

  // 放大到 4× 并选中一条超容差配对，检查完整偏差标签
  await evalJs(`(() => { const s=document.querySelector('input[aria-label="时间线缩放"]'); const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; setter.call(s,'4'); s.dispatchEvent(new Event('input',{bubbles:true})); return true })()`)
  await sleep(700)
  const selected = await evalJs(`(() => { const {gapMap,actions}=window.__dualClock; const g=[...gapMap.value.values()].find(x=>!x.withinTol); if(!g) return null; actions.selectPair(g.pair.id); return {id:g.pair.id,gap:g.gap} })()`)
  console.log('selected flagged pair:', JSON.stringify(selected))
  await sleep(1400)
  await shot('visual-03-zoom-labels')

  // 深色全页（先把缩放复位到适应宽度）
  await evalJs(`(() => { const s=document.querySelector('input[aria-label="时间线缩放"]'); const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; setter.call(s,'1'); s.dispatchEvent(new Event('input',{bubbles:true})); return true })()`)
  await sleep(600)
  await clickButton('深色')
  await sleep(600)
  await evalJs('window.scrollTo(0,0)')
  await sleep(300)
  await shot('visual-04-dark-shift-full', true)
  await clickButton('浅色')
  await sleep(300)

  // 需求 2：真实在 TimeInput 中修改第二组钟 A 读数（演练已把它改成 12:01:31，这里改成 12:02:00）
  const inputOk = await evalJs(`(() => {
    const inputs = document.querySelectorAll('.calib-table .time-input');
    const el = inputs[4]; // 第 2 组 · 钟 A 读数
    if (!el) return { ok:false, reason:'input not found', count: inputs.length };
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, '12:02:00');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    el.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
    return { ok:true };
  })()`)
  console.log('timeinput:', JSON.stringify(inputOk))
  await sleep(700)
  const editResult = await evalJs(`(() => { const {state}=window.__dualClock; return {
    versions: state.versions.length,
    latestLabel: state.versions.at(-1)?.label,
    group2A: state.groups.find(g=>Math.abs(g.refTime-12*3600)<1)?.aReading,
    inputText: document.querySelectorAll('.calib-table .time-input')[4]?.value,
  } })()`)
  console.log('edit result:', JSON.stringify(editResult))

  const ok = editResult.versions === 3 && editResult.group2A === 43320 && editResult.inputText === '12:02:00' && exceptions.length === 0
  console.log(ok ? '\nVISUAL CHECK PASSED' : '\nVISUAL CHECK FAILED')
  if (exceptions.length) console.log('exceptions:', exceptions)
  ws.close()
  chrome.kill()
  process.exit(ok ? 0 : 1)
} catch (e) {
  console.error('visual check crashed:', e)
  chrome.kill()
  process.exit(2)
}
