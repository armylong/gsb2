// 截图佐证：同一降速条件下加载延迟版，分别在“点击后等待中（折叠+busy）”
// 与“点击兑现后（展开）”截图，保存到 measurements/screenshots/
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = resolve(root, 'dist');
const shotDir = resolve(root, 'measurements/screenshots');
mkdirSync(shotDir, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

const server = await new Promise((res) => {
  const s = createServer(async (req, resp) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = resolve(distDir, `.${p}`);
    if (!existsSync(file)) {
      resp.statusCode = 404;
      return resp.end('nf');
    }
    resp.setHeader('Content-Type', MIME[extname(file)] || 'application/octet-stream');
    resp.end(await readFile(file));
  });
  s.listen(0, '127.0.0.1', () => res(s));
});
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ headless: true });
for (const variant of ['eager', 'lazy']) {
  const context = await browser.newContext({ baseURL: base, viewport: { width: 900, height: 1200 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    downloadThroughput: Math.round((1.6 * 1024 * 1024) / 8),
    uploadThroughput: Math.round((750 * 1024) / 8),
    latency: 150,
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

  await page.goto(`/pages/${variant}/`, { waitUntil: 'commit' });
  await page.locator('[data-risk-toggle]').waitFor({ state: 'attached' });
  await page.locator('[data-risk-toggle]').click();
  // 第一张：最早点击之后。
  //  - lazy：点击已进队列，按钮带 busy 旋转，面板仍折叠（等待 island chunk）
  //  - eager：注水尚未完成，点击无人接管，面板保持折叠
  await page.waitForTimeout(120);
  await page.screenshot({ path: resolve(shotDir, `${variant}-1-clicked-pending.png`), fullPage: false });

  if (variant === 'lazy') {
    // 排队点击在 island 注水后自动兑现为展开
    await page.waitForFunction(() => !document.querySelector('[data-risk-panel]').hidden, null, {
      timeout: 20000,
    });
  } else {
    // eager：先等注水，再由用户重新点击才会展开（复现注水前点击丢失）
    await page.waitForFunction(
      () => document.getElementById('root')?.dataset.hydrated === 'true',
      null,
      { timeout: 20000 },
    );
    await page.locator('[data-risk-toggle]').click();
    await page.waitForFunction(() => !document.querySelector('[data-risk-panel]').hidden, null, {
      timeout: 5000,
    });
  }
  await page.waitForTimeout(200);
  await page.screenshot({ path: resolve(shotDir, `${variant}-2-expanded.png`), fullPage: true });
  await context.close();
  console.log(`screenshots saved for ${variant}`);
}
await browser.close();
server.close();
