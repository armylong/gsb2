import { chromium } from 'playwright-core';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
await page.goto('http://localhost:4173/', { waitUntil: 'networkidle' });
await page.waitForFunction(() => window.__proof?.layout?.pages?.length > 0);
await page.locator('.doc-tab', { hasText: '平衡查找树' }).click();
await page.waitForFunction(() => window.__proof?.work?.id === 'd1');
// 字号 17、缩放 100
for (const [label, v] of [['正文字号像素', '17'], ['预览缩放百分比', '100']]) {
  await page.locator(`input[aria-label="${label}"]`).evaluate((el, val) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, v);
}
await page.waitForFunction(() => window.__proof?.settings?.fontSize === 17);
await new Promise(r => setTimeout(r, 600));

const diag = await page.evaluate(() => {
  const sheets = Array.from(document.querySelectorAll('.sheet'));
  const out = [];
  sheets.forEach((sheet, si) => {
    sheet.querySelectorAll('.seg-slice[data-block-id="d1-tight"]').forEach((seg) => {
      const win = seg.querySelector('.clip-window');
      const inner = seg.querySelector('.clip-inner');
      const p = seg.querySelector('[data-block-id="d1-tight"]');
      const mk = p?.querySelector('[data-cite-instance]');
      const segR = seg.getBoundingClientRect();
      const winR = win.getBoundingClientRect();
      const pR = p.getBoundingClientRect();
      const mkR = mk?.getBoundingClientRect();
      out.push({
        sheet: si + 1,
        winStyleH: win.style.height,
        winRectH: Math.round(winR.height * 10) / 10,
        winOverflow: getComputedStyle(win).overflow,
        innerTransform: inner.style.transform,
        pOffsetH: p.offsetHeight,
        pRectH: Math.round(pR.height * 10) / 10,
        markerRelativeToP: mkR ? {
          top: +(mkR.top - pR.top).toFixed(1), bottom: +(mkR.bottom - pR.top).toFixed(1),
          left: +(mkR.left - pR.left).toFixed(1),
        } : null,
        markerRelativeToWin: mkR ? {
          top: +(mkR.top - winR.top).toFixed(1), bottom: +(mkR.bottom - winR.top).toFixed(1),
        } : null,
        segText: seg.textContent.slice(0, 40),
      });
    });
  });
  // 引擎里的行模型
  const m = window.__proof.metrics.blocks['d1-tight'];
  return { diag: out, lines: m.lines.map((l, i) => [i, +l.top.toFixed(1), +l.bottom.toFixed(1), l.cites.map(c => c.noteId).join('+')]), rootH: m.rootH };
});
console.log(JSON.stringify(diag, null, 1));
// 截第 2 页里 d1-tight 切片窗口的高清图
const target = page.locator('.sheet').nth(1).locator('.seg-slice[data-block-id="d1-tight"] .clip-window').first();
await target.screenshot({ path: 'verify-out/probe-cut-p2.png' }).catch(e => console.log('shot err', e.message));
const target3 = page.locator('.sheet').nth(2).locator('.seg-slice[data-block-id="d1-tight"]').first();
await target3.screenshot({ path: 'verify-out/probe-cut-p3.png' }).catch(e => console.log('shot3 err', e.message));
await browser.close();
