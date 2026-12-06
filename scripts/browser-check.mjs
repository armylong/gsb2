/* 浏览器交互验收（playwright-core + 系统 Chrome）：
   验证示例载入、双规则切换、待判断区分、真实鼠标比划、缩放坐标对齐、导出下载与控制台错误。 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.PREVIEW_PORT ?? 5188);
const BASE = `http://127.0.0.1:${PORT}/`;
const CHROME_PATH = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOT = '/tmp/bishun-shots';
fs.mkdirSync(SHOT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 自启生产预览（需先 npm run build）；也可用 BROWSER_CHECK_NO_SERVER=1 + PREVIEW_PORT 指向已有服务
const repoRoot = new URL('../', import.meta.url).pathname;
const ownServer = process.env.BROWSER_CHECK_NO_SERVER
  ? null
  : spawn(
      process.execPath,
      ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'],
      { cwd: repoRoot, stdio: 'ignore' },
    );
if (ownServer) process.on('exit', () => ownServer.kill());
let serverReady = false;
for (let i = 0; i < 60; i++) {
  try {
    const r = await fetch(BASE);
    if (r.ok) {
      serverReady = true;
      break;
    }
  } catch {
    /* 等待服务起来 */
  }
  await sleep(500);
}
if (!serverReady && !process.env.BROWSER_CHECK_NO_SERVER) {
  console.error('预览服务未能在 30s 内就绪，请先执行 npm run build');
  process.exit(2);
}

const errors = [];
const log = (...a) => console.log(...a);
let failed = 0;
const check = (cond, msg) => {
  if (cond) log(`  ✅ ${msg}`);
  else { failed++; console.error(`  ❌ ${msg}`); }
};

const browser = await chromium.launch({
  executablePath: CHROME_PATH,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 2200 }, acceptDownloads: true });
const page = await context.newPage();
page.on('console', (m) => {
  if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(m.text());
});
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('.grid-svg', { timeout: 10000 });
  log('\n[1] 首屏加载');
  check(await page.locator('h1').innerText().then((t) => t.includes('笔顺对照练字台')), '标题渲染');
  await page.screenshot({ path: `${SHOT}/01-home.png` });

  // 两段式确认载入王·收尾过早示例（当前默认字就是王，解释甲）
  log('\n[2] 载入 王·收尾过早 示例');
  await loadSampleByIndex(page, 0);
  await page.waitForSelector('.hist-row', { timeout: 5000 });
  await page.waitForFunction(() => document.querySelectorAll('.hist-row').length === 3, null, { timeout: 5000 });
  const wangTextA = await page.locator('.history-panel').innerText();
  check(wangTextA.includes('收尾过早'), '解释甲下出现「收尾过早」判定');
  check(wangTextA.includes('第4笔') || wangTextA.includes('下横'), '明细识别到第4笔下横');
  await page.screenshot({ path: `${SHOT}/02-wang-early-A.png`, fullPage: false });

  // 切到解释乙：王的 w4 仍应判收尾过早，且中横/竖互换规则卡片展示
  log('\n[3] 切换解释乙复核王');
  await page.locator('.profile-card.tone-b').click();
  await page.waitForTimeout(300);
  const wangTextB = await page.locator('.history-panel').innerText();
  check(wangTextB.includes('收尾过早'), '解释乙下收尾过早依然成立');
  const bCardText = await page.locator('.profile-card.tone-b').innerText();
  check(bCardText.includes('中横') && bCardText.includes('收尾'), '解释乙卡片说明中横⇄竖、收尾等待');
  await page.screenshot({ path: `${SHOT}/03-wang-early-B.png` });

  // 切到「左右重复构件」组 → 从
  log('\n[4] 从·笔序可交换：甲判乱序 / 乙互换通过');
  await page.locator('.group-tab', { hasText: '左右重复构件' }).click();
  await page.waitForTimeout(200);
  await page.locator('.char-chip', { hasText: '从' }).click();
  await page.waitForTimeout(300);
  // 当前规则仍是乙 → 先载入示例看乙通过
  await loadSampleByIndex(page, 0);
  await page.waitForFunction(() => document.querySelectorAll('.hist-row').length === 4, null, { timeout: 5000 });
  const congB = await page.locator('.history-panel').innerText();
  check(congB.includes('互换通过') || congB.includes('允许的换序'), '解释乙：右构件先写被标为互换通过');
  const severeB = await page.locator('.hist-row.severe').count();
  check(severeB === 0, `解释乙当前视图无严重顺序错误行（severe=${severeB}，双规则小字里的甲判定另列）`);
  await page.screenshot({ path: `${SHOT}/04-cong-swap-B.png` });
  await page.locator('.profile-card.tone-a').click();
  await page.waitForTimeout(300);
  const congA = await page.locator('.history-panel').innerText();
  check(congA.includes('顺序不符'), '解释甲：同段右构件先写被判顺序不符');
  check(await page.locator('.hist-row.severe').count() >= 2, '解释甲：前两笔（右撇/右捺）均为严重顺序行');
  check(congA.includes('甲：') && congA.includes('乙：'), '每行同时列出甲/乙两套判定');
  await page.screenshot({ path: `${SHOT}/05-cong-swap-A.png` });

  // 平行挨近 → 目：待判断由后续笔区分
  log('\n[5] 目·模糊笔道待后续区分');
  await page.locator('.group-tab', { hasText: '平行挨近' }).click();
  await page.waitForTimeout(200);
  await page.locator('.char-chip', { hasText: '目' }).click();
  await page.waitForTimeout(300);
  await loadSampleByIndex(page, 0);
  await page.waitForFunction(() => document.querySelectorAll('.hist-row').length === 4, null, { timeout: 5000 });
  const muText = await page.locator('.history-panel').innerText();
  check(muText.includes('经第 4 笔区分') || muText.includes('经第4笔区分'), '模糊笔道被第4笔区分');
  check(muText.includes('上内横') , '区分结果为上内横 m3');
  await page.screenshot({ path: `${SHOT}/06-mu-pending.png` });
  const ruleText = await page.locator('.rule-panel').innerText();
  check(ruleText.includes('逐笔清单') && ruleText.includes('底横'), '逐笔清单与剩余可写笔（底横）渲染');

  // 真实鼠标比划：横竖相交 → 十；并验证缩放后坐标仍对齐
  log('\n[6] 真实鼠标/触屏路径比划 + 缩放对齐');
  await page.locator('.group-tab', { hasText: '横竖相交' }).click();
  await page.waitForTimeout(200);
  await page.locator('.char-chip', { hasText: '十' }).click();
  await page.waitForTimeout(300);

  const svg = page.locator('.grid-svg');
  const vb0 = await readViewBox(page);
  await drawGridLine(page, svg, vb0, { x: 20, y: 50 }, { x: 80, y: 50 }); // 横 顺向
  await page.waitForFunction(() => document.querySelectorAll('.hist-row').length === 1, null, { timeout: 5000 });
  let shiText = await page.locator('.history-panel').innerText();
  check(shiText.includes('识别为第1笔') || shiText.includes('第1笔'), '鼠标横笔被识别为第1笔');

  await drawGridLine(page, svg, await readViewBox(page), { x: 50, y: 16 }, { x: 50, y: 84 }); // 竖 顺向
  await page.waitForFunction(() => document.querySelectorAll('.hist-row').length === 2, null, { timeout: 5000 });

  // 放大两次（viewBox 变小），再反向画竖（从下到上），验证缩放后映射仍对准笔道
  await page.locator('button[title="放大"]').click();
  await page.waitForTimeout(120);
  await page.locator('button[title="放大"]').click();
  await page.waitForTimeout(120);
  const vbZoom = await readViewBox(page);
  check(vbZoom.w < 100, `缩放后 viewBox 宽度 ${vbZoom.w.toFixed(1)} < 100`);
  await page.screenshot({ path: `${SHOT}/07-shi-zoomed.png` });
  await drawGridLine(page, svg, vbZoom, { x: 50, y: 84 }, { x: 50, y: 16 }); // 竖反向
  await page.waitForFunction(() => document.querySelectorAll('.hist-row').length === 3, null, { timeout: 5000 });
  shiText = await page.locator('.history-panel').innerText();
  check(shiText.includes('同笔反向'), '缩放后反向竖笔仍被识别为「同笔反向」（坐标对齐）');
  await page.screenshot({ path: `${SHOT}/08-shi-draw-zoom.png` });

  // 单笔查看模式
  await page.locator('.seg-btn', { hasText: '单笔查看' }).click();
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${SHOT}/09-single-stroke.png` });
  const singleHint = await page.locator('.board-hint').innerText();
  check(singleHint.includes('起点') && singleHint.includes('终点'), '单笔查看显示起点/转折/终点说明');
  await page.locator('.seg-btn', { hasText: '跟练比划' }).click();
  await page.waitForTimeout(150);

  // 撤销一笔：3 → 2，判定回退
  log('\n[7] 撤销回退');
  await page.locator('button', { hasText: '撤销上一笔' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.hist-row').length === 2, null, { timeout: 5000 });
  check((await page.locator('.hist-list .hist-row').count()) === 2, '撤销后历史行数回退');

  // 导出弹窗 + 示例包覆盖 + 文件下载
  log('\n[8] 导出练习稿与明细');
  await page.locator('button.export-btn').click();
  await page.waitForSelector('.modal', { timeout: 5000 });
  await page.locator('.pack-coverage button', { hasText: '一键载入课堂示例包' }).click();
  await page.waitForTimeout(400);
  const modalText = await page.locator('.modal').innerText();
  check(modalText.includes('王 · 收尾过早') && modalText.includes('从 · 笔序可交换'), '导出弹窗展示两个课堂示例覆盖状态');

  const sheetPromise = page.waitForEvent('download', { timeout: 15000 });
  await page.getByRole('button', { name: /导出练习稿（HTML/ }).click();
  const sheetDl = await sheetPromise;
  const sheetPath = `${SHOT}/export-sheet.html`;
  await sheetDl.saveAs(sheetPath);
  const html = fs.readFileSync(sheetPath, 'utf8');
  check(html.includes('笔顺对照练习稿'), '练习稿 HTML 已下载');
  check(html.includes('收尾过早'), '练习稿/明细覆盖「收尾过早」示例');
  check(html.includes('笔序可交换') || html.includes('允许的换序') || html.includes('互换通过'), '覆盖「笔序可交换」示例');
  check(html.includes('解释甲') && html.includes('解释乙'), 'HTML 含两套解释对照');
  log(`    HTML ${(fs.statSync(sheetPath).size / 1024).toFixed(1)} KB`);

  const csvPromise = page.waitForEvent('download', { timeout: 15000 });
  await page.getByRole('button', { name: /核对明细 CSV/ }).click();
  const csvDl2 = await csvPromise;
  const csvPath = `${SHOT}/details.csv`;
  await csvDl2.saveAs(csvPath);
  const csv = fs.readFileSync(csvPath, 'utf8');
  check(csv.includes('收尾过早') && csv.includes('解释乙'), 'CSV 明细含收尾过早与双规则列');
  log(`    CSV ${(fs.statSync(csvPath).size / 1024).toFixed(1)} KB`);

  await page.screenshot({ path: `${SHOT}/10-export-modal.png` });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);

  log('\n[9] 控制台错误检查');
  const realErrors = errors.filter((e) => !e.includes('Download is starting') && !e.includes('Autofill'));
  check(realErrors.length === 0, realErrors.length === 0 ? '无控制台/页面错误' : `控制台错误: ${realErrors.slice(0, 5).join(' || ')}`);
} catch (e) {
  failed++;
  console.error('脚本异常:', e);
  await page.screenshot({ path: `${SHOT}/error.png` }).catch(() => {});
} finally {
  await browser.close();
}

log(`\n${failed === 0 ? '🎉 浏览器交互验收全部通过' : `💥 ${failed} 项失败`}`);
process.exit(failed === 0 ? 0 : 1);

// ---------------- helpers ----------------
async function loadSampleByIndex(page, index) {
  const btn = page.locator('.sample-buttons .sample-btn').nth(index);
  await btn.waitFor({ timeout: 5000 });
  await btn.click();
  await page.waitForTimeout(120);
  await btn.click(); // 二次确认替换
  await page.waitForTimeout(300);
}

async function readViewBox(page) {
  return page.evaluate(() => {
    const svg = document.querySelector('.grid-svg');
    const vb = svg.getAttribute('viewBox').split(/\s+/).map(Number);
    return { x: vb[0], y: vb[1], w: vb[2], h: vb[3] };
  });
}

async function drawGridLine(page, svgLocator, vb, a, b) {
  const box = await svgLocator.boundingBox();
  const toClient = (p) => ({
    x: box.x + ((p.x - vb.x) / vb.w) * box.width,
    y: box.y + ((p.y - vb.y) / vb.h) * box.height,
  });
  const steps = 24;
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    pts.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  const start = toClient(pts[0]);
  await page.mouse.move(start.x, start.y);
  await page.waitForTimeout(60);
  await page.mouse.down();
  for (const p of pts) {
    const c = toClient(p);
    await page.mouse.move(c.x, c.y, { steps: 1 });
    await page.waitForTimeout(14);
  }
  await page.mouse.up();
  await page.waitForTimeout(250);
}
