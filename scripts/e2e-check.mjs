// 用 Chrome DevTools Protocol 驱动页面，验证试排/撤销/清单联动等关键交互。
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME_BIN;
const URL = process.env.TARGET_URL ?? 'http://localhost:5199/';
const PORT = 9222;

const chrome = spawn(
  CHROME,
  ['--headless=new', '--disable-gpu', '--no-sandbox', `--remote-debugging-port=${PORT}`, 'about:blank'],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);

const getJson = async (u) => (await fetch(u)).json();

let target;
for (let i = 0; i < 40; i++) {
  try {
    const list = await getJson(`http://127.0.0.1:${PORT}/json`);
    target = list.find((t) => t.type === 'page');
    if (target) break;
  } catch {}
  await sleep(300);
}
if (!target) {
  chrome.kill();
  throw new Error('chrome devtools endpoint not ready');
}

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = rej;
});

let msgId = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
};
function send(method, params = {}) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res) => pending.set(id, res));
}

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: URL });
await sleep(1500);

async function evalJs(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result.exceptionDetails) {
    throw new Error('JS error: ' + JSON.stringify(r.result.exceptionDetails));
  }
  return r.result.result.value;
}

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

const clickButton = (text) =>
  evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent.includes(${JSON.stringify(text)})).click()`);

// 1. 初始状态
const stripCount = await evalJs(`document.querySelectorAll('.strip-card').length`);
check('初始渲染两根纸条', stripCount === 2, `got ${stripCount}`);

// 2. 试排（默认需求 7 段）
await clickButton('按剩余需求试排');
await sleep(500);
const placed = await evalJs(`document.querySelectorAll('.placement').length`);
check('试排后摆出全部 7 段', placed === 7, `got ${placed}`);

const pills = await evalJs(`[...document.querySelectorAll('.type-row .pill')].map(e=>e.textContent.trim()).join('|')`);
check('四种段型进度全部满足', pills === '2/2|2/2|2/2|1/1', pills);

// 3. 切割清单
const cutItems = await evalJs(`document.querySelectorAll('.cut-item').length`);
check('切割清单非空', cutItems > 0, `${cutItems} 刀`);
const sharedKind = await evalJs(
  `[...document.querySelectorAll('.cut-item .kind')].some(e => e.textContent.includes('共享'))`,
);
check('清单含共享切口类型', sharedKind);

// 4. 悬停清单项 → 图中出现高亮切线（stroke 是 rgb 形式）
const highlighted = await evalJs(`
  new Promise((resolve) => {
    const item = document.querySelector('.cut-item');
    const r = item.getBoundingClientRect();
    // React 的 onMouseEnter 由原生 mouseover 驱动
    item.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: r.x + 5, clientY: r.y + 5, view: window }));
    setTimeout(() => resolve(document.querySelectorAll('.cut-highlight-line').length), 150);
  })
`);
check('清单悬停联动图中切线高亮', highlighted >= 1, `${highlighted} 条高亮线`);

// 5. 钉住第一段
const pinMetaBefore = await evalJs(`document.querySelectorAll('.strip-head .meta')[1].textContent`);
await evalJs(`
  (() => {
    const btn = [...document.querySelectorAll('.placement g')].find(g => g.querySelector('title')?.textContent.includes('钉住'));
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  })()
`);
await sleep(200);
const pinMetaAfter = await evalJs(`document.querySelectorAll('.strip-head .meta')[1].textContent`);
check('钉住操作生效', /钉住\s*1/.test(pinMetaAfter), `${pinMetaBefore} => ${pinMetaAfter}`);

// 再试排，钉住段仍在
const pinnedStart = await evalJs(`document.querySelector('.placement text').textContent`);
await clickButton('按剩余需求试排');
await sleep(400);
const pinnedStill = await evalJs(`[...document.querySelectorAll('.placement text')].some(e => e.textContent.includes('钉住'))`);
check('再次试排保留钉住段', pinnedStill);

// 6. 撤销回到空排法
let undoText = await evalJs(
  `[...document.querySelectorAll('button')].find(b => b.textContent.includes('撤销')).disabled`,
);
check('撤销按钮可用', undoText === false);
for (let i = 0; i < 6; i++) {
  const disabled = await evalJs(
    `[...document.querySelectorAll('button')].find(b => b.textContent.includes('撤销')).disabled`,
  );
  if (disabled) break;
  await clickButton('撤销');
  await sleep(120);
}
const afterUndo = await evalJs(`document.querySelectorAll('.placement').length`);
check('撤销回到无摆放状态', afterUndo === 0, `got ${afterUndo}`);

// 7. 碎片场景：载入专门示例 → 试排 → 验证演示与缺口报告
await clickButton('凑不齐');
await sleep(300);
const stripCount3 = await evalJs(`document.querySelectorAll('.strip-card').length`);
check('碎片示例载入三根纸条', stripCount3 === 3, `got ${stripCount3}`);
await clickButton('按剩余需求试排');
await sleep(500);
const demoText = await evalJs(`document.querySelector('.demo-box')?.textContent ?? ''`);
check('碎片演示出现', demoText.includes('总量够') && demoText.includes('没有任何单独空档放得下'), demoText.slice(0, 50));
const allBoxes = await evalJs(`[...document.querySelectorAll('.demo-box')].map(e=>e.textContent).join('|')`);
check('报告仍缺段数', allBoxes.includes('仍缺'), allBoxes.slice(0, 60));
const hitCard = await evalJs(`document.querySelectorAll('.strip-card.demo-hit').length`);
check('对应纸条卡片高亮', hitCard >= 1, `${hitCard} 张`);
const gapCapText = await evalJs(`[...document.querySelectorAll('.gap-line .cap')].map(e=>e.textContent).join('|')`);
check('未用空档列出可放净长', gapCapText.includes('可放净长'), gapCapText.slice(0, 60));

// 8. 截图
const shot = await send('Page.captureScreenshot', { format: 'png' });
if (shot.result?.data) writeFileSync('/tmp/app-after-autoplan.png', Buffer.from(shot.result.data, 'base64'));

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
ws.close();
chrome.kill();
process.exit(failed.length ? 1 : 0);
