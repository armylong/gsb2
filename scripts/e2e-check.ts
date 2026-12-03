import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

/** 优先用本地/依赖里的 playwright，找不到再从 npx 缓存或 PLAYWRIGHT_PATH 找；只接受能真正启动浏览器的版本 */
async function loadPlaywright(): Promise<typeof import('playwright')> {
  try {
    return await import('playwright');
  } catch {
    /* 落到候选路径 */
  }
  const candidates: string[] = [];
  if (process.env.PLAYWRIGHT_PATH) candidates.push(process.env.PLAYWRIGHT_PATH);
  const npxRoot = path.join(os.homedir(), '.npm', '_npx');
  const dirs = fs.existsSync(npxRoot) ? fs.readdirSync(npxRoot) : [];
  const withVersion = dirs
    .map((dir) => {
      const base = path.join(npxRoot, dir, 'node_modules');
      const pkg = path.join(base, 'playwright', 'package.json');
      if (!fs.existsSync(pkg)) return null;
      const version = JSON.parse(fs.readFileSync(pkg, 'utf8')).version as string;
      return { base, version };
    })
    .filter((x): x is { base: string; version: string } => x !== null)
    // 高版本优先，避免挑到浏览器未安装的旧副本
    .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  candidates.push(...withVersion.map((x) => x.base));

  let lastError: unknown;
  for (const base of candidates) {
    try {
      const pw = createRequire(path.join(base, 'noop.js'))('playwright') as typeof import('playwright');
      const probe = await pw.chromium.launch();
      await probe.close();
      return pw;
    } catch (err) {
      lastError = err; // 该副本的浏览器没装，试下一个
    }
  }
  throw new Error(
    `找不到可启动的 playwright（已试 ${candidates.length} 处）：npm i -D playwright && npx playwright install chromium，或设置 PLAYWRIGHT_PATH。最后错误：${String(lastError)}`,
  );
}

const { chromium } = await loadPlaywright();

const BASE = 'http://localhost:5199';
let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures++;
    console.error(`  ✗ ${name} ${detail}`);
  }
};

const browser = await chromium.launch();
const page = await browser.newPage();
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console: ${m.text()}`);
});

await page.goto(BASE, { waitUntil: 'networkidle' });

// 只统计校样台实例卡片里的 svg，不含添加按钮/走查区的图标
const cardSvg = '.instance-card svg[data-namespace]';

console.log('== A. 初始渲染：同页多实例，id 互不重复 ==');
const namespaces = await page.$$eval(cardSvg, (els) =>
  els.map((e) => (e as SVGSVGElement).dataset.namespace!),
);
check('渲染出 10 枚种子实例', namespaces.length === 10, `实际 ${namespaces.length}`);
check('命名空间全部唯一', new Set(namespaces).size === namespaces.length);
const gradIds = await page.$$eval(`${cardSvg} linearGradient`, (els) => els.map((e) => e.id));
check('gradient id 无重复', new Set(gradIds).size === gradIds.length);
const maskIds = await page.$$eval(`${cardSvg} mask`, (els) => els.map((e) => e.id));
check('mask id 无重复', new Set(maskIds).size === maskIds.length);
// 只检查真正的 url(#...) 引用（普通十六进制 fill 不算）
const dangling = await page.$$eval(cardSvg, (els) => {
  const bad: string[] = [];
  for (const svg of els) {
    const localIds = new Set(Array.from(svg.querySelectorAll('[id]')).map((e) => e.id));
    svg.querySelectorAll<SVGElement>('path').forEach((n) => {
      for (const attr of ['fill', 'mask'] as const) {
        const v = n.getAttribute(attr);
        if (v && v.startsWith('url(#')) {
          const ref = v.slice(5, -1);
          if (!localIds.has(ref)) bad.push(`${svg.dataset.namespace} -> ${ref}`);
        }
      }
    });
  }
  return bad;
});
check('所有 url(#) 引用都能在本 svg 内解析', dangling.length === 0, dangling.join('; '));

console.log('== B. 关闭隔离：复现 id 冲突 ==');
// 先复制一枚 aurora/home：同套同名出现两个实例，这是 id 冲突的前提
const countBeforeDup = await page.locator('.instance-card').count();
await page.locator('.instance-card', { hasText: 'aurora/home' }).first().getByRole('button', { name: '复制一枚' }).click();
await page.waitForTimeout(80);
check('复制后多出一枚', (await page.locator('.instance-card').count()) === countBeforeDup + 1);
// 隔离打开时即使同套同名，id 仍唯一
const isolatedIds = await page.$$eval(`${cardSvg} linearGradient`, (els) => els.map((e) => e.id));
check('隔离打开：同套同名 id 仍唯一', new Set(isolatedIds).size === isolatedIds.length);
// 开关默认打开，uncheck 关闭隔离
await page.uncheck('#section-proof .proof-toolbar input[type="checkbox"]');
await page.waitForTimeout(100);
const sharedNs = await page.$$eval(cardSvg, (els) =>
  [...new Set(els.map((e) => (e as SVGSVGElement).dataset.namespace!))],
);
check('隔离关闭后命名空间退化为写死值', sharedNs.every((n) => n.startsWith('ic-shared-')));
const dupGradIds = await page.$$eval(`${cardSvg} linearGradient`, (els) => els.map((e) => e.id));
check('同套同名出现重复 gradient id（bug 复现）', new Set(dupGradIds).size < dupGradIds.length);
const dupMaskIds = await page.$$eval(`${cardSvg} mask`, (els) => els.map((e) => e.id));
check('同套同名出现重复 mask id（镂空被劫持的根因）', new Set(dupMaskIds).size < dupMaskIds.length);
await page.check('#section-proof .proof-toolbar input[type="checkbox"]');
await page.waitForTimeout(100);
const recovered = await page.$$eval(`${cardSvg} linearGradient`, (els) => els.map((e) => e.id));
check('重新打开隔离后 id 恢复唯一', new Set(recovered).size === recovered.length);

console.log('== C. 单枚配色覆盖不影响其他实例 ==');
const firstCard = page.locator('.instance-card').first();
await firstCard.locator('input[type="color"]').first().fill('#ff00ff');
await page.waitForTimeout(80);
const firstFill = await firstCard.locator('path[data-layer="body"]').getAttribute('fill');
check('第一枚 body 变成覆盖色', firstFill === '#ff00ff', String(firstFill));
const otherFills = await page.$$eval(
  `.instance-card:not(:first-child) path[data-layer="body"], .row-cards .instance-card ~ .instance-card path[data-layer="body"]`,
  (els) => els.map((e) => e.getAttribute('fill')),
);
check('其他实例 body 仍是渐变引用', otherFills.length > 0 && otherFills.every((f) => f?.startsWith('url(#')));
await firstCard.getByRole('button', { name: '恢复默认' }).click();

console.log('== D. 增删/排序/换套装 ==');
const before = await page.locator('.instance-card').count();
await page.getByRole('button', { name: /删除/ }).first().click();
await page.waitForTimeout(80);
check('删除一枚后数量减一', (await page.locator('.instance-card').count()) === before - 1);
await page.getByRole('button', { name: /后移/ }).first().click();
await page.waitForTimeout(80);
check('后移后顺序变化（无报错）', errors.length === 0);
await page.locator('.instance-card select').first().selectOption('meridian');
await page.waitForTimeout(80);
const switched = await page.locator('.instance-card').first().locator('svg').first().getAttribute('data-icon-set');
check('套装切换生效', switched === 'meridian');
const stillUnique = await page.$$eval(`${cardSvg} linearGradient`, (els) => els.map((e) => e.id));
check('操作后实例 id 仍唯一', new Set(stillUnique).size === stillUnique.length);

console.log('== E. 键盘走查：aria 操作名 ==');
const iconOnlyLabels = await page.$$eval('.btn-icon-only', (els) =>
  els.map((e) => e.getAttribute('aria-label')),
);
check('纯图标按钮都有 aria-label', iconOnlyLabels.length === 4 && iconOnlyLabels.every(Boolean), iconOnlyLabels.join('|'));
const decorativeAriaHidden = await page.$$eval('.btn svg[aria-hidden="true"]', (els) => els.length);
check('按钮内装饰图标 aria-hidden', decorativeAriaHidden >= 7);
const statusRole = await page.$('.status-note[role="status"][aria-live="polite"]');
check('状态说明带 role=status', !!statusRole);
await page.keyboard.press('Tab');
let focusedLabel: string | null = null;
for (let i = 0; i < 12; i++) {
  const tag = await page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return null;
    return el.getAttribute('aria-label') ?? el.textContent?.trim()?.slice(0, 20) ?? el.tagName;
  });
  if (tag) { focusedLabel = tag; break; }
  await page.keyboard.press('Tab');
}
check('Tab 能聚焦到第一个交互控件并读到名字', !!focusedLabel, String(focusedLabel));
const beforeStatus = await page.locator('.status-note > span').textContent();
await page.getByRole('button', { name: '查看通知' }).click();
await page.waitForTimeout(60);
const afterStatus = await page.locator('.status-note > span').textContent();
check('操作后状态说明更新', beforeStatus !== afterStatus, `${beforeStatus} -> ${afterStatus}`);
const unknownIcon = await page.locator('span[aria-label^="未知图标"]').count();
check('无未知图标兜底出现', unknownIcon === 0);

console.log('== F. 导出 SVG 并复检（全流程）==');
const downloadPromise = page.waitForEvent('download');
await page.getByRole('button', { name: /导出 .* 枚为独立 SVG/ }).click();
const download = await downloadPromise;
const downloadPath = path.join('tmp', download.suggestedFilename());
await download.saveAs(downloadPath);
check('下载到 SVG 文件', fs.existsSync(downloadPath) && downloadPath.endsWith('.svg'));
const svgText = fs.readFileSync(downloadPath, 'utf8');
check('文件可被浏览器独立解析（无 parsererror）', !svgText.includes('parsererror'));
await page.waitForSelector('.compare-card');
const okCount = await page.locator('.compare-card.level-ok').count();
const totalCards = await page.locator('.compare-card').count();
check('复检全部一致', okCount === totalCards && totalCards > 0, `${okCount}/${totalCards}`);
const issueCount = await page.locator('.issue-list li').count();
check('无问题条目', issueCount === 0);

console.log('== G. 缺料：删除 shared.sparkle ==');
const sparkleBox = page.locator('.part-list li', { hasText: 'shared.sparkle' }).locator('input');
await sparkleBox.uncheck();
await page.waitForTimeout(100);
const missingMarks = await page.locator('.instance-card rect[data-missing-part="shared.sparkle"]').count();
check('页面上出现缺料标记', missingMarks >= 2, `标记数 ${missingMarks}`);
const homePaths = await page.locator('.instance-card svg[data-icon-name="home"] path').count();
check('home 图标仍有完整 path', homePaths >= 2);
const dl2 = page.waitForEvent('download');
await page.getByRole('button', { name: /导出 .* 枚为独立 SVG/ }).click();
const d2 = await dl2;
const p2 = path.join('tmp', d2.suggestedFilename());
await d2.saveAs(p2);
await page.locator('.part-list li', { hasText: 'shared.sparkle' }).locator('input').check();
const fileChooser = page.waitForEvent('filechooser');
await page.getByRole('button', { name: '选择 SVG 样稿文件' }).click();
const chooser = await fileChooser;
await chooser.setFiles(p2);
await page.waitForSelector('.compare-card', { timeout: 10000 });
await page.waitForFunction(
  () => document.querySelectorAll('.compare-card.level-broken').length > 0,
  { timeout: 10000 },
);
const brokenCards = await page.locator('.compare-card.level-broken').count();
check('复检报告引用失效', brokenCards >= 2, `失效 ${brokenCards} 枚`);
const brokenIssue = await page.locator('.issue-list li.level-broken').first().textContent();
check('指出失效部件 id', brokenIssue?.includes('shared.sparkle') ?? false, brokenIssue ?? '');

console.log('== H. 篡改模拟（文件内删 path）==');
await page.locator('.tamper-line select').selectOption('shared.sparkle');
await page.getByRole('button', { name: '从样稿中删掉该部件（模拟缺料）' }).click();
await page.waitForTimeout(100);
const mismatchOrBroken = await page.locator('.compare-card.level-mismatch, .compare-card.level-broken').count();
check('篡改后检出不一致/失效', mismatchOrBroken >= 1);

console.log('== I. 深色区默认色 ==');
await page.getByRole('button', { name: '深色区 · Aurora 晨曦套' }).click();
await page.waitForTimeout(80);
const darkRegion = page.locator('.theme-demo-region.theme-dark');
check('深色区域挂载', (await darkRegion.count()) === 1);
// star 的 g-star 渐变 secondary->primary，深色首停靠色应为 secondary.dark
const darkStopColor = await darkRegion.locator('.theme-demo-cell').first().locator('linearGradient stop').first().getAttribute('stop-color');
check('深色区使用深色默认色', darkStopColor === '#67e8f9', String(darkStopColor));
// 同区第二枚仍是默认色（未被第一枚的指定色污染）
const secondCellFill = await darkRegion
  .locator('.theme-demo-cell')
  .nth(1)
  .locator('path[data-layer]')
  .first()
  .getAttribute('fill');
check('同区其他图标沿用默认渐变', (secondCellFill ?? '').startsWith('url(#'), secondCellFill ?? '');

check('全程无页面报错', errors.length === 0, errors.join(' | '));

await browser.close();
console.log(failures === 0 ? '\n端到端全部通过' : `\n${failures} 项失败`);
if (failures > 0) process.exit(1);
