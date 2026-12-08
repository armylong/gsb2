// bfcache 专项验证。
// 两个环境前提（缺一不可，否则测到的是“完整重载”而非 bfcache 堆恢复）：
//   1. Playwright 默认加 --disable-back-forward-cache，需 ignoreDefaultArgs 去掉；
//   2. headless Chrome 会以 "masked" 原因禁用 bfcache，必须用 headless: false。
// 验证“展开 → 切走 → 返回”后展开态、hash 与焦点对应当前页面。
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = resolve(root, 'dist');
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

const browser = await chromium.launch({
  headless: false,
  ignoreDefaultArgs: ['--disable-back-forward-cache'],
});
const results = {};

for (const variant of ['eager', 'lazy']) {
  const context = await browser.newContext({ baseURL: base });
  const page = await context.newPage();
  page.addInitScript(() => {
    window.__persistedEvents = [];
    window.addEventListener('pageshow', (e) => window.__persistedEvents.push(e.persisted));
  });

  // 1) 打开预警页并展开
  await page.goto(`/pages/${variant}/`, { waitUntil: 'load' });
  await page.locator('[data-risk-toggle]').click();
  await page.waitForFunction(() => !document.querySelector('[data-risk-panel]').hidden);

  // 2) 切走到首页，再浏览器返回；bfcache 恢复不触发 load，用 commit + 轮询
  await page.goto('/index.html', { waitUntil: 'load' });
  await page.goBack({ waitUntil: 'commit' });
  await page
    .waitForFunction(() => (window.__persistedEvents || []).includes(true), null, {
      timeout: 10000,
    })
    .catch(() => {});
  await page.waitForTimeout(300);

  const afterBack = await page.evaluate(() => ({
    bfcacheRestored: (window.__persistedEvents || []).includes(true),
    expanded: document.querySelector('[data-risk-panel]')?.hidden === false,
    ariaExpanded: document.querySelector('[data-risk-toggle]')?.getAttribute('aria-expanded'),
    hash: location.hash,
    focusedIsToggle: document.activeElement?.hasAttribute('data-risk-toggle') ?? false,
  }));

  // 3) 前进回首页，确认当前页是首页且不残留预警页 hash
  await page.goForward({ waitUntil: 'commit' });
  await page.waitForTimeout(200);
  const onHome = await page.evaluate(() => ({
    isHome: !!document.querySelector('.home-list'),
    hash: location.hash,
  }));

  results[variant] = { afterBack, onHome };
  await context.close();
}

await browser.close();
server.close();

mkdirSync(resolve(root, 'measurements'), { recursive: true });
writeFileSync(
  resolve(root, 'measurements/bfcache-report.json'),
  JSON.stringify(results, null, 2),
);

let allPass = true;
for (const [variant, r] of Object.entries(results)) {
  const pass =
    r.afterBack.bfcacheRestored &&
    r.afterBack.expanded &&
    r.afterBack.ariaExpanded === 'true' &&
    r.afterBack.hash === '#sec-risk' &&
    r.afterBack.focusedIsToggle &&
    r.onHome.isHome &&
    r.onHome.hash === '';
  results[variant].pass = pass;
  if (!pass) allPass = false;
  console.log(`${variant}: ${pass ? 'PASS' : 'FAIL'}`, JSON.stringify(r.afterBack), JSON.stringify(r.onHome));
}
console.log('\nbfcache 报告: measurements/bfcache-report.json');
process.exit(allPass ? 0 : 1);
