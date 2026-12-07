/**
 * 基于 CDP 的组件验证脚本（项目自研工具，非测试依赖）。
 * 用法: node scripts/cdp-check.mjs <url>
 * 输出关键元素的几何信息、执行键盘微调，并在多种窗口宽度下重新测量。
 */

const base = process.argv[2] ?? 'http://localhost:5217/#/dual'
const list = await (await fetch('http://localhost:9222/json/list')).json()
let target = list.find((t) => t.type === 'page')
if (!target) {
  const created = await (
    await fetch(`http://localhost:9222/json/new?${encodeURIComponent(base)}`, { method: 'PUT' })
  ).json()
  target = created
}
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))

let id = 0
const pending = new Map()
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data)
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
  }
}
function send(method, params = {}) {
  const mid = ++id
  ws.send(JSON.stringify({ id: mid, method, params }))
  return new Promise((resolve, reject) => pending.set(mid, { resolve, reject }))
}
const evalJs = async (expression) =>
  (await send('Runtime.evaluate', { expression, returnByValue: true })).result.value

await send('Page.enable')
await send('Runtime.enable')
await send('Page.navigate', { url: base })
await new Promise((r) => setTimeout(r, 1200))

const measure = (width) =>
  evalJs(`(function(){
    const out = { width: window.innerWidth, rulers: [] };
    document.querySelectorAll('.ruler').forEach((ruler, ri) => {
      const rect = ruler.getBoundingClientRect();
      const labels = [...ruler.querySelectorAll('.ruler__tick-label')].map((el) => {
        const r = el.getBoundingClientRect();
        return { text: el.textContent, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) };
      });
      // 检查标签两两覆盖（横向尺标签同一行，比较 x 区间；纵向尺比较 y 区间）
      let collisions = 0;
      const vertical = ruler.classList.contains('ruler--vertical');
      for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) {
        const a = labels[i], b = labels[j];
        if (vertical) {
          if (a.y < b.y + 12 && a.y + 12 > b.y) collisions++;
        } else if (a.x < b.x + b.w && a.x + a.w > b.x) collisions++;
      }
      const overflow = [...ruler.querySelectorAll('.ruler__overflow:not([style*="display: none"])')]
        .filter((el) => getComputedStyle(el).display !== 'none')
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { text: el.textContent.trim().slice(0, 40), x: Math.round(r.x), leftOff: Math.round(r.x - rect.x) };
        });
      const bubble = (() => { const el = ruler.querySelector('.ruler__bubble'); if (!el) return null;
        const r = el.getBoundingClientRect(); return { text: el.textContent, x: Math.round(r.x), w: Math.round(r.width) }; })();
      const slider = ruler.querySelector('[role="slider"]');
      out.rulers.push({
        index: ri,
        vertical: ruler.classList.contains('ruler--vertical'),
        rulerRect: { x: Math.round(rect.x), w: Math.round(rect.width), h: Math.round(rect.height) },
        labelCount: labels.length,
        collisions,
        overflow,
        bubble,
        sliderText: slider ? slider.getAttribute('aria-valuetext') : null,
      });
    });
    return out;
  })()`)

const widths = [1100, 760, 480, 360]
const results = []
for (const w of widths) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false })
  await new Promise((r) => setTimeout(r, 350))
  results.push(await measure(w))
}
console.log(JSON.stringify(results, null, 2))

ws.close()
process.exit(0)
