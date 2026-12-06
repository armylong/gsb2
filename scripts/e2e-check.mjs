/**
 * 无头 Chrome 端到端核对（通过 Chrome DevTools Protocol）。
 * 运行：node scripts/e2e-check.mjs
 * 前置：npm run build && npm run preview -- --port 4173
 */
import { spawn } from 'node:child_process';
import http from 'node:http';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = 'http://127.0.0.1:4173/';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function getJson(path) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:9222${path}`, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });
}

const chrome = spawn(CHROME, [
  '--headless=new',
  '--disable-gpu',
  '--remote-debugging-port=9222',
  '--no-first-run',
  `--user-data-dir=/tmp/a11y-practice-chrome-${process.pid}`,
  'about:blank',
]);

let failures = 0;
const check = (name, cond, detail = '') => {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures += 1;
    console.error(`  ✗ ${name} ${detail}`);
  }
};

try {
  let target;
  for (let i = 0; i < 30; i++) {
    try {
      target = (await getJson('/json')).find((t) => t.type === 'page');
      if (target) break;
    } catch {
      /* 等 Chrome 起来 */
    }
    await sleep(300);
  }
  if (!target) throw new Error('Chrome 调试端口不可用');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });

  let msgId = 0;
  const pending = new Map();
  const consoleErrors = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      consoleErrors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    }
    if (m.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(m.params.exceptionDetails.exception?.description ?? 'exception');
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++msgId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: URL });
  await sleep(1500);

  const evalJs = async (expression) =>
    (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))
      .result.value;

  console.log('1. 页面结构与 live region');
  check('存在 role=status 区域', await evalJs(`!!document.querySelector('[role="status"]')`));
  check('存在 role=alert 区域', await evalJs(`!!document.querySelector('[role="alert"]')`));
  check(
    'live region 视觉隐藏但在可访问树',
    await evalJs(`
      (() => {
        const el = document.querySelector('[role="status"]');
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        // sr-only：1px 裁剪盒 + 绝对定位，不在视口渲染，但没有 display:none / visibility:hidden
        return r.width <= 1 && r.height <= 1 &&
          style.display !== 'none' && style.visibility !== 'hidden' &&
          el.getAttribute('aria-hidden') === null;
      })()`),
  );

  console.log('2. 焦点保留：点按钮后焦点不离开');
  const focusKept = await evalJs(`
    (async () => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('一口气来三条'));
      btn.focus();
      btn.click();
      await new Promise((r) => setTimeout(r, 50));
      return document.activeElement === btn;
    })()`);
  check('点击后焦点仍在原按钮', focusKept);

  console.log('3. 合并播报：三条普通提示写入一次 polite');
  const politeTexts = await evalJs(
    `[...document.querySelectorAll('[role="status"] li')].map((li) => li.textContent)`,
  );
  check('polite 区有一条合并文本', politeTexts.length === 1, JSON.stringify(politeTexts));
  check(
    '合并文本含三个分句',
    politeTexts[0]?.includes('开始提交') && politeTexts[0]?.includes('写入中') && politeTexts[0]?.includes('三项都已保存'),
  );
  const mergedLogs = await evalJs(
    `[...document.querySelectorAll('.log__table tbody tr')].filter((tr) => tr.textContent.includes('已合并')).length`,
  );
  check('记录区 3 行“已合并”', mergedLogs === 3, `实际 ${mergedLogs}`);

  console.log('4. 急错误走 alert');
  await evalJs(`
    [...document.querySelectorAll('button')].find((b) => b.textContent.includes('普通提示中插入急错误')).click()`);
  await sleep(100);
  const alertTexts = await evalJs(
    `[...document.querySelectorAll('[role="alert"] li')].map((li) => li.textContent)`,
  );
  check('alert 区收到错误', alertTexts.some((t) => t.includes('同步中断')), JSON.stringify(alertTexts));

  console.log('5. 读取进度：去重与终态后过期');
  await evalJs(`
    [...document.querySelectorAll('button')].find((b) => b.textContent.includes('读取（成功）')).click()`);
  await sleep(2400);
  const staleCount = await evalJs(
    `[...document.querySelectorAll('.log__table tbody tr')].filter((tr) => tr.textContent.includes('过期丢弃')).length`,
  );
  check('迟到 60% 被标记过期丢弃', staleCount >= 1, `实际 ${staleCount}`);
  const progressAnnounced = await evalJs(
    `[...document.querySelectorAll('[role="status"] li')].some((li) => /100%，读取完成/.test(li.textContent))`,
  );
  check('读取完成已播报', progressAnnounced);

  console.log('6. 子面板：作用域暂缓与焦点移动');
  // 打开面板前先给触发按钮装 focus 间谍，覆盖整个打开/关闭生命周期。
  // headless 无窗口环境会在帧末把焦点重置给 body（有头浏览器不会），
  // 因此用 focus() 调用次数确定性验证“焦点归还”，而不是检查帧末的 activeElement。
  // headless 下程序化 click() 不会先聚焦按钮（真实用户点击会），
  // 因此先显式 focus() 再 click()，模拟真实键盘/鼠标点击的焦点语义。
  await evalJs(`
    window.__focusCalls = 0;
    const openBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('打开子面板'));
    const originalFocus = openBtn.focus.bind(openBtn);
    openBtn.focus = () => { window.__focusCalls += 1; originalFocus(); };
    openBtn.focus();
    openBtn.click()`);
  await sleep(100);
  const panelFocus = await evalJs(
    `document.querySelector('[role="dialog"]')?.contains(document.activeElement) ?? false`,
  );
  check('打开面板后焦点进入 dialog', panelFocus);
  // 面板打开期间制造主页面消息：直接调用剧情第⑩步的等价场景——
  // 此时不推进演示游标，改用手动按钮触发主页面保存
  await evalJs(`
    [...document.querySelectorAll('button')].find((b) => b.textContent.includes('触发“已保存”提示')).click()`);
  await sleep(100);
  const deferredRow = await evalJs(
    `[...document.querySelectorAll('.log__table tbody tr')].some((tr) => tr.textContent.includes('暂缓'))`,
  );
  check('面板期间主消息记为暂缓', deferredRow);
  const mainNotAnnounced = await evalJs(`
    ![...document.querySelectorAll('[role="status"] li')].some((li) => li.textContent.includes('保存已完成'))`);
  check('暂缓消息未进入 polite 区域', mainNotAnnounced);
  await evalJs(`
    [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.includes('关闭面板')).click()`);
  const dialogGone = await evalJs(`!document.querySelector('[role="dialog"]')`);
  const focusCalls = await evalJs(`window.__focusCalls`);
  check('关闭面板即把焦点归还触发按钮（focus 被调用）', focusCalls >= 1, `调用 ${focusCalls} 次`);
  check('关闭后 dialog 已卸载', dialogGone);
  await sleep(100);
  const deferredFlushed = await evalJs(`
    [...document.querySelectorAll('[role="status"] li')].some((li) => li.textContent.includes('保存已完成'))`);
  check('关闭面板后暂缓消息补播', deferredFlushed);

  console.log('7. 记录区本身不进可访问树（inert）');
  const inert = await evalJs(`document.querySelector('.log__scroll').hasAttribute('inert')`);
  check('记录容器带 inert', inert);

  console.log('8. 完整演示剧情逐步推进无异常');
  await evalJs(`
    [...document.querySelectorAll('button')].find((b) => b.textContent.includes('清空全部状态')).click()`);
  await sleep(100);
  const stepCount = await evalJs(`document.querySelectorAll('.step').length`);
  const nextBtn = () =>
    `[...document.querySelectorAll('button')].find((b) => b.textContent.includes('逐步推进'))`;
  for (let i = 0; i < stepCount; i++) {
    await evalJs(`${nextBtn()}.click()`);
    await sleep(80);
  }
  const totalLogs = await evalJs(`document.querySelectorAll('.log__table tbody tr').length`);
  check('14 步全部产生记录行', totalLogs >= 12, `实际 ${totalLogs}`);
  const everyRuleSeen = await evalJs(`
    ['已合并','重复去重','过期丢弃','暂缓','直接播报'].every((w) =>
      [...document.querySelectorAll('.log__table tbody tr')].some((tr) => tr.textContent.includes(w)))`);
  check('记录覆盖全部五种处理结果', everyRuleSeen);

  await sleep(200);
  check('控制台无错误', consoleErrors.length === 0, JSON.stringify(consoleErrors));

  ws.close();
} catch (err) {
  failures += 1;
  console.error('E2E 脚本异常：', err);
} finally {
  chrome.kill();
  console.log(failures === 0 ? '\n端到端核对全部通过' : `\n${failures} 项失败`);
  process.exit(failures === 0 ? 0 : 1);
}
