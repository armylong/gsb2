// 生成讲义一在 17px 临界档的视口截图与打印 PDF，用于人工视觉对照。
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.argv[2] ?? 'http://localhost:4173';
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(BASE, { waitUntil: 'networkidle' });
await page.waitForFunction(() => window.__proof?.layout?.pages?.length > 0);
await page.locator('.doc-tab', { hasText: '平衡查找树' }).click();
await page.waitForFunction(() => window.__proof?.work?.id === 'd1');
// 切到 17px
await page.locator('input[aria-label="正文字号像素"]').evaluate((el) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(el, '17');
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForFunction(() => window.__proof?.settings?.fontSize === 17);
await new Promise((r) => setTimeout(r, 500));
const sum = await page.evaluate(() => {
  const L = window.__proof.layout;
  return L.pages.map((p) => ({
    i: p.index + 1,
    segs: p.segs.map((s) => `${s.blockId}[${s.start}-${s.end}]${s.contAfter ? '↓' : ''}${s.contBefore ? '↑' : ''}`),
    fn: p.footnotes.map((f) => `#${f.number}:${f.noteId}`),
  }));
});
console.log(JSON.stringify(sum, null, 1));
await page.screenshot({ path: 'verify-out/d1-17-view.png' });
await page.pdf({ path: 'verify-out/print-d1-a4-17.pdf', preferCSSPageSize: true, printBackground: true });
console.log('saved verify-out/d1-17-view.png and print-d1-a4-17.pdf');
await browser.close();
