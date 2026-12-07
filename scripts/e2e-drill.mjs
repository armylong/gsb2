/**
 * 零依赖 CDP 冒烟脚本：在真·无头 Chrome 里把离开规则点一遍。
 * 用法：node scripts/e2e-drill.mjs
 * 前置：Chrome 已以 --remote-debugging-port=9222 启动，dev server 在 5173。
 */
const BASE = 'http://localhost:5199'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const ver = await (await fetch('http://localhost:9222/json/version')).json()
const ws = new WebSocket(ver.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const events = []
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data)
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg)
    pending.delete(msg.id)
  } else if (msg.method) {
    events.push(msg)
  }
}
await new Promise((r) => (ws.onopen = r))

function send(method, params = {}) {
  const mid = ++id
  ws.send(JSON.stringify({ id: mid, method, params }))
  return new Promise((resolve) => pending.set(mid, resolve))
}
function waitFor(predicate, timeout = 4000) {
  const start = Date.now()
  return new Promise((resolve, reject) => {
    const tick = () => {
      const hit = events.find((e) => predicate(e))
      if (hit) return resolve(hit)
      if (Date.now() - start > timeout) return reject(new Error('waitFor timeout: ' + predicate.toString().slice(0, 80)))
      setTimeout(tick, 30)
    }
    tick()
  })
}

const { result: target } = await send('Target.createTarget', { url: 'about:blank' })
const sessionId = (await send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).result.sessionId
function ssend(method, params) {
  const mid = ++id
  ws.send(JSON.stringify({ id: mid, sessionId, method, params }))
  return new Promise((resolve) => pending.set(mid, resolve))
}
await ssend('Page.enable')
await ssend('Runtime.enable')
await ssend('Page.navigate', { url: BASE + '/' })
await waitFor((e) => e.sessionId === sessionId && e.method === 'Page.loadEventFired', 8000)
// 清掉上一轮演练写入 localStorage 的已保存版本，再刷新让 store 用种子数据重建
await evalJs(`localStorage.removeItem('draft-leave-drill:v1')`)
await ssend('Page.navigate', { url: BASE + '/' })
await sleep(400)

async function evalJs(expr) {
  // 每次评估放进独立函数作用域，避免多次 evaluate 之间 const/let 重名冲突。
  // 语句块（const/let/var/return 开头）原样放入；表达式语句自动 return 取值。
  const trimmed = expr.trimStart()
  const isStatement = /^(const|let|var|return|if|for|while|switch|try|await)\b/.test(trimmed)
  const wrapped = isStatement
    ? `(() => { ${expr} })()`
    : `(() => { return ( ${expr} ); })()`
  const r = await ssend('Runtime.evaluate', { expression: wrapped, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails) throw new Error('JS error: ' + JSON.stringify(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text))
  return r.result.result.value
}
async function click(selector) {
  // 统一用页面内 .click()：会派发真实 MouseEvent 并冒泡，Vue 事件与路由守卫照常工作。
  // 不用 CDP 坐标点击，是因为 SPA 重渲染后 DOM.getBoxModel 可能返回旧布局坐标。
  const ok = await evalJs(`
    return (async () => {
      for (let i = 0; i < 50; i++) {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (el) { el.click(); return true; }
        await new Promise(r => setTimeout(r, 50));
      }
      return false;
    })()
  `)
  if (!ok) throw new Error('not found: ' + selector)
}
const path = () => evalJs('location.pathname')
const dialogVisible = () => evalJs(`!!document.querySelector('.dialog-mask')`)
const dialogText = () => evalJs(`document.querySelector('.dialog')?.innerText ?? ''`)
const logs = () => evalJs(`[...document.querySelectorAll('.drill-logs li .log-text')].map(n=>n.textContent)`)
const setMode = (mode) =>
  evalJs(`
    const btn = [...document.querySelectorAll('.mode-group .btn')].find((b) => b.textContent.includes(
      '${mode === 'success' ? '成功' : mode === 'slow' ? '慢回' : '失败'}'));
    btn.click();
    return btn.textContent;
  `)
const results = []
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond, extra: String(extra) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`)
}

// 模式切换统一走 setMode()（直接点控制台按钮，不依赖会被整页刷新清掉的 window 挂载）

// ---------- 场景 0：直达编辑区 ----------
await ssend('Page.navigate', { url: BASE + '/drafts/b' })
await sleep(300)
check('0. 直达 /drafts/b', (await path()) === '/drafts/b', await path())

// ---------- 场景 1：无改动直接离开不弹窗 ----------
await click('.jump-links .link-btn') // 页内跳草稿的第一个链接
await sleep(200)
check('1. 干净状态离开直接放行', (await path()) !== '/drafts/b' && !(await dialogVisible()), await path())

// ---------- 场景 2：改动后离开被拦，弹窗出现 ----------
const draftId = (await path()).split('/').pop()
await evalJs(`
  const ta = document.querySelector('#draft-textarea');
  ta.focus();
  ta.value = ta.value + '【场景2改动】';
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  return ta.value.length;
`)
await sleep(100)
await click('.crumb-link') // 面包屑回目录
await sleep(150)
check('2. 有改动点面包屑被拦截弹窗', (await dialogVisible()) === true)
check('2b. 弹窗显示将要去哪(目录页)', (await dialogText()).includes('目录页'), (await dialogText()).split('\n').slice(0, 3).join(' | '))

// ---------- 场景 3：留下 → 还原，URL 不变，无新历史 ----------
const histBefore = await evalJs('history.state.position')
await evalJs(`[...document.querySelectorAll('.dialog-actions .btn')].find(b=>b.textContent.includes('留下')).click()`)
await sleep(150)
const histAfter = await evalJs('history.state.position')
check('3. 留下后弹窗关闭、URL 不变', !(await dialogVisible()) && (await path()) === `/drafts/${draftId}`, await path())
check('3b. 留下不产生历史条目', histBefore === histAfter, `${histBefore} -> ${histAfter}`)

// ---------- 场景 4：改回原值 → 直接放行不弹窗 ----------
await evalJs(`
  const ta = document.querySelector('#draft-textarea');
  ta.value = ta.value.replace('【场景2改动】', '');
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  return ta.value.length;
`)
await sleep(100)
await click('.crumb-link')
await sleep(150)
check('4. 改回已保存原值后直接放行', (await path()) === '/' && !(await dialogVisible()), await path())

// ---------- 场景 5：保存失败 → 原稿/编辑稿都在，可重试，重试成功后离开 ----------
await ssend('Page.navigate', { url: BASE + '/drafts/a' })
await sleep(300)
await setMode('fail')
await evalJs(`
  const ta = document.querySelector('#draft-textarea');
  ta.focus(); ta.value = ta.value + '【失败演练】';
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  return ta.value.length;
`)
await sleep(100)
await click('.jump-links .link-btn')
await sleep(150)
check('5. 弹窗出现', await dialogVisible())
await evalJs(`[...document.querySelectorAll('.dialog-actions .btn')].find(b=>b.textContent.includes('保存后离开')).click()`)
await sleep(900) // fail 模式 0.6s
const dlg = await dialogText()
check('5b. 保存失败态展示原因', dlg.includes('保存失败') && dlg.includes('模拟服务端返回 500'))
check('5c. 失败后原稿与编辑稿都可核对', dlg.includes('【失败演练】') && dlg.includes('这是草稿 A 的已保存版本'))
// 切成功模式后重试
await setMode('success')
await evalJs(`[...document.querySelectorAll('.dialog-actions .btn')].find(b=>b.textContent.includes('重试保存')).click()`)
await sleep(1100)
check('5d. 重试成功后落实离开', !(await dialogVisible()) && (await path()) !== '/drafts/a', await path())
// 刷新恢复已保存版本
await ssend('Page.navigate', { url: BASE + '/drafts/a' })
await sleep(300)
const restored = await evalJs(`document.querySelector('#draft-textarea').value`)
check('5e. 刷新后恢复的是已保存版本(含演练内容)', restored.includes('【失败演练】'))

// ---------- 场景 6：慢回保存途中连点两个去处 → 只看到一个目标、只落实一次离开 ----------
await setMode('slow')
await evalJs(`
  const ta = document.querySelector('#draft-textarea');
  ta.value = ta.value + '【慢回改动】';
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  return ta.value.length;
`)
await sleep(100)
const jumpLinks = await evalJs(`[...document.querySelectorAll('.jump-links .link-btn')].map(a=>a.textContent)`)
await click('.jump-links .link-btn') // 第一个去处
await sleep(150)
check('6. 第一个去处被拦截', await dialogVisible())
// 保存
await evalJs(`[...document.querySelectorAll('.dialog-actions .btn')].find(b=>b.textContent.includes('保存后离开')).click()`)
await sleep(300)
// 保存途中点第二个去处（弹窗在，直接点页面链接会被遮罩挡住，用程序触发链接 click 模拟用户点击）
const secondTarget = await evalJs(`document.querySelectorAll('.jump-links .link-btn')[1].getAttribute('href')`)
await evalJs(`document.querySelectorAll('.jump-links .link-btn')[1].click()`)
await sleep(200)
const dlg2 = await dialogText()
check('6b. 保存途中改向后仍只有一个弹窗、显示新目标', (await dialogVisible()) && dlg2.includes(secondTarget.split('/').pop() === 'b' ? '草稿 B' : '草稿 C'), secondTarget)
const recentLogs = await logs()
check('6c. 日志记录“改向、只落实一次离开”', recentLogs.some((t) => t.includes('改向') && t.includes('只落实一次离开')))
await sleep(2600) // 等慢回结束
check('6d. 慢回结束后只落实一次离开，到达第二目标', !(await dialogVisible()) && (await path()) === secondTarget, await path())

// ---------- 场景 7：迟到结果不影响新页（必须在同一会话内用应用内导航，整页刷新会重置模块状态） ----------
await click('.breadcrumb .crumb-link') // 先回目录（当前页已干净）
await sleep(200)
await evalJs(`window.__drillPush('/drafts/c')`)
await sleep(300)
const beforeText = await evalJs(`document.querySelector('#draft-textarea').value`)
// 注入迟到结果（按钮在控制台），随后立刻用应用内链接切走
await evalJs(`[...document.querySelectorAll('.drill-row .btn')].find(b=>b.textContent.includes('注入迟到')).click()`)
await sleep(100)
await click('.jump-links .link-btn') // 干净状态，直接放行到另一草稿
await sleep(2200) // 等迟到结果回来
const afterText = await evalJs(`document.querySelector('#draft-textarea').value`)
const logs7 = await logs()
check(
  '7. 迟到结果被会话校验丢弃、新页内容不变',
  afterText.length > 0 && afterText !== beforeText && logs7.some((t) => t.includes('迟到') && t.includes('丢弃'))
)
check('7b. 已切换到别的草稿', (await path()) !== '/drafts/c', await path())

// ---------- 场景 8：浏览器后退被拦 + 留下（应用内导航累积历史，再触发真实 history.back） ----------
await click('.breadcrumb .crumb-link') // 回目录
await sleep(200)
await evalJs(`window.__drillPush('/drafts/a')`) // 目录进草稿 A
await sleep(300)
await click('.jump-links .link-btn') // A 干净，跳到 B
await sleep(300)
await evalJs(`
  const ta = document.querySelector('#draft-textarea');
  ta.value = ta.value + '【后退演练】';
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  return ta.value.length;
`)
await sleep(100)
await evalJs('history.back()')
await sleep(300)
const dlg8 = await dialogText()
check('8. 浏览器后退同样被守卫拦截', (await dialogVisible()) && dlg8.includes('浏览器后退'))
check('8b. 弹窗目标是后退目的地(草稿A)', dlg8.includes('草稿 A'))
await evalJs(`[...document.querySelectorAll('.dialog-actions .btn')].find(b=>b.textContent.includes('留下')).click()`)
await sleep(200)
check('8c. 留下后仍在草稿 B、历史位置不变', (await path()) === '/drafts/b' && !(await dialogVisible()), await path())
// 再次后退，这次丢弃离开
await evalJs(`
  const ta = document.querySelector('#draft-textarea');
  ta.value = ta.value + '【后退演练2】';
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  return ta.value.length;
`)
await sleep(100)
await evalJs('history.back()')
await sleep(300)
await evalJs(`[...document.querySelectorAll('.dialog-actions .btn')].find(b=>b.textContent.includes('丢弃并离开')).click()`)
await sleep(300)
check('8d. 丢弃后按原方向落实后退到 A', (await path()) === '/drafts/a', await path())

// ---------- 场景 9：丢弃不落库（应用内跳到 B 核对已保存版本） ----------
await evalJs(`window.__drillPush('/drafts/b')`)
await sleep(300)
const bText = await evalJs(`document.querySelector('#draft-textarea').value`)
check('9. 丢弃的改动没有写进已保存版本', !bText.includes('【后退演练2】'))

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
ws.close()
process.exit(failed.length ? 1 : 0)
