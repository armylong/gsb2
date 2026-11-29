/* 验证更正链路：登记模拟更正、原分保留、确认后生效重算、其他场次不被要求重确认 */
const { spawn } = await import('node:child_process')
const { writeFileSync } = await import('node:fs')

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORT = 9224
const URL = 'http://localhost:5175/'

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  `--remote-debugging-port=${PORT}`, '--window-size=1440,2400',
  '--user-data-dir=/tmp/chrome-cdp-profile3', URL,
], { stdio: 'ignore' })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
await sleep(2500)
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))

let msgId = 0
const pending = new Map()
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id) }
}
const send = (method, params = {}) => {
  const id = ++msgId
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((r) => pending.set(id, r))
}
await send('Runtime.enable')
const evalJs = async (expr) => {
  const res = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? 'eval error')
  return res.result.value
}
const norm = (s) => s.replace(/\s+/g, ' ').trim()
const click = async (text) => evalJs(`
  (() => {
    const target = ${JSON.stringify(text)}
    const els = [...document.querySelectorAll('button,tr.clickable,label')]
    const el = els.find((e) => e.textContent && e.textContent.replace(/\\s+/g,' ').trim().includes(target))
    if (!el) return 'NOT FOUND: ' + target
    el.click(); return 'clicked: ' + target
  })()
`)
const typeInto = async (placeholder, value) => evalJs(`
  (() => {
    const input = [...document.querySelectorAll('input')].find((i) => i.placeholder === ${JSON.stringify(placeholder)})
    if (!input) return 'NO INPUT ' + ${JSON.stringify(placeholder)}
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, ${JSON.stringify(value)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return 'typed'
  })()
`)

const log = []
try {
  await sleep(1000)
  // 用干净存档：先全部重置（先挂 confirm 自动确认）
  await evalJs(`window.confirm = () => true`)
  await click('全部重置')
  await sleep(400)

  // 赛例一第一场：山海队总分 338。下钻山海队 → 第一个分项 → 改第一个评委分
  await evalJs(`[...document.querySelectorAll('table tr.clickable')].find((r) => r.innerText.includes('山海队')).click()`)
  await sleep(400)
  log.push('队伍详情已打开: ' + (await evalJs(`document.body.innerText.includes('查看原分')`)))
  // 精确点击“审题论证”分项行
  await evalJs(`[...document.querySelectorAll('tr.clickable')].find((r) => r.innerText.includes('审题论证（满分')).click()`)
  await sleep(400)
  log.push('原分矩阵已展开: ' + (await evalJs(`document.body.innerText.includes('保留分（计入均值）')`)))
  // 点第一个分数格（j1 原分 85）
  const cellClicked = await evalJs(`
    (() => {
      const cell = document.querySelector('td.clickable')
      if (!cell) return 'NO CELL'
      cell.click()
      return cell.innerText.replace(/\\s+/g,' ')
    })()
  `)
  log.push('点击分数格: ' + cellClicked)
  await sleep(200)
  log.push('更正表单出现: ' + (await evalJs(`document.body.innerText.includes('模拟更正')`)))
  log.push(await typeInto('留空=漏填', '99'))
  log.push(await typeInto('更正原因（必填建议）', '核分笔误测试'))
  await click('登记（不影响原分）')
  await sleep(300)
  log.push('原分仍可见(改自 85): ' + (await evalJs(`document.body.innerText.replace(/\\s+/g,' ').includes('改自 85')`)))
  log.push('更正面板有条目: ' + (await evalJs(`document.body.innerText.includes('核分笔误测试')`)))

  await click('返回本场排名')
  await sleep(300)
  const withPreview = await evalJs(`(document.body.innerText.match(/3[0-9]{2}(\\.[0-9]+)?/g) || []).join(',')`)
  log.push('预览模式下页面总分数字: ' + withPreview)

  // 关闭试算预览
  await evalJs(`[...document.querySelectorAll('input[type=checkbox]')][0].click()`)
  await sleep(300)
  const noPreview = await evalJs(`document.body.innerText.includes('338')`)
  log.push('关闭预览后仍能看到原总分 338: ' + noPreview)

  // 确认本场
  await click('确认本场')
  await sleep(300)
  log.push('确认后状态已复核: ' + (await evalJs(`document.body.innerText.includes('已复核')`)))
  const store = await evalJs(`JSON.parse(localStorage.getItem('debate-review-v1'))`)
  log.push('更正已 applied: ' + store.scenarios.s1.corrections.every((c) => c.applied))
  log.push('m11 review=confirmed: ' + (store.scenarios.s1.reviews.m11 === 'confirmed'))
  log.push('m12 review 未受影响仍 pending: ' + (store.scenarios.s1.reviews.m12 === 'pending'))

  // 改共用规则 → m12 应变 recheck，m11 保持 confirmed
  const ruleInput = await evalJs(`
    (() => {
      const inp = [...document.querySelectorAll('input[type=number]')][2] // 最少有效评委份数
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(inp, '3'); inp.dispatchEvent(new Event('input', { bubbles: true }))
      return inp.value
    })()
  `)
  await sleep(300)
  const store2 = await evalJs(`JSON.parse(localStorage.getItem('debate-review-v1'))`)
  log.push('规则已改为 minValidJudges=3: ' + (store2.scenarios.s1.rules.minValidJudges === 3))
  log.push('已复核的 m11 保持 confirmed: ' + (store2.scenarios.s1.reviews.m11 === 'confirmed'))
  log.push('未复核的 m12 标为 recheck: ' + (store2.scenarios.s1.reviews.m12 === 'recheck'))
} catch (e) {
  log.push('ERROR: ' + e.message)
}
console.log(log.join('\n'))
ws.close()
chrome.kill()
process.exit(0)
