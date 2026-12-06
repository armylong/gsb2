// CDP 交互冒烟：真实点击编辑/重排/基线/素材库，检查 Vue 运行时无报错
const base = 'http://localhost:9333'
const target = await (await fetch(`${base}/json/new?http://localhost:5175/`, { method: 'PUT' })).json()
const ws = new WebSocket(target.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const errors = []

const send = (method: string, params: Record<string, unknown> = {}) =>
  new Promise((resolve) => {
    const mid = ++id
    pending.set(mid, resolve)
    ws.send(JSON.stringify({ id: mid, method, params }))
  })

ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data as string)
  if (msg.id && pending.has(msg.id)) pending.get(msg.id)(msg.result)
  if (msg.method === 'Runtime.exceptionThrown') {
    errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text)
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    errors.push('console.error: ' + msg.params.args.map((a: { value?: string }) => a.value).join(' '))
  }
})

await new Promise((r) => ws.addEventListener('open', r))
await send('Runtime.enable')
await send('Page.enable')
await new Promise((r) => setTimeout(r, 1500))

const evalJs = async (expr: string) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) errors.push('eval: ' + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text))
  return r.result?.value
}

const click = async (selector: string) =>
  evalJs(`document.querySelector(${JSON.stringify(selector)})?.click() ?? 'NOT_FOUND'`)

const results = await evalJs(`(() => {
  const out = {}
  out.initialCards = document.querySelectorAll('.course-card').length
  out.transcriptRows = document.querySelectorAll('.transcript-row').length
  out.issueChips = document.querySelectorAll('.issue-chip').length
  return out
})()`)
console.log('初始渲染:', JSON.stringify(results))

// 1. 打开第一张卡片的编辑抽屉
await click('.course-card .icon-btn[title="编辑这张卡片"]')
await new Promise((r) => setTimeout(r, 200))
const editorOpen = await evalJs(`!!document.querySelector('.drawer')`)
console.log('编辑抽屉打开:', editorOpen)

// 在抽屉里改标题（走 reactive 表单）
await evalJs(`(() => {
  const input = document.querySelector('#f-title')
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  setter.call(input, '课文导入：水循环（已校对）')
  input.dispatchEvent(new Event('input', { bubbles: true }))
})()`)
await new Promise((r) => setTimeout(r, 200))
const titleChanged = await evalJs(`document.querySelector('.course-card h3')?.textContent`)
console.log('编辑后标题:', titleChanged)
await click('.drawer-foot .btn.primary')

// 2. 下移第一张卡片（重排）
const orderBefore = await evalJs(`[...document.querySelectorAll('.course-card h3')].map(e => e.textContent).join('|')`)
await click('.course-card .icon-btn[title="下移（调整阅读顺序）"]')
await new Promise((r) => setTimeout(r, 200))
const orderAfter = await evalJs(`[...document.querySelectorAll('.course-card h3')].map(e => e.textContent).join('|')`)
console.log('重排生效:', orderBefore !== orderAfter)

// 3. 保存基线并检查 diff 状态药丸
await click('.baseline-bar .btn.primary')
await new Promise((r) => setTimeout(r, 200))
const baselineChips = await evalJs(`document.querySelectorAll('.diff-chip').length`)
console.log('基线摘要芯片数:', baselineChips)

// 再下移一张 → 应出现挪位
await click('.course-card .icon-btn[title="下移（调整阅读顺序）"]')
await new Promise((r) => setTimeout(r, 200))
const movedPills = await evalJs(`document.querySelectorAll('.status-pill.moved').length`)
console.log('挪位标记数:', movedPills)

// 4. 切到素材库
await click('.tab-btn[role="tab"]:nth-child(2)')
await new Promise((r) => setTimeout(r, 200))
const assetCards = await evalJs(`document.querySelectorAll('.asset-card').length`)
const affectedBoxes = await evalJs(`document.querySelectorAll('.affected-box').length`)
console.log('素材卡片数:', assetCards, '影响面提示框数:', affectedBoxes)

// 5. 触发两个导出（headless 下下载不落盘，但能验证生成路径不抛错）
await click('.tab-btn[role="tab"]:nth-child(1)')
await new Promise((r) => setTimeout(r, 200))
await click('.header-actions .btn.primary')
await click('.header-actions .btn:not(.primary):not(.ghost-danger)')
await new Promise((r) => setTimeout(r, 300))

console.log('\n运行时错误:', errors.length ? errors : '无')
ws.close()
process.exit(errors.length ? 1 : 0)
