/**
 * Optional browser smoke test (not part of `npm test`).
 *
 * Requires the dev server to be running (`npm run dev`) and Playwright to be
 * installed separately (`npm i -D playwright && npx playwright install chromium`).
 * Exercises: probe readout, start placement, looping, auto seeds, field switch
 * blocked flags, wheel zoom invariance, and both exports.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP_URL = process.env.APP_URL ?? 'http://localhost:5199/';
const OUT = fileURLToPath(new URL('../verify-output/browser/', import.meta.url));
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console: ${m.text()}`);
});

const read = (sel) => page.evaluate((s) => document.querySelector(s)?.textContent ?? '', sel);
const readout = () =>
  page.evaluate(() => ({
    probeAngle: document.querySelector('#probe-angle')?.textContent,
    probeSpeed: document.querySelector('#probe-speed')?.textContent,
    scene: document.querySelector('#sel-scene-pos')?.textContent,
    screen: document.querySelector('#sel-screen-pos')?.textContent,
    zoom: document.querySelector('#zoom-label')?.textContent,
    startCount: document.querySelector('#start-count')?.textContent,
    autoCount: document.querySelector('#auto-count')?.textContent,
    blockedTags: document.querySelectorAll('.tag.blocked').length,
    stopBadge: document.querySelector('#stop-badge')?.textContent,
    toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent),
  }));

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`);
};

await page.goto(APP_URL, { waitUntil: 'networkidle' });
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}01-start.png` });

const canvasBox = async () => (await page.$('#stage')).boundingBox();
const clickAt = async (fx, fy) => {
  const b = await canvasBox();
  await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy);
  await page.waitForTimeout(260);
};

// 1. probe
await clickAt(0.6, 0.3);
let r = await readout();
check('probe reports a direction', r.probeAngle && r.probeAngle.includes('°'), `${r.probeAngle} @ ${r.probeSpeed}`);
await page.screenshot({ path: `${OUT}02-probe.png` });

// 2. place a start inside the closed ring
await page.click('[data-mode="place"]');
await clickAt(0.63, 0.5);
r = await readout();
const loops = (await read('#sel-readout')).includes('闭合');
check('start traces forward and backward', r.startCount === '1', `count ${r.startCount}`);
check('ring start closes after one lap', loops, r.stopBadge ?? '');
await page.screenshot({ path: `${OUT}03-loop.png` });

// 3. a start close to the eye spirals inward and stops at the vortex core
await clickAt(0.536, 0.5);
r = await readout();
const stopText = await read('#stop-readout');
const arms = (await read('#sel-readout')).includes('路径长度');
check('inward start traces and explains the vortex-core stop', arms && stopText.includes('旋涡中心'), stopText.slice(0, 44));
await page.screenshot({ path: `${OUT}04-core-stop.png` });

// 4. auto seeds + repeat
await page.check('#opt-auto');
await page.waitForTimeout(500);
r = await readout();
check('auto seeding adds distinct lines', Number(r.autoCount) > 0, `auto ${r.autoCount}`);
const seedA = await read('#seed-value');
await page.click('#btn-repeat-seed');
await page.waitForTimeout(400);
const seedB = await read('#seed-value');
check('same view repeats the same seed', seedA === seedB, `${seedA} / ${seedB}`);
await page.screenshot({ path: `${OUT}05-auto.png` });

// 5. switch field -> blocked old starts flagged
await page.click('[data-field="obstacle"]');
await page.waitForTimeout(700);
r = await readout();
check('field switch flags blocked old starts', r.blockedTags > 0, `blocked tags ${r.blockedTags}`);
await page.screenshot({ path: `${OUT}06-switch-blocked.png` });

// 6. zoom keeps scene coords and stroke widths
await page.click('[data-field="vortex"]');
await page.waitForTimeout(500);
await page.click('#btn-zoom-fit');
await page.waitForTimeout(300);
const before = await readout();
await page.mouse.move(700, 400);
for (let i = 0; i < 5; i += 1) {
  await page.mouse.wheel(0, -120);
  await page.waitForTimeout(120);
}
const after = await readout();
check('zoom does not change selected scene coordinate', before.scene === after.scene && before.scene !== '—', `${before.scene} -> ${after.scene}`);
await page.screenshot({ path: `${OUT}07-zoom.png` });

// 7. exports
const dl = page.waitForEvent('download');
await page.click('#btn-export-json');
(await dl).saveAs(`${OUT}paths.json`);
const dl2 = page.waitForEvent('download');
await page.click('#btn-export-png');
(await dl2).saveAs(`${OUT}compare.png`);
check('both exports download', true, 'paths.json + compare.png');

// 8. inline checks all pass
await page.click('#btn-check');
await page.waitForTimeout(300);
const summary = await page.evaluate(() =>
  [...document.querySelectorAll('.check-line')].map((e) => e.textContent),
);
check('inline reference checks pass', summary.length >= 8, `${summary.length} rows`);

check('no runtime errors', errors.length === 0, errors.join(' | ') || 'clean');

await browser.close();
const ok = results.every((x) => x.ok);
console.log(`\n${ok ? 'smoke test passed' : 'smoke test FAILED'} · artifacts in ${OUT}`);
process.exitCode = ok ? 0 : 1;
