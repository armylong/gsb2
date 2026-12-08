// 冒烟检查：走一遍两套构建的页面主路径，确认无异常、有输出。
// 需要先运行 npm run build。
import { chromium } from 'playwright';
import path from 'node:path';
import { repoRoot } from '../../vite.config.base.js';
import { startServer } from './static-server.mjs';

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });

for (const build of ['before', 'after']) {
  const server = await startServer(path.join(repoRoot, 'measurements/builds', build), { label: build });
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  await page.goto(server.baseUrl + '/', { waitUntil: 'networkidle' });
  check(`[${build}] 页面标题`, (await page.title()) === '标本图 · 放大与导出');

  await page.evaluate(() => window.__specimenDemo.open('zoom'));
  await page.waitForFunction(
    () => document.querySelector('canvas[data-role="zoom-canvas"]')?.dataset.width,
    null,
    { timeout: 30000 },
  );
  const zoom = await page.evaluate(() => {
    const canvas = document.querySelector('canvas[data-role="zoom-canvas"]');
    return { width: canvas.width, height: canvas.height, status: canvas.closest('.panel').dataset.status };
  });
  check(`[${build}] 放大出图`, zoom.width > 0 && zoom.height > 0, `${zoom.width}×${zoom.height}`);
  check(`[${build}] 放大面板就绪`, zoom.status === 'ready');

  await page.evaluate(() => window.__specimenDemo.open('export'));
  await page.waitForFunction(
    () => document.querySelector('.panel[data-feature="export"]')?.dataset.status === 'ready',
    null,
    { timeout: 30000 },
  );
  await page.click('[data-role="export-run"]');
  await page.waitForFunction(
    () => document.querySelector('[data-role="export-preview"] img')?.dataset.width,
    null,
    { timeout: 30000 },
  );
  const exported = await page.evaluate(() => {
    const img = document.querySelector('[data-role="export-preview"] img');
    const link = document.querySelector('.download-link');
    return { width: Number(img.dataset.width), height: Number(img.dataset.height), name: link?.download };
  });
  check(`[${build}] 导出出图`, exported.width === 1024 && exported.height === 768, `${exported.width}×${exported.height}`);
  check(`[${build}] 导出文件名`, exported.name === 'specimen-1024px.png', exported.name);

  const snapshot = await page.evaluate(() => window.__specimenSnapshot());
  const sharedOk = Object.entries(snapshot.modules)
    .filter(([name]) => name.startsWith('shared:'))
    .every(([, count]) => count === 1);
  check(`[${build}] 共享模块各执行一次`, sharedOk, JSON.stringify(snapshot.modules));

  check(`[${build}] 无页面错误`, errors.length === 0, errors.join(' | '));

  await context.close();
  await server.close();
}

await browser.close();
console.log(failures ? `\n${failures} 项失败` : '\n冒烟通过');
process.exit(failures ? 1 : 0);
