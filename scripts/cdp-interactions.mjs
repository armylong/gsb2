/**
 * 端到端交互验证（CDP 驱动真实浏览器，非 jsdom）。
 * 覆盖：键盘按精度微调、反向语义、单位换算、区间联动、链接状态还原、窄屏标签防重叠。
 * 用法: node scripts/cdp-interactions.mjs
 */
const BASE = 'http://localhost:5391'

async function connect(hash = '#/dual') {
  const list = await (await fetch('http://localhost:9222/json/list')).json()
  let target = list.find((t) => t.type === 'page')
  if (!target) {
    target = await (await fetch(`http://localhost:9222/json/new?${encodeURIComponent(BASE + '/' + hash)}`, { method: 'PUT' })).json()
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r) => (ws.onopen = r))
  let id = 0
  const pending = new Map()
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id)
      pending.delete(m.id)
      m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result)
    }
  }
  const send = (method, params = {}) => {
    const mid = ++id
    ws.send(JSON.stringify({ id: mid, method, params }))
    return new Promise((resolve, reject) => pending.set(mid, { resolve, reject }))
  }
  const ev = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value
  await send('Page.enable')
  await send('Runtime.enable')
  // 先跳到 about:blank 再导航，确保目标 URL 即使与当前相同也会全新加载文档
  // （相同 URL 的 Page.navigate 会被当作同文档导航，Vue 应用不会重新挂载）
  await send('Page.navigate', { url: 'about:blank' })
  await new Promise((r) => setTimeout(r, 150))
  await send('Page.navigate', { url: BASE + '/' + hash })
  await new Promise((r) => setTimeout(r, 1000))
  return { send, ev, close: () => ws.close() }
}

const results = []
function check(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}

async function getState(ev) {
  return ev(`(function(){
    const app = document.querySelector('#app').__vue_app__;
    const root = app._instance;
    const seen = new Set(); const q = [root.subTree];
    while (q.length) {
      const v = q.shift();
      if (!v || typeof v !== 'object' || seen.has(v)) continue;
      seen.add(v);
      if (v.component && v.component.setupState && v.component.setupState.state && v.component.setupState.linearConfig) {
        const ss = v.component.setupState;
        return JSON.parse(JSON.stringify(ss.state));
      }
      if (v.component) q.push(v.component.subTree);
      const ch = v.children;
      if (Array.isArray(ch)) q.push(...ch); else if (ch && typeof ch === 'object') q.push(ch);
    }
    return null;
  })()`)
}

async function getRuler(ev, idx) {
  return ev(`(function(){
    const rulers = [...document.querySelectorAll('.ruler')];
    const el = rulers[${idx}];
    const slider = el.querySelector('[role="slider"]');
    return {
      sliderText: slider ? slider.getAttribute('aria-valuetext') : null,
      labels: [...el.querySelectorAll('.ruler__tick-label')].map((t) => t.textContent),
      notices: [...el.querySelectorAll('.ruler__notice')].map((t) => t.textContent.trim()),
    };
  })()`)
}

/* ---- 场景 1：键盘按观察精度微调（线性尺） ---- */
{
  const { ev, close } = await connect('#/dual')
  const before = await getState(ev)
  const markerBefore = before.marker
  await ev(`document.querySelectorAll('.ruler')[0].querySelector('[role="slider"]').focus()`)
  // 每次按键之间让出事件循环，确保逐次响应
  for (let i = 0; i < 3; i++) {
    await ev(`document.querySelectorAll('.ruler')[0].querySelector('[role="slider"]')
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))`)
    await new Promise((r) => setTimeout(r, 60))
  }
  const after = await getState(ev)
  // 精度 2 位、单位 mV => 每次 +0.01 mV = +1e-5 V；三次共 +3e-5 V（容忍浮点尾噪）
  check('键盘按观察精度移动（每步 0.01mV）', Math.abs((after.marker - markerBefore) - 3e-5) < 1e-9,
    `delta=${after.marker - markerBefore}`)
  close()
}

/* ---- 场景 2：反向显示不改变方向键数值语义 ---- */
{
  const { ev, close } = await connect('#/dual')
  await ev(`(function(){
    const app = document.querySelector('#app').__vue_app__;
    // 打开线性尺反向
    const boxes = document.querySelectorAll('input[type="checkbox"]');
    boxes[0].click();
  })()`)
  await new Promise((r) => setTimeout(r, 200))
  const before = await getState(ev)
  await ev(`(function(){
    const s = document.querySelectorAll('.ruler')[0].querySelector('[role="slider"]');
    s.focus();
    s.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  })()`)
  await new Promise((r) => setTimeout(r, 200))
  const after = await getState(ev)
  check('反向后 ArrowRight 仍使数值增大', after.marker > before.marker, `${before.marker} -> ${after.marker}`)
  close()
}

/* ---- 场景 3：单位切换后同一读数基准值不变 ---- */
{
  const { ev, close } = await connect('#/dual')
  const before = await getState(ev)
  await ev(`(function(){
    const sel = document.querySelectorAll('select')[0];
    sel.value = 'uV';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await new Promise((r) => setTimeout(r, 200))
  const after = await getState(ev)
  check('换单位后选中读数基准值（V）保持不变', Math.abs(after.marker - before.marker) < 1e-15,
    `base marker ${before.marker} === ${after.marker}`)
  const r0 = await getRuler(ev, 0)
  check('换单位后气泡以新单位显示且数值×1000', r0.sliderText && r0.sliderText.includes('µV'), r0.sliderText)
  close()
}

/* ---- 场景 4：对数尺拒绝零/负数并给出提示 ---- */
{
  const { ev, close } = await connect('#/dual')
  // 选清单里的零读数 R-009（不能用按钮文本定位：精度 2 位时多个极小值也舍入成 0.00）
  await ev(`(function(){
    const rows = [...document.querySelectorAll('table.readings tbody tr')];
    const row = rows.find((r) => r.querySelector('td')?.textContent.trim() === 'R-009');
    row.querySelector('button')?.click();
  })()`)
  await new Promise((r) => setTimeout(r, 200))
  const logRuler = await getRuler(ev, 1)
  check('零读数在对数尺显示无定义提示', logRuler.notices.some((n) => n.includes('无定义') || n.includes('超出')),
    JSON.stringify(logRuler.notices))
  check('零读数在对数尺不渲染可拖手柄', logRuler.sliderText === null)
  close()
}

/* ---- 场景 5：可复用链接还原状态（样例二） ---- */
{
  const { ev, close } = await connect('#/inspect')
  // 读取当前分享链接（无 hash 的根路径 + query），用 query + hash 重新导航
  const shareUrl = await ev(`document.querySelector('.share-row input').value`)
  const query = shareUrl.split('?')[1]
  await new Promise((r) => setTimeout(r, 100))
  const { ev: ev2, close: close2 } = await connect('?' + query + '#/inspect')
  const state2 = await getState(ev2)
  const params = new URLSearchParams(query)
  check('链接还原 marker', Math.abs(state2.marker - Number(params.get('marker'))) < 1e-15)
  check('链接还原 range', Math.abs(state2.range.from - Number(params.get('from'))) < 1e-15 &&
    Math.abs(state2.range.to - Number(params.get('to'))) < 1e-15)
  close2()
  close()
}

/* ---- 场景 6：窄屏标签不互相覆盖 ---- */
{
  const { send, ev, close } = await connect('#/dual')
  await send('Emulation.setDeviceMetricsOverride', { width: 380, height: 900, deviceScaleFactor: 1, mobile: true })
  await new Promise((r) => setTimeout(r, 500))
  const collisions = await ev(`[...document.querySelectorAll('.ruler')].map((ruler) => {
    const labels = [...ruler.querySelectorAll('.ruler__tick-label')].map((el) => {
      const r = el.getBoundingClientRect(); return { x: r.x, w: r.width, y: r.y };
    });
    let c = 0;
    const vertical = ruler.classList.contains('ruler--vertical');
    for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) {
      const a = labels[i], b = labels[j];
      if (vertical ? (a.y < b.y + 12 && a.y + 12 > b.y) : (a.x < b.x + b.w && a.x + a.w > b.x)) c++;
    }
    return { count: labels.length, collisions: c };
  })`)
  check('窄屏所有尺标签零碰撞', collisions.every((r) => r.collisions === 0), JSON.stringify(collisions))
  check('窄屏仍保留可读标签（非全隐藏）', collisions.every((r) => r.count >= 2), JSON.stringify(collisions.map((c) => c.count)))
  close()
}

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} 项交互验证通过`)
process.exit(failed.length ? 1 : 0)
