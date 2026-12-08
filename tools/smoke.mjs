import puppeteer from 'puppeteer-core';

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-first-run', '--no-default-browser-check', '--disable-background-networking']
});
const page = await browser.newPage();
await page.setViewport({ width: 1360, height: 900 });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

await page.goto('http://127.0.0.1:8123/', { waitUntil: 'networkidle0' });
await new Promise((r) => setTimeout(r, 500));
const mark = await page.evaluate(() => window.__BENCH_TRACE__.marks);
console.log('marks:', JSON.stringify(mark));
const baseTitle = await page.evaluate(() => {
  const el = document.querySelector('.sum-row[data-item="thermal"] .sum-row__title');
  const cs = getComputedStyle(el);
  return { fs: cs.fontSize, fw: cs.fontWeight, color: cs.color };
});
console.log('summary title computed:', JSON.stringify(baseTitle));

await page.click('[data-open="thermal"]');
await page.waitForFunction(() => window.__BENCH_TRACE__.events.some((e) => e.type === 'mount:complete' && e.kind === 'thermal'), { timeout: 10000 });
const panel = await page.evaluate(() => {
  const p = document.querySelector('[data-explain-panel="thermal"]');
  const cs = getComputedStyle(p);
  const rules = [...document.styleSheets].filter((s) => (s.href || '').includes('thermal.css')).map((s) => { try { return s.cssRules.length; } catch { return -1; } });
  return { scope: p?.getAttribute('data-explain-panel'), accent: cs.getPropertyValue('--ex-thermal-accent').trim(), rules };
});
console.log('thermal panel:', JSON.stringify(panel));
await page.screenshot({ path: 'evidence/smoke-thermal.png' });

// switch to insulation
await page.click('[data-switch="insulation"]');
await page.waitForFunction(() => window.__BENCH_TRACE__.events.some((e) => e.type === 'mount:complete' && e.kind === 'insulation'), { timeout: 10000 });
const ins = await page.evaluate(() => {
  const p = document.querySelector('[data-explain-panel="insulation"]');
  const t = document.querySelector('[data-explain-panel="thermal"]');
  return { insScope: p?.getAttribute('data-explain-panel'), insAccent: getComputedStyle(p).getPropertyValue('--ex-ins-accent').trim(), thermalStillInDom: !!t, drawerHidden: document.getElementById('explainDrawer').hidden };
});
console.log('insulation after switch:', JSON.stringify(ins));

// close and check summary style unchanged
await page.click('#drawerClose');
await new Promise((r) => setTimeout(r, 200));
const after = await page.evaluate(() => {
  const el = document.querySelector('.sum-row[data-item="thermal"] .sum-row__title');
  const cs = getComputedStyle(el);
  return { fs: cs.fontSize, fw: cs.fontWeight, color: cs.color, drawerHidden: document.getElementById('explainDrawer').hidden, thermalPanel: !!document.querySelector('[data-explain-panel="thermal"]') };
});
console.log('summary after close:', JSON.stringify(after));
console.log('errors:', errors.length ? errors : 'none');
await browser.close();
