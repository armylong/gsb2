// 临时冒烟：验证生产构建下 worker / legacy 两条导出链路与下载。
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { CROP_A } from '../image-spec.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:4319';
const OUT = '/tmp/wax-preview/smoke';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ headless: true });
const errors = [];

async function runEngine(engine, presetId, name) {
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`[${engine}] console: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`[${engine}] pageerror: ${e.message}`));

  const downloadPromise = page.waitForEvent('download', { timeout: 180000 });
  await page.goto(`${BASE}/?engine=${engine}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__WAX__ && document.querySelector('#source-img')?.naturalWidth > 0, null, { timeout: 60000 });
  await page.evaluate((crop) => window.__WAX__.setCrop(crop), CROP_A);

  await page.click('#btn-open-export');
  await page.waitForSelector('#export-dialog.is-open', { timeout: 15000 });
  await page.fill('#export-filename', name);
  await page.check(`input[name="export-engine"][value="${engine}"]`).catch(() => {});
  await page.check(`input[name="export-preset"][value="${presetId}"]`);
  // 触发 change 样式/脏标记
  await page.dispatchEvent(`input[name="export-preset"][value="${presetId}"]`, 'change');

  const t0 = Date.now();
  await page.click('#btn-export-start');
  const download = await downloadPromise;
  const saved = `${OUT}/${name}.${download.suggestedFilename().split('.').pop()}`;
  await download.saveAs(saved);
  await page.waitForFunction(
    () => ['done', 'error', 'canceled'].includes(window.__WAX_STATE__.job?.status),
    { timeout: 180000 },
  );
  const job = await page.evaluate(() => window.__WAX_STATE__.job);
  const perf = await page.evaluate(() => ({
    longtasks: window.__WAX_PERF__.longtasks,
    keys: window.__WAX_PERF__.keys.length,
  }));
  console.log(`[${engine}/${presetId}] ${Date.now() - t0}ms ->`, download.suggestedFilename(), 'saved', saved);
  console.log('  job:', JSON.stringify({ status: job.status, progress: job.progress, bytes: job.bytes, elapsedMs: job.elapsedMs, phase: job.phase, error: job.error }));
  console.log('  longtasks:', perf.longtasks.map((t) => `${t.duration.toFixed(0)}ms@${t.startTime.toFixed(0)}`).join(', ') || 'none');
  await context.close();
  return saved;
}

await runEngine('worker', 'a4-standard', 'smoke-worker-std');
await runEngine('worker', 'a4-hd', 'smoke-worker-hd');
await runEngine('legacy', 'a4-standard', 'smoke-legacy-std');
console.log('errors:', errors.length ? errors : 'none');
await browser.close();
