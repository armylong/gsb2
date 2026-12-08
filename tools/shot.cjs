const { chromium } = require('playwright-core');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 2 });
  await page.goto('http://127.0.0.1:4960/index.html');
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  await page.evaluate(() => { window.__ruler.setMm(64.5, '演示'); window.__ruler.setOffset(0, 20); });
  await page.waitForTimeout(200);
  await page.screenshot({ path: 'tools/out/ui-wide.png' });
  await page.setViewportSize({ width: 420, height: 860 });
  await page.waitForTimeout(150);
  await page.screenshot({ path: 'tools/out/ui-narrow.png' });
  await browser.close();
})();
