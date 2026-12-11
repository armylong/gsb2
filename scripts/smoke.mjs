import { chromium } from '@playwright/test';

// Unattended contract checks against the production build. The Playwright
// suite under tests/ is the exhaustive one; this script is a quick smoke run.
const BASE = process.env.BASE_URL ?? 'http://localhost:4173';
const browser = await chromium.launch({
  channel: process.env.PW_CHANNEL ?? 'chrome',
  headless: true,
});
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
const requests = [];
page.on('response', async (res) => {
  try {
    requests.push({ url: res.url(), bytes: (await res.body()).length, type: res.request().resourceType() });
  } catch {
    /* redirects/aborts have no body */
  }
});

const started = Date.now();
await page.goto(BASE, { waitUntil: 'domcontentloaded' });
await page.locator('[data-test="station-title"]').waitFor({ timeout: 30_000 });
await page.locator('[data-test="reading-value"]').waitFor({ timeout: 30_000 });
const tti = Date.now() - started;

const initialHistory = requests.filter((r) => r.url.includes('/history'));
const chartModule = requests.filter((r) => /TrendChart|trend/i.test(r.url));
const total = requests.reduce((sum, r) => sum + r.bytes, 0);

await page.locator('[data-test="history-open"]').click();
await page.locator('[data-test="trend-canvas"]').waitFor({ timeout: 60_000 });
const historyBytes = requests.filter((r) => r.url.includes('/history')).reduce((s, r) => s + r.bytes, 0);
const moduleBytes = requests.filter((r) => /TrendChart|trend/i.test(r.url)).reduce((s, r) => s + r.bytes, 0);

console.log(
  JSON.stringify(
    {
      ttiMs: tti,
      historyRequestsBeforeOpen: initialHistory.length,
      chartModuleRequestsBeforeOpen: chartModule.length,
      coldOpenTransferBytes: total,
      historyPayloadBytes: historyBytes,
      trendModuleBytes: moduleBytes,
    },
    null,
    2,
  ),
);

await browser.close();
process.exit(0);
