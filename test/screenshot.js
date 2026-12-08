'use strict';

/**
 * 可视化证据截图：同一张展页的三个关键阶段
 *   1-overview  概要初始态（全部 idle）
 *   2-prefetch  鼠标停留后资源进入 ready，面板仍不展开
 *   3-open      点击后讲解正确显示
 * 用法：node test/screenshot.js
 */

const path = require('node:path');
const { spawn } = require('node:child_process');
const { browser, closeBrowser, newPage, RESULTS_DIR, sleep } = require('./helpers');
const fs = require('node:fs');

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server.js')], {
      env: { ...process.env, PORT: '4173' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (c) => {
      if (c.toString().includes('"listening"')) resolve(child);
    });
    child.on('exit', (code) => { if (code) reject(new Error('server ' + code)); });
    setTimeout(() => reject(new Error('timeout')), 5000);
  });
}

async function main() {
  const dir = path.join(RESULTS_DIR, 'screenshots');
  fs.mkdirSync(dir, { recursive: true });
  const server = await startServer();
  try {
    const { page, close } = await newPage();

    // 1) 初始概要
    await sleep(200);
    await page.screenshot({ path: path.join(dir, '1-overview.png'), fullPage: true });

    // 2) 鼠标停留 → 预取就绪，但面板保持占位
    const el = await page.$('[data-part="mountain"]');
    const box = await el.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForFunction(
      (p) => window.__exhibit.getStates()[p] === 'ready', { timeout: 3000 }, 'mountain');
    await sleep(100);
    await page.screenshot({ path: path.join(dir, '2-prefetch-ready.png'), fullPage: true });

    // 3) 点击 → 讲解展开
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForFunction(
      () => window.__exhibit.getActivePart() === 'mountain' &&
            !document.querySelector('[data-role="body"]').hidden);
    await sleep(100);
    await page.screenshot({ path: path.join(dir, '3-open-mountain.png'), fullPage: true });

    await close();
    await closeBrowser();
    console.log('截图已保存到 ' + dir);
  } finally {
    server.kill();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
