/**
 * 浏览器冒烟测试：通过 CDP 驱动本机无头 Chrome，验证
 * 1) 页面无 JS 错误、React 正常渲染
 * 2) 默认 ghost 摆法跑到末态：r1c0 被多读
 * 3) 切换全局二极管后 ghost 消失
 * 4) 单键装反二极管出现漏读
 * 5) 时间轴跳转与从头播放结果一致
 * 6) 导入坏键位报错且原示例仍可用
 * 运行：node scripts/browser-smoke.mjs
 */
const BASE = 'http://127.0.0.1:5173';

import { spawn } from 'node:child_process';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function newPage(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => {
    ws.onopen = r;
    ws.onerror = j;
  });
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (msg) => {
    const data = JSON.parse(msg.data);
    if (data.id && pending.has(data.id)) {
      const { resolve, reject } = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) reject(new Error(JSON.stringify(data.error)));
      else resolve(data.result);
    } else if (data.method) {
      events.push(data);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  return {
    send,
    events,
    eval: async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result.value,
    close: () => ws.close(),
  };
}

async function main() {
  const chrome = spawnChrome();
  await sleep(1500);
  // 新建一个页面 target，再取它的页面级 WebSocket（支持 Page/Runtime 域）
  await fetch('http://127.0.0.1:9222/json/new?about:blank', { method: 'PUT' }).catch(() => {});
  await sleep(500);
  const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
  const pageTarget = targets.find((t) => t.type === 'page');
  if (!pageTarget) throw new Error('未找到页面 target');
  const page = await newPage(pageTarget.webSocketDebuggerUrl);
  const failures = [];
  const check = (name, cond, extra = '') => {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
    if (!cond) failures.push(name);
  };

  await page.send('Page.enable');
  await page.send('Runtime.enable');
  page.events.length = 0;
  await page.send('Page.navigate', { url: BASE });
  await sleep(1500);

  // 1) 渲染与无报错
  const title = await page.eval(`document.querySelector('h1').textContent`);
  check('页面标题渲染', title.includes('键盘矩阵扫描模拟器'), title);
  const keyCount = await page.eval(`document.querySelectorAll('.key').length`);
  check('16 个键位渲染', keyCount === 16, `实际 ${keyCount}`);
  const svgNodes = await page.eval(`document.querySelectorAll('.key-node').length`);
  check('接线图 16 个交点', svgNodes === 16, `实际 ${svgNodes}`);
  const jsErrors = page.events.filter((e) => e.method === 'Runtime.exceptionThrown');
  check('无 JS 运行时异常', jsErrors.length === 0, JSON.stringify(jsErrors.map((e) => e.params.exceptionDetails.text)));

  // 2) 默认 ghost 摆法：跳到三颗键按住期间的扫描（entries: 扫描0/事件0/扫描1/事件1/扫描2/事件2/扫描3…）
  await page.eval(`document.querySelectorAll('.event-item button')[6].click()`); // 扫描 #4 = index 6
  await sleep(200);
  const footer0 = await page.eval(`document.querySelector('.app-footer').textContent`);
  check('已定位到按住 3 键的扫描', footer0.includes('按住 3 键'), footer0);
  const ghostText = await page.eval(`document.querySelector('.vcard-ghost b').textContent`);
  check('默认摆法按住期间有 1 个多读', ghostText === '1', `实际 ${ghostText}`);
  const ghostKey = await page.eval(`document.querySelector('.key-ghost .key-id').textContent`);
  check('多读的键是 r1c0', ghostKey === 'r1c0', ghostKey);
  const pathCode = await page.eval(`document.querySelector('.trace-path code')?.textContent ?? ''`);
  check('追出连通路径 C0→R0→C1→R1', pathCode.replace(/\s/g, '').includes('C0→R0→C1→R1'), pathCode);

  // 3) 全局切到 行→列 二极管：ghost 消失（时间轴位置保持不变，同一组按键）
  await page.eval(`document.querySelectorAll('input[name="global-component"]')[1].click()`);
  await sleep(200);
  const ghostAfter = await page.eval(`document.querySelector('.vcard-ghost b').textContent`);
  check('装二极管后多读归零', ghostAfter === '0', `实际 ${ghostAfter}`);
  const missedAfter = await page.eval(`document.querySelector('.vcard-missed b').textContent`);
  check('装对方向无漏读', missedAfter === '0', `实际 ${missedAfter}`);

  // 4) 把 r1c1 单个键换成反方向：该键漏读（仍是同一组按键、同一扫描位置）
  // 注意：无头浏览器里 SVG <g>.click() 不可靠，用完整 MouseEvent 派发
  await page.eval(`
    document.querySelector('.key-node[aria-label^="r1c1"]')
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
  `);
  await sleep(100);
  const selectedNow = await page.eval(`document.querySelector('.key-node.is-selected')?.getAttribute('aria-label')`);
  check('接线图选中 r1c1', selectedNow?.startsWith('r1c1') === true, selectedNow);
  const segBtns = await page.eval(
    `[...document.querySelectorAll('fieldset.comp-group')[1].querySelectorAll('.chip')].map(b=>b.textContent)`,
  );
  await page.eval(`[...document.querySelectorAll('fieldset.comp-group')[1].querySelectorAll('.chip')].find(b=>b.textContent.includes('列→行')).click()`);
  await sleep(200);
  const missedNow = await page.eval(`document.querySelector('.vcard-missed b').textContent`);
  check('单键装反后出现 1 个漏读', missedNow === '1', `实际 ${missedNow}`);
  const overrideDot = await page.eval(`!!document.querySelector('.key-node[aria-label^="r1c1"] .override-dot')`);
  check('接线图上该键显示单键覆盖标记', overrideDot === true);
  check('单键分段按钮存在三项', segBtns.length === 3, segBtns.join('|'));

  // 5) 时间轴一致性：跳到任意中间微步骤记下读数；回零后用同一微步骤值单步推进，结果应一致
  // React 受控输入：必须用原生 value setter，否则 valueTracker 拦截后 onChange 不触发
  const setSlider = (v) => page.eval(`
    (() => {
      const s = document.querySelector('.scrub');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(s, ${v});
      s.dispatchEvent(new Event('input', { bubbles: true }));
    })()
  `);
  const midMicro = await page.eval(`Math.floor(Number(document.querySelector('.scrub').max) / 2)`);
  await setSlider(midMicro);
  await sleep(200);
  const jumpedFooter = await page.eval(`document.querySelector('.app-footer').textContent`);
  await setSlider(0);
  await sleep(150);
  // 每次点击后回读当前微步骤，避免同步 click 批处理读到过期 DOM
  let cur = Number(await page.eval(`document.querySelector('.scrub').value`));
  while (cur < midMicro) {
    await page.eval(`document.querySelector('.transport button[title="前进一步"]').click()`);
    await sleep(30);
    cur = Number(await page.eval(`document.querySelector('.scrub').value`));
  }
  await sleep(200);
  const steppedFooter = await page.eval(`document.querySelector('.app-footer').textContent`);
  const normalizeFooter = (s) => s.replace(/（本遍已扫 \d+\/\d+ 格）/, '').trim();
  const keyStates = () => page.eval(
    `[...document.querySelectorAll('.key')].map(k => JSON.stringify({
      ghost: k.classList.contains('key-ghost'),
      missed: k.classList.contains('key-missed'),
      normal: k.classList.contains('key-normal'),
      pressed: k.classList.contains('pressed'),
    })).join('|')`,
  );
  check('单步推进与跳转：页脚（去掉格点后缀）一致', normalizeFooter(steppedFooter) === normalizeFooter(jumpedFooter),
    `跳转:${normalizeFooter(jumpedFooter)} | 单步:${normalizeFooter(steppedFooter)}`);
  const steppedStates = await keyStates();
  // 重新跳回同一微步骤，取同构的键定性数据再比对
  await setSlider(midMicro);
  await sleep(200);
  const jumpedStates = await keyStates();
  check('单步推进与跳转：每键按下/正常/多读/漏读定性一致', steppedStates === jumpedStates);

  // 6) 导入不存在的键位：明确报错，原示例保留
  const badJson = JSON.stringify({
    app: 'keyboard-matrix-sim',
    version: 1,
    dims: { rows: 4, cols: 4 },
    labels: Array.from({ length: 16 }, (_, i) => 'k' + i),
    globalComponent: 'none',
    overrides: { r8c8: 'diode-r2c' },
    events: [{ keyId: 'r9c9', type: 'down' }],
  });
  await page.send('DOM.enable');
  await page.send('Runtime.evaluate', {
    expression: `
      (async () => {
        const dt = new DataTransfer();
        dt.items.add(new File([${JSON.stringify(badJson)}], 'bad.json', { type: 'application/json' }));
        const input = document.querySelector('input[type=file]');
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()
    `,
    awaitPromise: true,
  });
  await sleep(400);
  const banner = await page.eval(`document.querySelector('.banner')?.textContent ?? ''`);
  check('导入坏键位弹出明确报错', banner.includes('r9c9') && banner.includes('r8c8'), banner.slice(0, 120));
  const still16 = await page.eval(`document.querySelectorAll('.key-node').length`);
  check('报错后示例仍可继续使用（16 交点还在）', still16 === 16, `实际 ${still16}`);
  // 导入按设计会用文件中的 labels 覆盖键帽；但坏事件已被跳过，时间轴可正常回放
  const eventsAfterBad = await page.eval(`document.querySelectorAll('.event-item').length`);
  check('坏事件被跳过后时间轴仍可回放（仅剩初始扫描）', eventsAfterBad === 1, `实际 ${eventsAfterBad}`);
  const bannerKept = await page.eval(`document.querySelector('.banner')?.textContent.includes('r9c9')`);
  check('报错信息持续可见直到用户关闭', bannerKept === true);
  // 重新加载内置示例，确认原示例一键恢复、继续可用
  await page.eval(`[...document.querySelectorAll('.preset')][1].click()`);
  await sleep(200);
  const restoredLabels = await page.eval(`[...document.querySelectorAll('.key-label')].slice(0,3).map(e=>e.textContent).join(',')`);
  check('重新载入内置示例后键帽恢复 1,2,3', restoredLabels === '1,2,3', restoredLabels);

  // 7) 正常多键预设：三颗按住期间 3 正常 / 0 多读 / 0 漏读
  await page.eval(`[...document.querySelectorAll('.preset')][0].click()`);
  await sleep(200);
  await page.eval(`document.querySelectorAll('.event-item button')[6].click()`); // 扫描 #4：三颗都按住
  await sleep(150);
  const heldVerdict = await page.eval(
    `document.querySelector('.vcard-normal b').textContent + '/' + document.querySelector('.vcard-ghost b').textContent + '/' + document.querySelector('.vcard-missed b').textContent`,
  );
  check('正常多键按住中：3 正常 / 0 多读 / 0 漏读', heldVerdict === '3/0/0', heldVerdict);
  await page.eval(`[...document.querySelectorAll('.event-item button')].at(-1).click()`);
  await sleep(150);
  const tail = await page.eval(
    `document.querySelector('.vcard-normal b').textContent + '/' + document.querySelector('.vcard-ghost b').textContent + '/' + document.querySelector('.vcard-missed b').textContent`,
  );
  check('正常多键全部松开后：0/0/0', tail === '0/0/0', tail);

  page.close();
  chrome.kill();
  if (failures.length) {
    console.error(`\n${failures.length} 项失败`);
    process.exit(1);
  }
  console.log('\n全部冒烟检查通过');
}

function spawnChrome() {
  const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  return spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--remote-debugging-port=9222',
    '--user-data-dir=/tmp/chrome-matrix-smoke',
    '--no-first-run',
    'about:blank',
  ], { stdio: 'ignore' });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
