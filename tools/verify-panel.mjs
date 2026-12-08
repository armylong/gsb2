/**
 * 面板 E2E 自检 + 截图：用真实 Chrome（无头）打开 panel，
 * 依次切换四个视图与两版构建，断言关键 DOM 内容并截图到 screenshots/panel/。
 * 前置：已运行 npm run repro 生成 traces/*.json（脚本会先检查）。
 * 用法：node tools/verify-panel.mjs
 */
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, ROOT } from '../server/server.mjs';
import { launchChrome, waitForCdp, listPageTargets, CDPClient, findChrome, sleep } from './lib/cdp.mjs';

const PORT = Number(process.env.PORT || 8090);
const CDP_PORT = Number(process.env.WQ_CDP_PORT || 9336);
process.env.PORT = String(PORT);
process.env.WQ_CDP_PORT = String(CDP_PORT);

const shotDir = path.join(ROOT, 'screenshots', 'panel');
await mkdir(shotDir, { recursive: true });

// 前置 trace 检查
for (const b of ['legacy', 'improved']) {
  try { await readFile(path.join(ROOT, 'traces', b + '.json')); }
  catch { console.error(`缺少 traces/${b}.json，请先运行 npm run repro`); process.exit(2); }
}

const server = createServer();
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const profileDir = path.join(ROOT, '.runtime', 'panel-verify');
await mkdir(profileDir, { recursive: true });
const chrome = launchChrome({ chromePath: findChrome(), port: CDP_PORT, userDataDir: profileDir, headless: true, urls: ['about:blank'] });

const results = [];
const check = (name, cond, detail = '') => {
  results.push({ name, ok: !!cond, detail: String(detail).slice(0, 300) });
  console.log(`[panel-check] ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + String(detail).slice(0, 160) : ''}`);
};
const pageErrors = [];

let cdp = null;
try {
  await waitForCdp(CDP_PORT, 20000);
  const target = (await listPageTargets(CDP_PORT))[0];
  cdp = new CDPClient(target.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false });
  cdp.on('Runtime.exceptionThrown', (p) => pageErrors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'exception'));
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') pageErrors.push((p.args || []).map((a) => a.description || a.value || '').join(' '));
  });

  const shot = async (file, full = true) => {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full });
    await writeFile(path.join(shotDir, file), Buffer.from(r.data, 'base64'));
    console.log(`[panel-shot] screenshots/panel/${file}`);
  };
  const evalJs = (expr) => cdp.evaluate(expr, { returnByValue: true });
  const waitFor = async (expr, timeout = 15000, label = '') => {
    const t0 = Date.now();
    let last;
    while (Date.now() - t0 < timeout) {
      last = await evalJs(expr).catch((e) => 'ERR:' + e.message);
      if (last === true || (typeof last === 'number' && last > 0) || (typeof last === 'string' && last && !last.startsWith('ERR'))) return last;
      await sleep(200);
    }
    throw new Error('waitFor 超时 ' + label + ' last=' + JSON.stringify(last).slice(0, 200));
  };

  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/panel/index.html?build=legacy` });
  await waitFor(`document.querySelectorAll('.req-row').length`, 15000, 'tree rows');
  await sleep(800);
  check('legacy 依赖树渲染请求行', await evalJs(`document.querySelectorAll('.req-row').length >= 10`), await evalJs(`document.querySelectorAll('.req-row').length`));
  check('统计 tiles 为 6 个', await evalJs(`document.querySelectorAll('.stat').length === 6`));
  check('meta 显示 Chrome 版本', await evalJs(`/Chrome\\//.test(document.querySelector('#meta-info').textContent) || document.querySelector('#meta-info').textContent.includes('Chrome')`), await evalJs(`document.querySelector('#meta-info').textContent.slice(0,160)`));
  await shot('01-tree-legacy.png');

  // 详情抽屉：点核心 chunk 行（通过 entries 数据不好拿 id，直接点树中含 chunk 名的行）
  await evalJs(`(() => { const rows=[...document.querySelectorAll('.req-row')]; const r=rows.find(r=>r.textContent.includes('chunk-')); if(r){r.click(); return true;} return false; })()`);
  await sleep(400);
  check('点击请求后抽屉展开', await evalJs(`!document.querySelector('#drawer-body').hidden && document.querySelector('#drawer-body').textContent.includes('触发调用栈')`));
  check('抽屉展示 sourcemap 源码映射', await evalJs(`document.querySelector('#drawer-body').textContent.includes('src/site/inspect')`), await evalJs(`document.querySelector('.sf-src')?.textContent || ''`));
  check('抽屉展示缓存分列', await evalJs(`document.querySelector('#drawer-body').textContent.includes('本次请求 vs 缓存')`));
  check('选中后空状态占位真正隐藏', await evalJs(`document.querySelector('#drawer-empty').hidden === true && getComputedStyle(document.querySelector('#drawer-empty')).display === 'none'`));
  await shot('02-drawer-chunk.png', false);

  // 瀑布视图
  await evalJs(`document.querySelector('[data-view="waterfall"]').click()`);
  await sleep(600);
  check('瀑布行数量充足', await evalJs(`document.querySelectorAll('.wf-row').length >= 12`), await evalJs(`document.querySelectorAll('.wf-row').length`));
  check('关键链高亮带存在', await evalJs(`!!document.querySelector('.wf-path-band')`));
  check('瀑布含缓存斜纹条', await evalJs(`document.querySelectorAll('.wf-bar.is-cache').length >= 2`), await evalJs(`document.querySelectorAll('.wf-bar.is-cache').length`));
  check('瀑布含失败红色条', await evalJs(`document.querySelectorAll('.wf-bar.is-error').length >= 1`));
  await shot('03-waterfall-legacy.png');

  // 入口回查
  await evalJs(`document.querySelector('[data-view="entries"]').click()`);
  await sleep(600);
  check('入口分组包含明星 chunk 组', await evalJs(`[...document.querySelectorAll('.entry-group-head .eg-name')].some(e=>e.textContent.includes('chunk-'))`));
  check('入口组同时列出实际请求与缓存计数', await evalJs(`document.querySelector('.entry-group.star .eg-split')?.textContent.includes('实际请求') && document.querySelector('.entry-group.star .eg-split')?.textContent.includes('缓存')`), await evalJs(`document.querySelector('.entry-group.star .eg-split')?.textContent.replace(/\\s+/g,' ')`));
  check('存在代码引用入口（compare 第二入口）', await evalJs(`document.body.textContent.includes('高级比对」第二入口')`));
  await shot('04-entries-legacy.png');

  // 等待定位（legacy 应有 3 段串行）
  await evalJs(`document.querySelector('[data-view="path"]').click()`);
  await sleep(700);
  check('legacy 首屏 TTVR 大号数字', await evalJs(`/\\d+\\.\\d{2}/.test(document.querySelector('.path-ttvr').textContent)`), await evalJs(`document.querySelector('.path-ttvr')?.textContent.trim()`));
  check('legacy 关键链 3 段', await evalJs(`document.querySelectorAll('.chain-seg').length === 3`), await evalJs(`document.querySelectorAll('.chain-seg').length`));
  check('结论包含真实请求名', await evalJs(`document.querySelector('.conclusion-box').textContent.includes('chunk') && document.querySelector('.conclusion-box').textContent.includes('analysis')`));
  check('两版对照表存在', await evalJs(`document.querySelector('.compare-table') && document.querySelectorAll('.compare-table tbody tr').length === 2`));
  check('截图证据画廊加载图片', await evalJs(`document.querySelectorAll('.shot-cell img').length >= 5`), await evalJs(`document.querySelectorAll('.shot-cell img').length`));
  await shot('05-path-legacy.png');

  // 切换 improved，重复关键查看操作
  await evalJs(`document.querySelector('.seg-btn[data-build="improved"]').click()`);
  await sleep(900);
  check('切换 improved 后 meta 更新', await evalJs(`document.querySelector('#meta-info').textContent.includes('改进')`), await evalJs(`document.querySelector('#meta-info').textContent.slice(0,120)`));
  await evalJs(`document.querySelector('[data-view="path"]').click()`);
  await sleep(700);
  check('improved 路径视图渲染（1 段数据 + 预加载清单）', await evalJs(`document.querySelectorAll('.chain-seg').length >= 1 && document.body.textContent.includes('页面打开阶段已提前完成')`), `segs=${await evalJs(`document.querySelectorAll('.chain-seg').length`)}`);
  const ttvrCompare = await evalJs(`(() => {
    const rows = [...document.querySelectorAll('.compare-table tbody tr')];
    const vals = rows.map(r => parseFloat(r.querySelectorAll('td')[1].textContent));
    return { legacy: vals[0], improved: vals[1] };
  })()`);
  check('对照表中 improved 首屏耗时低于 legacy', ttvrCompare && ttvrCompare.improved < ttvrCompare.legacy, JSON.stringify(ttvrCompare));
  await shot('06-path-improved.png');
  await evalJs(`document.querySelector('[data-view="waterfall"]').click()`);
  await sleep(500);
  check('improved 瀑布可查看', await evalJs(`document.querySelectorAll('.wf-row').length >= 10`), await evalJs(`document.querySelectorAll('.wf-row').length`));
  await shot('07-waterfall-improved.png');
  await evalJs(`document.querySelector('[data-view="entries"]').click()`);
  await sleep(500);
  check('improved 入口回查可查看', await evalJs(`document.querySelectorAll('.entry-group').length >= 2`));
  await shot('08-entries-improved.png');

  // 灯箱
  await evalJs(`document.querySelector('[data-view="path"]').click()`);
  await sleep(400);
  await evalJs(`document.querySelector('.shot-cell').click()`);
  await sleep(300);
  check('截图灯箱可打开', await evalJs(`!document.querySelector('.lightbox').hidden && !!document.querySelector('.lightbox img').src`));
  await evalJs(`document.querySelector('.lightbox').click()`);
  await sleep(200);

  await sleep(500);
  const realErrors = pageErrors.filter((e) => e && !/favicon|Failed to load resource|the server responded with a status of (404|500)/i.test(e));
  check('面板无未捕获 JS 异常', realErrors.length === 0, realErrors.join(' || '));

  await writeFile(path.join(shotDir, 'verify.json'), JSON.stringify({ at: new Date().toISOString(), results, pageErrors }, null, 2));
  const failed = results.filter((r) => !r.ok);
  console.log(`[panel-check] ${results.length - failed.length}/${results.length} 通过；截图在 screenshots/panel/`);
  cdp.close();
  if (failed.length) { console.error('失败项：', failed.map((f) => f.name).join('; ')); process.exitCode = 1; }
} catch (e) {
  console.error('[verify-panel] 执行失败：', e);
  process.exitCode = 1;
} finally {
  if (cdp) try { cdp.close(); } catch {}
  try { chrome.kill('SIGTERM'); } catch {}
  await sleep(1200);
  try { chrome.kill('SIGKILL'); } catch {}
  server.close();
  setTimeout(() => process.exit(process.exitCode || 0), 300);
}
