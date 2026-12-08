#!/usr/bin/env node
// screenshot.mjs —— 人工/验收用：截取说明页、两个动画、减弱动效定格到 results/shots/
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const BASE = process.env.BASE_URL || 'http://localhost:8127';
const OUT = join(ROOT, 'results', 'shots');
mkdirSync(OUT, { recursive: true });

function waitForPort(port) {
  const deadline = Date.now() + 8000;
  return new Promise((resolve, reject) => {
    const go = () => fetch(`http://localhost:${port}/`).then((r) => r.ok ? resolve() : retry(), retry);
    const retry = () => Date.now() > deadline ? reject(new Error('timeout')) : setTimeout(go, 150);
    go();
  });
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1180, height: 900 } });

async function shot(name, url, wait) {
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__PAPER_BRIDGE__, null, { timeout: 10000 });
  if (wait) await wait();
  await page.screenshot({ path: join(OUT, name), fullPage: true });
  console.log('saved', name);
}

await shot('01-intro.png', `${BASE}/#/`);
await shot('02-flat.png', `${BASE}/#/demo/flat`, async () => {
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.dataset.act === 'play' && !b.disabled));
  await page.click('[data-act="play"]');
  await page.waitForTimeout(3200); // 加载中段
});
await shot('03-corrugated.png', `${BASE}/#/demo/corrugated`, async () => {
  await page.waitForFunction(() => document.querySelector('[data-act="play"]'));
  await page.click('[data-act="play"]');
  await page.waitForTimeout(3200);
});
await shot('04-reduced-motion.png', `${BASE}/?motion=reduced#/demo/flat`, async () => {
  await page.waitForSelector('.stage-pill');
  await page.click('.stage-pill:nth-child(3)');
  await page.waitForTimeout(300);
});

await browser.close();
console.log('截图目录：', OUT);
