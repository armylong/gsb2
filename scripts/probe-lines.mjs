import { chromium } from 'playwright-core';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:4173/', { waitUntil: 'networkidle' });
await page.waitForFunction(() => window.__proof?.layout?.pages?.length > 0);
await page.locator('.doc-tab', { hasText: '递归与分治' }).click();
await new Promise(r => setTimeout(r, 800));

const probe = await page.evaluate(() => {
  const out = {};
  const probeHost = (sel, label) => {
    const host = document.querySelector(sel);
    if (!host) return (out[label] = 'MISSING');
    const rt = host.getBoundingClientRect().top;
    const range = document.createRange();
    range.selectNodeContents(host);
    const rects = Array.from(range.getClientRects()).map(r => [+(r.top - rt).toFixed(1), +(r.bottom - rt).toFixed(1), +r.height.toFixed(1)]);
    const cs = getComputedStyle(host);
    out[label] = { tag: host.tagName, lh: cs.lineHeight, fs: cs.fontSize, rects };
  };
  probeHost('.measure-surface [data-block-id="d2-ex-merge"] .ex-title', 'ex-title');
  probeHost('.measure-surface [data-block-id="d2-ex-merge"] .ex-p0', 'ex-p0');
  probeHost('.measure-surface [data-block-id="d2-ex-merge"] .ex-p:last-child', 'ex-p-last');
  probeHost('.measure-surface [data-block-id="d1-tight"]', 'd1-tight');
  // 给 ex-p 加上 class 索引不行，直接取第一个 ex-p
  const firstP = document.querySelector('.measure-surface [data-block-id="d2-ex-merge"] .ex-p');
  const rt = firstP.getBoundingClientRect().top;
  const r2 = document.createRange(); r2.selectNodeContents(firstP);
  out.exFirstPDirect = Array.from(r2.getClientRects()).map(r => [+(r.top-rt).toFixed(1), +(r.bottom-rt).toFixed(1), +r.height.toFixed(1)]);
  return out;
});
console.log(JSON.stringify(probe, null, 1));
await browser.close();
