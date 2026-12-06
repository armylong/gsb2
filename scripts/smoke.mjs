/**
 * 真实浏览器冒烟脚本(不依赖 playwright 库, 直接用 chrome-headless-shell 的 CDP)。
 * 用法: node scripts/smoke.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const CHROME =
  process.env.CHROME_BIN ||
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell`
const URL = process.env.SMOKE_URL || 'http://localhost:5199/'
// 用随机临时端口, 避免和机器上已存在的 chrome 调试端口冲突
const PORT = 10000 + Math.floor(Math.random() * 40000)
const profileDir = '/tmp/decimal-smoke-profile'
rmSync(profileDir, { recursive: true, force: true })
mkdirSync(profileDir, { recursive: true })

const chrome = spawn(
  CHROME,
  [
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profileDir}`,
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    'about:blank',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
)

const results = []
function check(name, cond, detail = '') {
  results.push({ name, ok: Boolean(cond), detail })
  console.log(`${cond ? '✓' : '×'} ${name}${detail ? ` — ${detail}` : ''}`)
}

async function cdpJson(path) {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`)
  return res.json()
}

let ws
let msgId = 0
const pending = new Map()
function send(method, params = {}) {
  const id = ++msgId
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id)
        reject(new Error(`CDP timeout: ${method}`))
      }
    }, 5000)
  })
}

async function evalJs(expression) {
  const r = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })
  // 容错: 个别 chrome 版本信封层级不同, 统一挖到 RemoteObject
  const remote = r?.result ?? r
  if (remote?.exceptionDetails) {
    const ed = remote.exceptionDetails
    const text = ed.exception?.description || ed.text || JSON.stringify(ed)
    throw new Error('JS exception: ' + text)
  }
  return remote?.value
}

/** 聚焦并清空目标输入框(全选后 Delete, 再用 Backspace 兜底) */
async function clearInput(selector) {
  await evalJs(`${selector}.focus()`)
  await evalJs(`${selector}.setSelectionRange(0, ${selector}.value.length)`)
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46,
  })
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46,
  })
  for (let k = 0; k < 12; k++) {
    const len = await evalJs(`${selector}.value.length`)
    if (!len) break
    await pressKey('Backspace', 'Backspace', 8)
  }
  await sleep(60)
}

/** 用 CDP 真实键入文本, 走完整的 beforeinput/input 事件链 */
async function typeText(selector, text) {
  await evalJs(`${selector}.focus()`)
  await send('Input.insertText', { text })
  await sleep(80)
}

/** 真实按键(用于方向键微调) */
async function pressKey(key, code, vk) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk })
  await sleep(60)
}

async function main() {
  // 等 devtools 端口
  for (let i = 0; i < 40; i++) {
    try {
      await cdpJson('/json/version')
      break
    } catch {
      await sleep(250)
    }
  }
  // page 目标注册可能更晚, 轮询直到出现
  let tabs = []
  for (let i = 0; i < 40; i++) {
    tabs = await cdpJson('/json/list')
    if (tabs.some((t) => t.type === 'page')) break
    await sleep(250)
  }
  const page = tabs.find((t) => t.type === 'page')
  if (!page) {
    throw new Error('CDP 没有 page 目标, 原始列表: ' + JSON.stringify(tabs))
  }
  const { WebSocket } = await import('ws').catch(() => ({ WebSocket: null }))
  if (!WebSocket) throw new Error('需要 ws 包, 但测试环境未安装')
  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message))
      else resolve(msg.result)
    }
  }

  await send('Page.enable')
  await send('Runtime.enable')
  await send('Page.navigate', { url: URL })
  await sleep(1500)

  // 1. 页面标题与两张表
  check('页面渲染出两张演示表', await evalJs(`document.querySelectorAll('.demo-card').length === 2`))
  check('存在复现面板', await evalJs(`!!document.querySelector('.test-panel')`))

  // 2. 点表/逗号表初始规范展示
  const dotVal = await evalJs(
    `document.querySelectorAll('.demo-form')[0].querySelector('input').value`,
  )
  check('点表初始值带千分位分组', dotVal === '1,234.5', dotVal)
  const commaVal = await evalJs(
    `document.querySelectorAll('.demo-form')[1].querySelector('input').value`,
  )
  check('逗号表初始值用逗号小数符', commaVal === '1.234,5', commaVal)

  // 复现面板里的主输入框(decimal-input 组件根节点内的第一个 input)
  const PLAY_INPUT = `document.querySelector('.test-panel .decimal-input input')`

  // 3. 敲键中间态: 清空后真实键入 "-", 原文保留且提示录入中
  await clearInput(PLAY_INPUT)
  await typeText(PLAY_INPUT, '-')
  const dashVal = await evalJs(`${PLAY_INPUT}.value`)
  const dashHint = await evalJs(`document.querySelector('.test-panel .decimal-input__hint')?.textContent || ''`)
  check('只打负号时原文保留且提示录入中', dashVal === '-' && dashHint.includes('录入中'), `${dashVal} | ${dashHint}`)

  // 4. 继续键入成分完整数字
  await clearInput(PLAY_INPUT)
  await typeText(PLAY_INPUT, '-0.01')
  check('完整数字进入校验通过态', await evalJs(`!document.querySelector('.test-panel .decimal-input').className.includes('is-range')`))

  // 5. 粘贴歧义
  await clearInput(PLAY_INPUT)
  await evalJs(`(() => {
    const input = ${PLAY_INPUT};
    input.focus();
    const dt = new DataTransfer();
    dt.setData('text/plain', '1.234');
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  })()`)
  await sleep(150)
  const panelShown = await evalJs(`!!document.querySelector('.test-panel .decimal-input__ambiguity')`)
  check('粘贴 1.234 弹出歧义选择', panelShown)
  const rawKept = await evalJs(`${PLAY_INPUT}.value`)
  check('歧义期间原文保留', rawKept === '1.234', rawKept)
  // 选第二个解释
  await evalJs(`document.querySelectorAll('.test-panel .ambiguity-btn')[1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))`)
  await sleep(200)
  const afterChoose = await evalJs(`${PLAY_INPUT}.value`)
  check('选择后按 1234 回填', afterChoose === '1234', afterChoose)

  // 6. 键盘步进跨零
  await clearInput(PLAY_INPUT)
  await typeText(PLAY_INPUT, '0.02')
  await evalJs(`${PLAY_INPUT}.focus()`)
  await pressKey('ArrowDown', 'ArrowDown', 40)
  await pressKey('ArrowDown', 'ArrowDown', 40)
  await pressKey('ArrowDown', 'ArrowDown', 40)
  const crossed = await evalJs(`${PLAY_INPUT}.value`)
  check('三次向下从 0.02 跨到 -0.01', crossed === '-0.01', crossed)
  await pressKey('ArrowUp', 'ArrowUp', 38)
  await pressKey('ArrowUp', 'ArrowUp', 38)
  await pressKey('ArrowUp', 'ArrowUp', 38)
  const back = await evalJs(`${PLAY_INPUT}.value`)
  check('三次向上精确回到 0.02(无浮点漂移)', back === '0.02', back)

  // 7. 失焦规范化 / 聚焦回编辑态
  await evalJs(`${PLAY_INPUT}.blur()`)
  await sleep(100)
  const blurred = await evalJs(`${PLAY_INPUT}.value`)
  check('失焦显示规范分组值', blurred === '0.02', blurred)
  await evalJs(`${PLAY_INPUT}.focus()`)
  await sleep(100)
  const focused = await evalJs(`${PLAY_INPUT}.value`)
  check('聚焦回到无分组可编辑文本', focused === '0.02', focused)

  // 8. 三类错误样式可区分
  await clearInput(PLAY_INPUT)
  await typeText(PLAY_INPUT, '1.2345')
  const clsPrecision = await evalJs(`document.querySelector('.test-panel .decimal-input').className`)
  check('超精度样式类 is-precision', clsPrecision.includes('is-precision'), clsPrecision)
  await clearInput(PLAY_INPUT)
  await typeText(PLAY_INPUT, '9999')
  const clsRange = await evalJs(`document.querySelector('.test-panel .decimal-input').className`)
  check('超范围样式类 is-range', clsRange.includes('is-range'), clsRange)
  // 步长: 试验框精度 2、步长 0.01。任意 2 位小数都落在 0.01 网格上,
  // 所以这里验证网格内的值通过; "精度满足但步长不合"的分离场景由组件单测
  // (precision=3 + step=0.01 时输入 0.015 => is-step)覆盖。
  await clearInput(PLAY_INPUT)
  await typeText(PLAY_INPUT, '0.03')
  const clsStepOk = await evalJs(`document.querySelector('.test-panel .decimal-input').className`)
  check('落在步长网格上的值通过校验', clsStepOk.includes('is-ok'), clsStepOk)

  // 9. 表单 reset 恢复
  await evalJs(`(() => {
    const form = document.querySelectorAll('.demo-form form')[0];
    form.dispatchEvent(new Event('reset', { bubbles: true }));
  })()`)
  await sleep(200)
  const resetVal = await evalJs(`document.querySelectorAll('.demo-form')[0].querySelector('input').value`)
  check('reset 后点表草稿恢复初始规范值', resetVal === '1,234.5', resetVal)

  // 10. 提交格式统一: 读两张表 modelValue 展示区
  const dotModel = await evalJs(`document.querySelectorAll('.demo-card .model-values pre')[0].textContent.replace(/\\s+/g,'')`)
  const commaModel = await evalJs(`document.querySelectorAll('.demo-card .model-values pre')[1].textContent.replace(/\\s+/g,'')`)
  check('两张表 modelValue 都是点号格式', dotModel.includes('1234.5') && commaModel.includes('1234.5'), `${dotModel} | ${commaModel}`)

  // 11. IME 组词: compositionstart 到 compositionend 之间不解析, 结束后才出状态
  const ROOT = `document.querySelector('.test-panel .decimal-input')`
  await clearInput(PLAY_INPUT)
  await evalJs(`${PLAY_INPUT}.focus()`)
  await evalJs(`${PLAY_INPUT}.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))`)
  await evalJs(`(() => { const i=${PLAY_INPUT}; const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; s.call(i,'1.2'); i.dispatchEvent(new Event('input',{bubbles:true})); })()`)
  await sleep(100)
  const classDuringComposition = await evalJs(`${ROOT}.className`)
  check('IME 组词期间状态停留在 empty(不解析)', classDuringComposition.includes('is-empty'), classDuringComposition)
  await evalJs(`${PLAY_INPUT}.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))`)
  await sleep(100)
  const classAfterComposition = await evalJs(`${ROOT}.className`)
  check('IME 组词结束后正常解析为 ok', classAfterComposition.includes('is-ok'), classAfterComposition)

  // 12. 同表两处金额独立: 改 A 不影响 B
  const form0Inputs = `document.querySelectorAll('.demo-form')[0].querySelectorAll('input')`
  const beforeB = await evalJs(`${form0Inputs}[1].value`)
  await clearInput(`${form0Inputs}[0]`)
  await typeText(`${form0Inputs}[0]`, '50')
  await sleep(100)
  const afterA = await evalJs(`${form0Inputs}[0].value`)
  const afterB = await evalJs(`${form0Inputs}[1].value`)
  check('改金额 A 后 A 已更新', afterA === '50', afterA)
  check('金额 B 保持独立不变', afterB === beforeB, `before=${beforeB} after=${afterB}`)

  // 13. 临时换显示习惯: 点表切到逗号习惯, 数值(modelValue)不变只改展示
  const card0 = `document.querySelectorAll('.demo-card')[0]`
  await evalJs(`${card0}.querySelectorAll('.chip')[2].click()`)
  await sleep(150)
  const switchedDisplay = await evalJs(`${form0Inputs}[0].value`)
  const switchedModel = await evalJs(`${card0}.querySelector('.model-values pre').textContent.replace(/\\s+/g,'')`)
  check('临时切逗号习惯后展示用逗号小数符', switchedDisplay === '50', switchedDisplay)
  check('切换习惯不改 modelValue 数值', switchedModel.includes('"amountA":"50"'), switchedModel)
  // 切回默认
  await evalJs(`${card0}.querySelectorAll('.chip')[0].click()`)
  await sleep(100)
}

try {
  await main()
} catch (err) {
  check('冒烟脚本执行', false, err.message)
  console.error(err)
} finally {
  ws?.close()
  chrome.kill()
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
process.exit(failed.length ? 1 : 0)
