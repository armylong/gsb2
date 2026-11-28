/* eslint-disable no-console */
// 无头冒烟：驱动系统 Chrome 打开本地 Vite 页面，
// 1) 收集 WebGL/JS 报错；2) 跑全部预设并执行应用内核对；3) 保存截图人工复核。
// 用法：node scripts/smoke.mjs <vite-origin>（默认 http://127.0.0.1:5186）
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', '.smoke-out');
mkdirSync(OUT, { recursive: true });
const origin = process.argv[2] ?? 'http://127.0.0.1:5186';
const CHROME =
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const failures = [];

async function main() {
  // 每次用全新唯一临时 profile，彻底避免残留 SingletonLock 导致启动挂起
  const profileDir = mkdtempSync(join(tmpdir(), 'slab-smoke-'));
  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: 'new',
      userDataDir: profileDir,
      timeout: 30000,
      dumpio: false,
      args: [
        '--no-sandbox',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-background-networking',
        '--use-angle=metal',
        '--enable-unsafe-swiftshader',
        '--window-size=1400,900',
        '--disable-gpu-sandbox',
      ],
    });
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900, deviceScaleFactor: 1 });

  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));
  page.on('requestfailed', (r) => errors.push(`REQFAIL: ${r.url()}`));

  await page.goto(origin, { waitUntil: 'networkidle0', timeout: 30000 });
  await page.waitForFunction(() => !!window.__APP__, { timeout: 10000 });
  await new Promise((r) => setTimeout(r, 800));

  // 截图：初始斜视场景
  await page.screenshot({ path: join(OUT, '01-oblique-preset1.png') });

  // 正视图
  await page.evaluate(() => {
    window.__APP__.viewTop();
  });
  await new Promise((r) => setTimeout(r, 400));
  await page.screenshot({ path: join(OUT, '02-topview.png') });

  // 斜视对照
  await page.evaluate(() => {
    window.__APP__.viewOblique();
  });
  await new Promise((r) => setTimeout(r, 300));

  // 逐个预设：应用 → 截图 → 运行核对
  const presetNames = await page.evaluate(() => {
    const names = [];
    document
      .querySelectorAll('#gui-root .lil-gui select option')
      .forEach((o) => names.push(o.textContent));
    return names;
  });

  const reports = [];
  for (let i = 0; i < presetNames.length; i++) {
    const name = presetNames[i];
    await page.evaluate((n) => {
      const sel = document.querySelector('#gui-root .lil-gui select');
      sel.value = [...sel.options].find((o) => o.textContent === n).value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }, name);
    await new Promise((r) => setTimeout(r, 500));
    await page.screenshot({ path: join(OUT, `preset-${i + 1}-${i + 1}.png`) });

    await page.evaluate(() => window.__APP__.runLocalVerify());
    await new Promise((r) => setTimeout(r, 200));
    const report = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#verify-body .verify-row')].map(
        (el) => el.textContent.replace(/\s+/g, ' ').trim(),
      );
      const head = document
        .querySelector('#verify-body div')
        ?.textContent.replace(/\s+/g, ' ')
        .trim();
      return { head, rows };
    });
    reports.push({ name, ...report });
  }

  // 交换 A/B（预设 4 同覆盖）后再核对
  await page.evaluate(() => window.__APP__.swapAB());
  await new Promise((r) => setTimeout(r, 300));
  await page.evaluate(() => window.__APP__.runLocalVerify());
  await new Promise((r) => setTimeout(r, 200));
  await page.screenshot({ path: join(OUT, '05-after-swap.png') });
  const swapReport = await page.evaluate(() =>
    [...document.querySelectorAll('#verify-body .verify-row')].map((el) =>
      el.textContent.replace(/\s+/g, ' ').trim(),
    ),
  );

  // 截图功能（触发下载在无头环境忽略，只验证不抛错）
  const captureOk = await page.evaluate(() => {
    try {
      window.__APP__.captureShots();
      return true;
    } catch (e) {
      return String(e);
    }
  });

  // 读数面板内容快照
  const readouts = await page.evaluate(() =>
    [...document.querySelectorAll('#readout-body .sample-card')].map((c) =>
      c.textContent.replace(/\s+/g, ' ').trim().slice(0, 220),
    ),
  );

  writeFileSync(
    join(OUT, 'reports.json'),
    JSON.stringify(
      { errors, reports, swapReport, captureOk, readouts },
      null,
      2,
    ),
  );

  if (errors.length) failures.push(`控制台错误 ${errors.length} 条`);
  for (const r of reports) {
    if (!r.head?.includes('全部通过')) {
      failures.push(`预设「${r.name}」核对未全通过: ${r.head}`);
    }
  }
  if (captureOk !== true) failures.push(`截图抛错: ${captureOk}`);

  console.log('\n===== 核对结果 =====');
  for (const r of reports) {
    console.log(`\n[${r.name}] ${r.head}`);
    r.rows.forEach((x) => console.log('  ' + x));
  }
  console.log('\n[交换后再核对]');
  swapReport.forEach((x) => console.log('  ' + x));
  console.log(`\n控制台错误: ${errors.length}`);
  errors.slice(0, 10).forEach((e) => console.log('  ' + e));
  console.log(`\n截图目录: ${OUT}`);

  if (failures.length) {
    console.error('\nSMOKE FAILED:');
    failures.forEach((f) => console.error(' - ' + f));
    process.exitCode = 1;
  } else {
    console.log('\nSMOKE PASSED');
  }
  } finally {
    if (browser) await browser.close().catch(() => {});
    rmSync(profileDir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
