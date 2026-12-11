// 生成页面截图：分拣页（含扫码回执）与复盘三维堆放页。输出到 tmp/shots/。
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readdir } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';

const BASE = 'http://localhost:5178';

async function findChromium() {
  const root = join(homedir(), 'Library/Caches/ms-playwright');
  const dirs = readdirSync(root).filter((d) => d.startsWith('chromium-') && !d.includes('headless')).sort();
  for (let i = dirs.length - 1; i >= 0; i--) {
    const entries = await readdir(join(root, dirs[i]), { recursive: true }).catch(() => []);
    const exe = entries
      .filter((p) => /(Contents\/MacOS\/(Chromium|Google Chrome for Testing))$/.test(p))
      .map((p) => join(root, dirs[i], p))
      .find((p) => existsSync(p));
    if (exe) return exe;
  }
  throw new Error('未找到缓存的 Chromium');
}

const server = spawn('node', ['server/server.mjs'], { env: { ...process.env, PORT: '5178' }, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1200));
mkdirSync('tmp/shots', { recursive: true });

const browser = await chromium.launch({ executablePath: await findChromium(), headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });

  await page.goto(`${BASE}/v1/#/sort`, { waitUntil: 'networkidle' });
  for (let i = 0; i < 6; i++) {
    await page.evaluate((n) => window.__WS_STATION__.submit('BX' + String(20_000_000 + n)), i);
    await new Promise((r) => setTimeout(r, 120));
  }
  await page.evaluate(() => window.__WS_STATION__.submit('BAD-BOX-1'));
  await new Promise((r) => setTimeout(r, 300));
  await page.screenshot({ path: 'tmp/shots/01-sort.png', fullPage: false });

  await page.goto(`${BASE}/v1/#/review`, { waitUntil: 'networkidle' });
  await page.selectOption('.review-view select:first-of-type', 'S20261212-DEMO');
  await page.evaluate(() => {
    const sels = document.querySelectorAll('.review-view select');
    sels[1].value = 'lan';
    sels[1].dispatchEvent(new Event('change'));
  });
  await page.click('#rv-start');
  await page.waitForSelector('.stage canvas', { timeout: 20000 });
  await page.waitForFunction(() => /可见/.test(document.querySelector('.stats-line')?.textContent ?? ''), { timeout: 20000 });
  await page.click('.playback button');
  await new Promise((r) => setTimeout(r, 2500));
  await page.screenshot({ path: 'tmp/shots/02-review-3d.png', fullPage: false });

  // 测量抽屉
  await page.click('#perf-toggle');
  await page.waitForSelector('.perf-table');
  await new Promise((r) => setTimeout(r, 300));
  await page.screenshot({ path: 'tmp/shots/03-perf.png', fullPage: false });

  console.log('截图已写入 tmp/shots/');
} finally {
  await browser.close();
  server.kill();
}
