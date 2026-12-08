// 人工核对用截图：浅览、lazy 展开（含错误态）、eager 展开，输出到 reports/shots/
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'reports', 'shots');
mkdirSync(OUT, { recursive: true });
const BASE = process.env.BASE_URL || 'http://localhost:8123';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });

// 1) 浅览
await page.goto(`${BASE}/`, { waitUntil: 'networkidle0' });
await sleep(400);
await page.screenshot({ path: join(OUT, '01-overview.png') });

// 2) lazy 展开，滚动前（应只见骨架 + 首屏图，后面是骨架）
await page.evaluate(() => window.__pick.api.openBatch('batch-a'));
await sleep(1400);
await page.screenshot({ path: join(OUT, '02-lazy-before-scroll.png') });

// 3) 滚到一张缺图/错误卡（016 在 idx 16）
await page.evaluate(() => {
  const card = document.querySelector('photo-card[data-photo-id="batch-a-16"]');
  card?.scrollIntoView({ block: 'center' });
});
await sleep(800);
await page.screenshot({ path: join(OUT, '03-missing-error.png') });

// 4) 回浅览再 eager 展开
await page.evaluate(() => window.__pick.api.backToOverview());
await sleep(300);
await page.goto(`${BASE}/?strategy=eager`, { waitUntil: 'networkidle0' });
await page.evaluate(() => window.__pick.api.openBatch('batch-a'));
await sleep(1400);
await page.screenshot({ path: join(OUT, '04-eager-before-scroll.png') });

await browser.close();
console.log('screenshots ->', OUT);
