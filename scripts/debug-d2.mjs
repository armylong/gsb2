import { chromium } from 'playwright-core';
import fs from 'node:fs';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', e => errs.push('PAGEERROR ' + e.message));
await page.goto('http://localhost:4173/', { waitUntil: 'networkidle' });
await page.waitForFunction(() => window.__proof?.layout?.pages?.length > 0);
await page.locator('.doc-tab', { hasText: '递归与分治' }).click();
await page.waitForFunction(() => window.__proof?.work?.id === 'd2');
await new Promise(r => setTimeout(r, 900));

const p = await page.evaluate(() => window.__proof);
fs.writeFileSync('verify-out/d2-state.json', JSON.stringify({ work: p.work, metrics: p.metrics, g: p.layout.geometry, noteOrder: p.layout.noteOrder }, null, 2));

const ex = p.metrics.blocks['d2-ex-merge'];
console.log('exMerge rootH', Math.round(ex.rootH), 'lines', ex.lines.length);
console.log('lines [top,bottom,h,cites]:');
ex.lines.forEach((l, i) => console.log(i, [l.top.toFixed(1), l.bottom.toFixed(1), l.height.toFixed(1)], l.cites.map(c => c.noteId).join('+')));

const markers = await page.evaluate(() => {
  const el = document.querySelector('.measure-surface [data-block-id="d2-ex-merge"]');
  const rt = el.getBoundingClientRect().top;
  return Array.from(el.querySelectorAll('[data-cite-instance]')).map(mk => {
    const r = mk.getBoundingClientRect();
    return { note: mk.dataset.noteId, top: +(r.top - rt).toFixed(1), bottom: +(r.bottom - rt).toFixed(1) };
  });
});
console.log('markers', JSON.stringify(markers));
console.log('pages', JSON.stringify(p.layout.pages.map(pg => ({ i: pg.index + 1, segs: pg.segs.map(s => `${s.blockId}[${s.start}-${s.end}]`), breakId: pg.breakId })), null, 1));
console.log('CONSOLE ERRORS:', errs);
await browser.close();
