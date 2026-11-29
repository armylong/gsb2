/**
 * 浏览器端到端冒烟测试(零依赖, 通过 CDP 驱动本机 Chrome):
 * 选格 -> 两面同格高亮 -> 改铰链 -> 拿起摆放生成草案 -> 盒型迁移。
 * 运行: 先以 --remote-debugging-port=9222 启动 Chrome 打开应用, 再 node test/e2e.cdp.mjs
 */
const base = process.env.CDP_URL ?? 'http://127.0.0.1:9222';

const list = await (await fetch(`${base}/json/list`)).json();
const target = list.find((t) => t.type === 'page' && /http:\/\/localhost:5174\//.test(t.url));
if (!target) throw new Error('未找到应用标签页, 先启动 Chrome 并打开 http://localhost:5174/');

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = rej;
});

let id = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
  }
};
function send(method: string, params: Record<string, unknown> = {}): Promise<any> {
  const mid = ++id;
  ws.send(JSON.stringify({ id: mid, method, params }));
  return new Promise((resolve, reject) => pending.set(mid, { resolve, reject }));
}
const evalJs = async (expression: string) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('JS 异常: ' + JSON.stringify(r.exceptionDetails.exception?.value ?? r.exceptionDetails.text));
  return r.result.value;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let checks = 0;
const expect = (name: string, cond: boolean, extra = '') => {
  if (!cond) throw new Error(`断言失败: ${name} ${extra}`);
  checks += 1;
  console.log(`  ✓ ${name}`);
};

await send('Runtime.enable');
await evalJs('localStorage.clear()');
await send('Page.reload');
await sleep(800);

// 1. 初始宽视口渲染两面
expect('初始渲染两面格子图', await evalJs(`document.querySelectorAll('.cell-grid').length === 2`));
expect('初始 24x2 个格子', await evalJs(`document.querySelectorAll('.cell-grid .cell').length === 48`));
expect('内置一个草案行', await evalJs(`document.querySelectorAll('.item-row.is-draft-row').length === 1`));

// 2. 选 A 面第 1 格 -> 两面各有一个高亮, 且是同一物理格
await evalJs(`document.querySelectorAll('.cell-grid')[0].querySelectorAll('.cell')[0].click()`);
await sleep(100);
expect('选中后两面各一个高亮格', await evalJs(`document.querySelectorAll('.cell.is-selected').length === 2`));
const selectedInfo = await evalJs(`document.querySelector('.selected-info')?.textContent ?? ''`);
expect('选中信息同时给出 A/B 两面号码', /A 面叫/.test(selectedInfo) && /B 面叫/.test(selectedInfo), selectedInfo);
// 上开盖 A 面 01 号 = 物理 (0,0), B 面应为 21 号
expect('上开盖 A-01 对应 B-21', /B 面叫\s*21/.test(selectedInfo), selectedInfo);

// 3. 切到左开盖, 同一物理格 B 面号码应变成 04(列反转)
await evalJs(`document.getElementById('hinge-select').value='left'; document.getElementById('hinge-select').dispatchEvent(new Event('change',{bubbles:true}))`);
await sleep(100);
const info2 = await evalJs(`document.querySelector('.selected-info')?.textContent ?? ''`);
expect('左开盖后 A-01 对应 B-04', /B 面叫\s*04/.test(info2), info2);

// 4. 清单点编号 -> 格子高亮 + 行闪烁 class
await evalJs(`[...document.querySelectorAll('.item-code-btn')].find(b=>b.textContent.includes('C-02')).click()`);
await sleep(300);
expect('从清单点回格子有高亮', await evalJs(`document.querySelectorAll('.cell.is-selected').length >= 1`));

// 5. 拿起 A-03(仅 A 面竖放), 强行重摆到 A-01 占用的物理格 -> 同面撞格变草案
const draftsBefore = await evalJs(`document.querySelectorAll('.item-row.is-draft-row').length`);
await evalJs(`[...document.querySelectorAll('.item-code-btn')].find(b=>b.textContent.includes('A-03')).closest('.item-row').querySelector('.btn').click()`);
await sleep(100);
expect('摆放工具条出现', await evalJs(`!!document.querySelector('.placement-bar')`));
// 落在 A 面 01 格(物理 (0,0), A-01 占用) -> A-03 变草案
await evalJs(`document.querySelectorAll('.cell-grid')[0].querySelectorAll('.cell')[0].click()`);
await sleep(200);
const draftsAfter = await evalJs(`document.querySelectorAll('.item-row.is-draft-row').length`);
expect('撞格后草案数增加', draftsAfter > draftsBefore, `${draftsBefore} -> ${draftsAfter}`);
expect('草案行写明冲突原因', await evalJs(`[...document.querySelectorAll('.draft-reason')].some(e=>/撞格|封格|越界/.test(e.textContent))`));

// 6. 先刷新一次: 盒型/草案/观看方向都应原样恢复(仍在 g6x4, A-03 草案还在)
await send('Page.reload');
await sleep(800);
expect('刷新后保持 6x4 盒型', await evalJs(`document.querySelectorAll('.cell-grid .cell').length === 48`));
expect('刷新后新草案仍保留', await evalJs(`document.querySelectorAll('.item-row.is-draft-row').length === 2`));
const persisted = await evalJs(`JSON.parse(localStorage.getItem('flipbox-checker-v1'))`);
expect('未访问过的盒型不被草案污染', persisted.boxes['g4x8'].items.filter((i: any) => i.draft).length === 1);
expect('观看方向随刷新恢复', persisted.narrowSide === 'A');

// 7. 迁移到 5x3 -> 出现迁移报告, 有待处理项; 原盒 g6x4 的草案标记原样保留
await evalJs(`[...document.querySelectorAll('.seg-btn')].find(b=>b.textContent.includes('迁移到 5×3')).click()`);
await sleep(200);
expect('迁移报告出现', await evalJs(`!!document.querySelector('.transfer-panel')`));
expect('报告含逐件条目', await evalJs(`document.querySelectorAll('.transfer-list li').length === 8`));
expect('报告里有未套用的待处理件', await evalJs(`document.querySelectorAll('.transfer-list li.transfer-pending').length >= 1`));
expect('当前盒型已切到 5x3(15 格 x2 面)', await evalJs(`document.querySelectorAll('.cell-grid .cell').length === 30`));
const afterTransfer = await evalJs(`JSON.parse(localStorage.getItem('flipbox-checker-v1'))`);
expect('原盒 g6x4 的两件草案在迁移后原样保留', afterTransfer.boxes['g6x4'].items.filter((i: any) => i.draft).length === 2);
expect('迁移报告已持久化', afterTransfer.boxes['g5x3'].transfer !== null);

// 8. 切窄视口 -> 只显示一面, A/B 按钮可切换
await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 1, mobile: false });
await sleep(300);
expect('窄窗口只显示一面', await evalJs(`document.querySelectorAll('.cell-grid').length === 1`));
await evalJs(`[...document.querySelectorAll('.seg-btn')].find(b=>b.textContent.includes('看 B 面')).click()`);
await sleep(200);
expect('窄窗口切到 B 面', /B 面\(底面侧\)/.test(await evalJs(`document.querySelector('.box-panel h2').textContent`)));
await send('Emulation.clearDeviceMetricsOverride');

console.log(`\n${checks} 项端到端检查全部通过`);
ws.close();
process.exit(0);
