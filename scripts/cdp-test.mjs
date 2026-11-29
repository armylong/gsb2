/**
 * 通过 CDP 驱动真实 Chrome 验证关键交互（无第三方依赖，Node 内置 WebSocket）。
 * 先以 --remote-debugging-port=9222 启动 Chrome 再运行本脚本。
 * FracText 分子分母分两个 span，读取时手动拼回 n/d。
 */
const base = 'http://127.0.0.1:9222'
const results = []
function check(name, cond, detail = '') {
  results.push([name, cond])
  console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : '  ' + detail}`)
}

async function connect() {
  const list = await (await fetch(`${base}/json/list`)).json()
  // 精确匹配本应用，避免调试浏览器里还有其它标签页时连错
  const page = list.find(t => t.type === 'page' && t.url.includes('5174'))
    ?? list.find(t => t.type === 'page')
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  let id = 0
  const pending = new Map()
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  socket.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id)
      pending.delete(msg.id)
      msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result)
    }
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id
    pending.set(mid, { resolve, reject })
    socket.send(JSON.stringify({ id: mid, method, params }))
  })
  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', {
      expression: expr, returnByValue: true, awaitPromise: true,
    })
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || 'eval error')
    }
    return r.result.value
  }
  const sleep = (ms) => new Promise(r => setTimeout(r, ms))
  // 拼回某个 FracText 元素的分数值
  const fracOf = async (selector) => evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return 'NOEL';
    const whole = el.querySelector('.frac__whole')?.textContent ?? '';
    const num = el.querySelector('.frac__num')?.textContent ?? '';
    const den = el.querySelector('.frac__den')?.textContent ?? '';
    return num ? whole + num + '/' + den : whole;
  })()`)
  return { send, evalJs, sleep, fracOf, close: () => socket.close() }
}

async function main() {
  const cdp = await connect()
  const { send, evalJs, sleep, fracOf } = cdp
  await send('Page.enable')
  await send('Page.navigate', { url: 'http://127.0.0.1:5174/' })
  await sleep(1500)
  // 清掉历史测试遗留的持久化状态，保证从干净板面开始
  await evalJs(`localStorage.removeItem('fraction-area-board-v1')`)
  await send('Page.navigate', { url: 'http://127.0.0.1:5174/' })
  await sleep(2000)

  check('初始渲染含交叠读数', await evalJs(`document.body.innerText.includes('交叠（紫）')`))

  // ---- 交互1：对不齐弹窗 ----
  console.log('\n— 对不齐弹窗 —')
  await evalJs(`document.querySelectorAll('.stepper .btn')[0].click()`) // 竖 5→4
  await sleep(400)
  const modal = await evalJs(`document.body.innerText.includes('旧边界与新格线对不上')`)
  check('5→4 等分弹出对不齐窗', modal)
  if (modal) {
    const diffs = await evalJs(`[...document.querySelectorAll('.edge-table .diff')].map(e=>e.textContent)`)
    // 两条边 × 左右两列 = 4 个精确差值，且都是分数
    check('弹窗给出 4 个精确相差分数', diffs.length === 4 && diffs.every(d => d.includes('/')), JSON.stringify(diffs))
    check('差值包含 1/20（1/4−1/5 的精确差）', diffs.includes('1/20'), JSON.stringify(diffs))
    const boundaries = await evalJs(
      `[...document.querySelectorAll('.edge-table td .bad .frac, .edge-table td .frac.bad')].map(el => {
        const n=el.querySelector('.frac__num')?.textContent, d=el.querySelector('.frac__den')?.textContent;
        const w=el.querySelector('.frac__whole')?.textContent;
        return n ? n+'/'+d : w;
      })`)
    // 兜底：旧边界在每行第一列
    const boundaries2 = await evalJs(
      `[...document.querySelectorAll('.edge-table tbody tr')].map(tr => {
        const el = tr.querySelector('td:first-child .frac');
        const n=el.querySelector('.frac__num')?.textContent, d=el.querySelector('.frac__den')?.textContent;
        const w=el.querySelector('.frac__whole')?.textContent;
        return n ? n+'/'+d : w;
      })`)
    // 初始蓝选为连续 3 格，边界 1/5 与 3/5（4 等分时都对不上）
    check('弹窗列出旧边界 1/5 与 3/5',
      boundaries2.includes('1/5') && boundaries2.includes('3/5'),
      JSON.stringify(boundaries) + ' / ' + JSON.stringify(boundaries2))
    await evalJs(`[...document.querySelectorAll('.edge-table input')].find(i=>i.value==='lo').click()`)
    await sleep(100)
    await evalJs(`[...document.querySelectorAll('.modal__btns .btn')].find(b=>b.textContent==='确定').click()`)
    await sleep(300)
    check('确定后弹窗关闭', !(await evalJs(`document.body.innerText.includes('旧边界与新格线对不上')`)))
    check('等分数变成 4',
      (await evalJs(`document.querySelectorAll('.ctl__head b')[0].textContent`)) === '4')
  }

  // ---- 交互2：缩框裁边（固定面积）----
  console.log('\n— 缩框裁边 —')
  await evalJs(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('重置板面')).click()`)
  await sleep(300)
  await evalJs(`document.querySelectorAll('.presets .chip')[0].click()`) // 宽 1/2
  await sleep(400)
  let txt = await evalJs(`document.body.innerText`)
  check('缩到 1/2 出现裁边提示', txt.includes('被裁掉'))
  const cutFrac = await fracOf('.clip-note .bad .frac')
  check('裁掉量精确为 1/10', cutFrac === '1/10', cutFrac)

  // ---- 交互2b：比例缩放不裁边（重置后干净状态再切模式）----
  await evalJs(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('重置板面')).click()`)
  await sleep(300)
  await evalJs(`[...document.querySelectorAll('.mode-switch .btn')].find(b=>b.textContent.includes('按比例')).click()`)
  await sleep(200)
  await evalJs(`document.querySelectorAll('.presets .chip')[3].click()`) // 宽 3/4
  await sleep(300)
  txt = await evalJs(`document.body.innerText`)
  check('比例缩放模式无裁边', !txt.includes('被裁掉'))
  const vFrac = await fracOf('.readout .row-blue td:last-child .frac')
  check('比例缩放后蓝选占比不变 2/5', vFrac === '2/5', vFrac)

  // ---- 交互3：小片并集与框外 ----
  console.log('\n— 透明小片 —')
  await evalJs(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('重置板面')).click()`)
  await sleep(300)
  await evalJs(`document.querySelectorAll('.presets .chip')[8].click()`) // 边长 1/4
  await sleep(300)
  txt = await evalJs(`document.body.innerText`)
  check('加入小片显示并集面积', txt.includes('小片并集总面积'))
  // 框外为 0 时没有 .bad，直接读"框外"后的分数
  const outsideLine = await evalJs(`
    [...document.querySelectorAll('.result-line')].map(e=>e.textContent).find(t=>t.includes('框外')) || ''`)
  check('小片在框内，框外读数为 0', /框外[\s\S]*0/.test(outsideLine), outsideLine)
  await evalJs(`[...document.querySelectorAll('.tile-row .btn')].find(b=>b.textContent==='翻转').click()`)
  await sleep(200)
  check('翻转后出现已翻转标记', await evalJs(`document.body.innerText.includes('已翻转')`))
  const tileCount = await evalJs(`document.querySelectorAll('.board-svg .tile-label').length`)
  check('SVG 中确实渲染了小片', tileCount >= 1, String(tileCount))

  // ---- 交互4：历史回退/重做（用 SVG 小片数量判断，不受答案收起影响）----
  console.log('\n— 历史回退 —')
  // 当前历史：重置 → 加小片 → 翻转，共 3 步
  const histLen = await evalJs(`document.querySelectorAll('.history__item').length`)
  // 第一次 undo 撤销翻转：小片还在，但"已翻转"标记消失
  await evalJs(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('退一步')).click()`)
  await sleep(300)
  check('第一次 undo 撤销翻转（小片仍在）',
    (await evalJs(`document.querySelectorAll('.board-svg .tile-label').length`)) >= 1 &&
    !(await evalJs(`document.body.innerText.includes('已翻转')`)))
  // 第二次 undo 撤销加小片：小片消失
  await evalJs(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('退一步')).click()`)
  await sleep(300)
  const idx = await evalJs(`
    [...document.querySelectorAll('.history__item')]
      .findIndex(i => i.classList.contains('history__item--current'))`)
  check('两次 undo 后指针回到重置步', idx === 0, `idx=${idx} len=${histLen}`)
  check('两次 undo 后 SVG 小片消失',
    (await evalJs(`document.querySelectorAll('.board-svg .tile-label').length`)) === 0)
  // 重做两步，小片回来
  await evalJs(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('重做')).click()`)
  await sleep(200)
  await evalJs(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('重做')).click()`)
  await sleep(300)
  check('重做后 SVG 小片回来',
    (await evalJs(`document.querySelectorAll('.board-svg .tile-label').length`)) >= 1)
  const exprCount = await evalJs(`document.querySelectorAll('.history__expr').length`)
  check('每个历史步都留了面积式', exprCount === histLen, `${exprCount} vs ${histLen}`)

  // ---- 交互5：练习位 + 答案收起 + 持久化 ----
  console.log('\n— 练习位 —')
  await evalJs(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('新学生练习')).click()`)
  await sleep(400)
  check('新练习位默认收起答案', await evalJs(`document.body.innerText.includes('结果已收起')`))
  const slotCount = await evalJs(`document.querySelectorAll('.slot-tab').length`)
  check('练习位数量增加', slotCount >= 2, String(slotCount))
  // 切回第一个练习位（结构索引，不依赖名称）
  await evalJs(`document.querySelectorAll('.slotbar__tabs .slot-tab')[0].click()`)
  await sleep(300)
  const saved = await evalJs(`JSON.parse(localStorage.getItem('fraction-area-board-v1'))`)
  check('localStorage 持久化多练习位', !!saved && saved.slots.length >= 2)
  check('第一个练习位的小片状态被保留',
    saved.slots[0].board.tiles.length >= 1)

  // ---- 交互6：全程无小数 ----
  console.log('\n— 精确分数 —')
  const noDecimal = await evalJs(`
    ![...document.querySelectorAll('.readout td, .badge, .edge-label, .tile-label')]
      .some(e => /\\d+\\.\\d+/.test(e.textContent))`)
  check('所有读数无近似小数', noDecimal)

  cdp.close()
  const failed = results.filter(r => !r[1]).length
  console.log(`\n浏览器交互结果: ${results.length - failed} 通过, ${failed} 失败`)
  process.exit(failed ? 1 : 0)
}

main().catch(e => { console.error('FATAL', e); process.exit(1) })
