// 一次性 UI 交互冒烟验证(复用本机 Chrome, 不下载浏览器)。
// 用法:
//   npm run build
//   npm run preview -- --host 127.0.0.1 --port 5181 --strictPort &
//   npm run verify:ui
// 可用环境变量 CHROME_PATH / BASE_URL 覆盖默认值。
import puppeteer from 'puppeteer-core';
import { writeFile } from 'node:fs/promises';

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5181';
const results = [];
const consoleErrors = [];

function check(name, cond, extra = '') {
  results.push({ name, ok: Boolean(cond), extra });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function nextDownload(page) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('下载超时')), 15000);
    page.once('download', (d) => {
      clearTimeout(timer);
      resolve(d);
    });
  });
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--force-color-profile=srgb'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1680, height: 1050 });
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));

try {
  // ---- 工作台首屏 ----
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('.stage-wrap svg', { timeout: 10000 });
  await sleep(800);
  await page.screenshot({ path: '/tmp/verify-1-workbench.png' });

  const inspectorText = await page.$eval('.right-panel', (el) => el.textContent ?? '');
  check('首屏选中 P007 所在格 C6·R7', inspectorText.includes('P007') && inspectorText.includes('第 6 列'));

  // ---- 勾除工具 + 点格子 ----
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.tool-group button')].find((b) => b.textContent?.includes('勾除破损格'));
    btn?.click();
  });
  await sleep(200);
  await page.click('.stage-wrap polygon[data-cell-key="2,2"]');
  await sleep(400);
  const excludedCount = await page.$eval('.left-panel .stat-tile.warn .v', (el) => el.textContent?.trim());
  check('点击格子后勾除计数变为 1', excludedCount === '1', `count=${excludedCount}`);
  const inspectorAfter = await page.$eval('.right-panel', (el) => el.textContent ?? '');
  check('选中格变为 C3·R3 且显示未观察', inspectorAfter.includes('第 3 列 · 第 3 行') && inspectorAfter.includes('未观察'));
  await page.screenshot({ path: '/tmp/verify-2-excluded.png' });

  // ---- 切整圆口径 + 点清单搜索 P001 ----
  await page.evaluate(() => {
    const card = [...document.querySelectorAll('.opt-card')].find((c) => c.textContent?.includes('口径二'));
    card?.click();
  });
  await sleep(300);
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll('.side-tabs button')].find((b) => b.textContent?.includes('逐点清单'));
    tab?.click();
  });
  await sleep(200);
  await page.type('.search-box input', 'P001');
  await sleep(300);
  const ledgerText = await page.$eval('.point-table', (el) => el.textContent ?? '');
  check('整圆口径下 P001 标记为未计入', ledgerText.includes('整圆未计入') && ledgerText.includes('P001'));

  // ---- 点击清单行定位点(视图放大到该点) ----
  await page.click('.point-table tbody tr');
  await sleep(500);
  const transform = await page.$eval('.stage-wrap svg g[transform]', (el) => el.getAttribute('transform') ?? '');
  check('定位点后舞台视图放大 scale(3)', transform.includes('scale(3)'), transform.slice(0, 60));
  await page.screenshot({ path: '/tmp/verify-3-locate.png' });

  // ---- 导出: 钩住锚点下载, 直接取回 blob 内容校验(不依赖浏览器下载事件) ----
  await page.evaluate(() => {
    window.__exports = [];
    const orig = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function patchedClick() {
      if (this.download && String(this.href).startsWith('blob:')) {
        window.__exports.push({ name: this.download, href: this.href });
        return;
      }
      return orig.call(this);
    };
  });

  const clickExport = async (label) => {
    await page.evaluate((text) => {
      const btn = [...document.querySelectorAll('.left-panel button')].find((b) => b.textContent?.includes(text));
      if (!btn) throw new Error(`未找到导出按钮: ${text}`);
      btn.click();
    }, label);
  };
  const waitExport = async (namePart, timeoutMs = 12000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const found = await page.evaluate((part) => (window.__exports || []).find((e) => e.name.includes(part)) ?? null, namePart);
      if (found) return found;
      await sleep(200);
    }
    throw new Error(`等待导出 ${namePart} 超时`);
  };
  const readExport = async (exp) => page.evaluate(async (e) => {
    const res = await fetch(e.href);
    const buf = await res.arrayBuffer();
    let text = '';
    try { text = new TextDecoder('utf-8').decode(buf); } catch { text = ''; }
    return { size: buf.byteLength, text };
  }, exp);

  await clickExport('导出小张格图 · SVG');
  const svgExp = await waitExport('.svg');
  const svg = await readExport(svgExp);
  check('SVG 格图导出含元数据/P007', svg.size > 5000 && svg.text.includes('dotgrid-review-data') && svg.text.includes('P007'), `${svgExp.name} ${svg.size}B`);
  await writeFile('/tmp/verify-grid.svg', svg.text);

  await clickExport('导出逐点归属清单 · CSV');
  const csvExp = await waitExport('.csv');
  const csv = await readExport(csvExp);
  check('CSV 清单含表头与 P007 归属', csv.text.includes('点编号') && csv.text.includes('P007,') && csv.text.includes('5,6'), `${csvExp.name} ${csv.size}B`);
  await writeFile('/tmp/verify-attribution.csv', csv.text);

  await clickExport('导出小张格图 · PNG');
  const pngExp = await waitExport('.png', 20000);
  const png = await readExport(pngExp);
  check('PNG 格图栅格化成功', png.size > 20000, `${pngExp.name} ${png.size}B`);

  // ---- 深色主题截图 ----
  await page.click('button[aria-label="切换主题"]');
  await sleep(400);
  await page.screenshot({ path: '/tmp/verify-4-dark.png' });
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  check('主题切换到 dark', theme === 'dark', `theme=${theme}`);

  // ---- 演示对比 ----
  const cmp = await browser.newPage();
  await cmp.setViewport({ width: 1680, height: 1400 });
  const cmpErrors = [];
  cmp.on('pageerror', (err) => cmpErrors.push(err.message));
  await cmp.goto(`${BASE}/?demo=1`, { waitUntil: 'networkidle0' });
  await cmp.waitForSelector('.compare-layout', { timeout: 10000 });
  await sleep(1200);
  await cmp.screenshot({ path: '/tmp/verify-5-compare.png' });
  const cmpText = await cmp.$eval('.compare-page', (el) => el.textContent ?? '');
  check('对比页自动选中变化格并展示 P001 离开', cmpText.includes('P001') && cmpText.includes('离开此格的点'));
  check('对比页明确三类原因', cmpText.includes('网格变了') && cmpText.includes('计数口径变了') && cmpText.includes('排除区变了'));
  const rows = await cmp.$$('.diff-row');
  check('变化排行有多个格', rows.length >= 5, `rows=${rows.length}`);
  if (rows.length > 1) {
    await rows[2].click();
    await sleep(400);
    const detail = await cmp.$eval('.diff-detail', (el) => el.textContent ?? '');
    check('点击排行行后详情切换', detail.includes('进入此格的点') || detail.includes('离开此格的点'));
  }
  // 点击对比图中的格子(第一张 A 地图的 C3·R3, 即自动选中的变化最大格)
  const cmpCell = await cmp.$('.compare-map-card:first-child svg polygon[data-cell-key="2,2"]');
  if (cmpCell) {
    await cmpCell.click();
    await sleep(300);
    const active = await cmp.$eval('.diff-row.active .dk', (el) => el.textContent ?? '');
    check('点击对比地图格子联动排行选中', active.includes('C3'), `active=${active}`);
  } else {
    check('对比地图存在可点格子', false);
  }
  check('对比页无页面异常', cmpErrors.length === 0, cmpErrors.join(' | '));
  await cmp.close();
} catch (err) {
  check('脚本执行无异常', false, err?.stack ?? String(err));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
if (consoleErrors.length) {
  console.log('\n控制台错误(可能含 favicon 等):');
  consoleErrors.slice(0, 10).forEach((e) => console.log('  •', e.slice(0, 200)));
}
process.exit(failed.length ? 1 : 0);

async function readFileSafe(p) {
  const { readFile } = await import('node:fs/promises');
  return readFile(p, 'utf8');
}
