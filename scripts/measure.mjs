// First-screen script-byte comparison between the two production builds.
//
// Loads each build's visitor page in a fresh browser context with a cold
// cache, records every script the first screen pulls before it goes idle, and
// reports transfer bytes. The control build is the "co-loaded" baseline; the
// lean build must be at least 50% smaller.
//
// Usage: node scripts/measure.mjs [--port 4810] [--json]

import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';

const CHROME =
  process.env.CHROME_PATH ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const PORT = Number(process.env.PORT) || 4810;
const args = process.argv.slice(2);
const asJson = args.includes('--json');

if (!existsSync(CHROME)) {
  console.error(`Chrome not found at ${CHROME}. Set CHROME_PATH.`);
  process.exit(2);
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true });

async function measure(path) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const scripts = [];
  page.on('response', async (response) => {
    const request = response.request();
    if (request.resourceType() !== 'script') return;
    const headers = await response.allHeaders();
    const length = Number(headers['content-length']);
    if (!Number.isFinite(length)) return;
    scripts.push({
      url: new URL(response.url()).pathname,
      bytes: length,
      encoded: Number(headers['content-encoding'] ? 0 : length),
    });
  });
  await page.goto(`http://127.0.0.1:${PORT}${path}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__stageVisitor, null, { timeout: 15000 });
  await page.waitForTimeout(250);
  const perf = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    return {
      domContentLoaded: nav?.domContentLoadedEventEnd ?? null,
      loadEvent: nav?.loadEventEnd ?? null,
      marks: window.__stageVisitor.perf().marks.map((m) => ({ name: m.name, t: Math.round(m.t) })),
    };
  });
  await context.close();
  const total = scripts.reduce((sum, entry) => sum + entry.bytes, 0);
  return { path, total, scripts, perf };
}

const lean = await measure('/');
const control = await measure('/control/index.html');
await browser.close();

const reduction = control.total ? 1 - lean.total / control.total : 0;

const report = {
  unit: 'bytes (uncompressed transfer, content-length)',
  lean: { total: lean.total, scripts: lean.scripts },
  control: { total: control.total, scripts: control.scripts },
  reduction,
  pass: reduction >= 0.5,
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log('Build      scripts   bytes');
  console.log('lean      ', String(lean.scripts.length).padStart(6), String(lean.total).padStart(10));
  console.log('control   ', String(control.scripts.length).padStart(6), String(control.total).padStart(10));
  console.log('');
  console.log(`first-screen script reduction: ${(reduction * 100).toFixed(1)}%  (requirement: ≥ 50%)`);
  console.log(report.pass ? 'PASS' : 'FAIL');
  console.log('');
  for (const entry of lean.scripts) console.log(`  lean     ${String(entry.bytes).padStart(9)}  ${entry.url}`);
  for (const entry of control.scripts) console.log(`  control  ${String(entry.bytes).padStart(9)}  ${entry.url}`);
}

process.exit(report.pass ? 0 : 1);
