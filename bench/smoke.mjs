// 临时冒烟：真实 Chrome 打开页面 -> 开启取样 -> 走几个点 -> 打印状态/错误/截图。
import puppeteer from 'puppeteer-core';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'bench', 'results', 'smoke');
mkdirSync(OUT, { recursive: true });
const URL = process.env.SMOKE_URL || 'http://127.0.0.1:8124/';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true,
  args: ['--no-first-run', '--no-default-browser-check', '--force-color-profile=srgb'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.stack || e}`));

await page.goto(URL, { waitUntil: 'load' });
await page.waitForFunction(() => document.getElementById('data-badge').dataset.state === 'ok', { timeout: 15000 });
await new Promise((r) => setTimeout(r, 400));
await page.screenshot({ path: join(OUT, '01-default.png') });
console.log('badge:', await page.$eval('#data-badge', (e) => e.textContent));

await page.click('#sample-toggle');
await page.waitForFunction(() => window.__THERMAL__.samplingReady, { timeout: 15000 });
console.log('sampling ready, engine =', await page.evaluate(() => window.__THERMAL__.engine));

const rect = await page.evaluate(() => window.__THERMAL__.getViewRect());
const dims = await page.evaluate(() => window.__THERMAL__.getDims());
const W = dims.width, H = dims.height;
const sx = W / 320, sy = H / 240;
const pt = (dx, dy) => ({ x: rect.left + ((dx * sx + 0.5) / W) * rect.width, y: rect.top + ((dy * sy + 0.5) / H) * rect.height });
const client = await page.createCDPSession();
const path = [[51, 64], [188, 132], [246, 87]];
const p0 = pt(...path[0]);
await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p0.x, y: p0.y, button: 'left', buttons: 1, clickCount: 1 });
for (const [ix, iy] of path.slice(1)) {
  const p = pt(ix, iy);
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'left', buttons: 1 });
  await new Promise((r) => setTimeout(r, 200));
}
const pf = pt(246, 87);
await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pf.x, y: pf.y, button: 'left', buttons: 0, clickCount: 1 });
await new Promise((r) => setTimeout(r, 300));

const state = await page.evaluate(() => window.__THERMAL__.getState());
console.log('final state:', JSON.stringify(state, null, 2));
console.log('dom readout:', await page.$eval('#readout-value', (e) => e.textContent),
  await page.$eval('#readout-unit', (e) => e.textContent),
  '| max', await page.$eval('#ext-max-value', (e) => e.textContent),
  'min', await page.$eval('#ext-min-value', (e) => e.textContent),
  'avg', await page.$eval('#ext-avg-value', (e) => e.textContent));
await page.screenshot({ path: join(OUT, '02-sampling-final.png') });
console.log('ledger records:', await page.evaluate(() => window.__THERMAL__.bench.ledger.length));
console.log('errors:', await page.evaluate(() => window.__THERMAL__.errors));
console.log('--- console ---');
console.log(logs.join('\n') || '(none)');
await browser.close();
