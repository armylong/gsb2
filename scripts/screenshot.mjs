// 页面视觉检查：把两套构建的三种状态截图保存，便于人工核对页面行为一致。
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../vite.config.base.js';
import { startServer } from './lib/static-server.mjs';

const outDir = path.join(repoRoot, 'measurements/screenshots');
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true });

for (const build of ['before', 'after']) {
  const server = await startServer(path.join(repoRoot, 'measurements/builds', build), { label: build });
  const context = await browser.newContext({ viewport: { width: 1440, height: 980 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto(server.baseUrl + '/', { waitUntil: 'networkidle' });
  await page.screenshot({ path: path.join(outDir, `${build}-0-cold.png`), fullPage: true });

  await page.evaluate(() => window.__specimenDemo.open('zoom'));
  await page.waitForFunction(() => document.querySelector('canvas[data-role="zoom-canvas"]')?.dataset.width);
  await page.screenshot({ path: path.join(outDir, `${build}-1-zoom.png`), fullPage: true });

  await page.evaluate(() => window.__specimenDemo.open('export'));
  await page.waitForFunction(() => document.querySelector('.panel[data-feature="export"]')?.dataset.status === 'ready');
  await page.click('[data-role="export-run"]');
  await page.waitForFunction(() => document.querySelector('[data-role="export-preview"] img')?.dataset.width);
  await page.screenshot({ path: path.join(outDir, `${build}-2-both.png`), fullPage: true });

  await context.close();
  await server.close();
  console.log('captured', build);
}

await browser.close();
