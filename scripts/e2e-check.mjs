/* 端到端交互自检(需要本机 Playwright 缓存 + 系统 Chrome):
   node scripts/e2e-check.mjs [baseUrl]
   覆盖: 双预览选择同步 / 拖拽真实浮层与锁定封面吸附 / 键盘相邻移动与调列宽 /
   窗口缩放换行后焦点不丢 / 审计->定位->修复闭环 / 导出再导入往返。 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = join(__dirname, '..');
const BASE = process.argv[2] || 'http://127.0.0.1:4173/';
const SHOT_DIR = '/tmp/photo-e2e';
mkdirSync(SHOT_DIR, { recursive: true });

function loadPlaywright() {
  const bases = [
    '/Users/zhangzelong/.npm/_npx/f60eaf583ddcb8bb/e2e-require.cjs',
    '/Users/zhangzelong/.npm/_npx/e41f203b7505f1fb/e2e-require.cjs',
    '/Users/zhangzelong/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/e2e-require.cjs',
  ];
  let lastErr;
  for (const base of bases) {
    try {
      const require = createRequire(base);
      return require('playwright');
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`无法加载 playwright: ${lastErr?.message}`);
}

const { chromium } = loadPlaywright();

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) {
    console.log(`  ✓ ${name}`);
  } else {
    failures += 1;
    console.error(`  ✗ ${name} ${extra}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function orderOf(page, profile) {
  return page.$$eval(`[data-profile="${profile}"][data-slot-group]`, (els) =>
    els.map((e) => e.getAttribute('data-slot-group')),
  );
}

async function dragGroupToTop(page, profile, groupId) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(120);
  const header = page.locator(
    `[data-profile="${profile}"][data-slot-group="${groupId}"] .group-card__header`,
  );
  const hb = await header.boundingBox();
  const first = page.locator(`[data-profile="${profile}"][data-slot-group]`).first();
  const fb = await first.boundingBox();
  const startX = hb.x + 42;
  const startY = hb.y + hb.height / 2;
  const targetX = fb.x + 140;
  const targetY = fb.y + 10;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 8, startY + 3, { steps: 3 });
  await page.mouse.move(targetX, targetY, { steps: 16 });
  await sleep(250);
  return { snapLine: page.locator('.drop-line--snap'), plainLine: page.locator('.drop-line:not(.drop-line--snap)') };
}

async function main() {
  const browser = await chromium.launch({ headless: true, channel: 'chrome' }).catch(async (e) => {
    console.warn('系统 Chrome 启动失败, 回退内置 Chromium:', e.message.split('\n')[0]);
    return chromium.launch({ headless: true });
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  try {
    console.log('0. 打开应用');
    await page.goto(BASE, { waitUntil: 'networkidle' });
    await page.waitForSelector('.app-header', { timeout: 10000 });
    await page.waitForSelector('[data-profile="wide"][data-slot-group]', { timeout: 10000 });
    await page.waitForSelector('[data-profile="narrow"][data-slot-group]', { timeout: 10000 });
    check('标题与展览名渲染', (await page.textContent('.app-header'))?.includes('影展版面编排台'));
    check('宽屏 5 个组卡片', (await orderOf(page, 'wide')).length === 5);
    check('窄屏 5 个组卡片', (await orderOf(page, 'narrow')).length === 5);
    await page.screenshot({ path: `${SHOT_DIR}/01-initial.png`, fullPage: false });

    console.log('1. 双预览选择同步');
    await page.locator('[data-profile="narrow"][data-group-id="g-mist"]').click();
    await sleep(400);
    const wideMistSelected = await page.locator('[data-profile="wide"][data-group-id="g-mist"]').evaluate((e) => e.classList.contains('is-selected'));
    const narrowMistSelected = await page.locator('[data-profile="narrow"][data-group-id="g-mist"]').evaluate((e) => e.classList.contains('is-selected'));
    check('点窄屏《雾中君山》-> 两边同一组都高亮', wideMistSelected && narrowMistSelected);
    const narrowStackChecked = await page.locator('[data-focus-key="narrow-layout:g-mist:stack"]').getAttribute('aria-checked');
    check('属性面板切到窄屏并显示该组纵排设置', narrowStackChecked === 'true');

    console.log('2. 拖拽: 真实浮层 + 锁定封面阻挡吸附');
    const { snapLine } = await dragGroupToTop(page, 'wide', 'g-lake');
    check('拖拽中出现「最近可放位置」吸附指示线', await snapLine.isVisible().catch(() => false));
    const ghostText = await page.locator('.drag-hint').textContent().catch(() => '');
    check('拖拽浮层提示锁定封面与最近位置', ghostText.includes('锁定封面') && ghostText.includes('可放位置'), ghostText);
    const ghostCardCount = await page.locator('.drag-ghost .group-card .photo-block').count();
    check('浮层复用真实组卡片(含实际色块)', ghostCardCount === 3, `got ${ghostCardCount}`);
    await page.screenshot({ path: `${SHOT_DIR}/02-drag-snap.png` });
    await page.mouse.up();
    await sleep(500);
    const warnToast = await page.locator('.toast--warn').first().textContent().catch(() => '');
    check('抬起后给出阻挡提示 toast', warnToast.includes('锁定封面'), warnToast);
    const wideOrderAfterDrag = await orderOf(page, 'wide');
    check('吸附提交后宽屏顺序为 封面→湖→雾→街→夜', JSON.stringify(wideOrderAfterDrag) === JSON.stringify(['g-cover', 'g-lake', 'g-mist', 'g-street', 'g-night']), JSON.stringify(wideOrderAfterDrag));

    console.log('3. 键盘: 相邻移动 + 调整大小 + 缩放焦点守护');
    await page.locator('[data-profile="wide"][data-group-id="g-street"]').click();
    await sleep(200);
    await page.locator('[data-profile="wide"][data-group-id="g-street"]').focus();
    const focusKeyBefore = await page.evaluate(() => document.activeElement?.getAttribute('data-focus-key'));
    check('焦点落在组卡片稳定 key 上', focusKeyBefore === 'card:wide:g-street', String(focusKeyBefore));
    const reflowBefore = await page.locator('.status-bar').textContent();
    await page.keyboard.press('Alt+ArrowUp');
    await sleep(250);
    const wideOrderAfterKey = await orderOf(page, 'wide');
    check('Alt+↑ 把《街角光影》上移一位', JSON.stringify(wideOrderAfterKey) === JSON.stringify(['g-cover', 'g-lake', 'g-street', 'g-mist', 'g-night']), JSON.stringify(wideOrderAfterKey));
    const focusKeyAfterMove = await page.evaluate(() => document.activeElement?.getAttribute('data-focus-key'));
    check('移动后焦点仍在同一张卡片(未丢坐标)', focusKeyAfterMove === 'card:wide:g-street', String(focusKeyAfterMove));
    await page.keyboard.press('+');
    await sleep(200);
    const thumbValue = await page.locator('[data-focus-key="thumb-span-slider:g-street"]').inputValue();
    check('+ 键把小图占列从 2 调到 3', thumbValue === '3', thumbValue);

    await page.setViewportSize({ width: 900, height: 900 });
    await sleep(600);
    const focusAfterResize = await page.evaluate(() => document.activeElement?.getAttribute('data-focus-key'));
    const reflowAfter = await page.locator('.status-bar').textContent();
    check('窗口缩到 900px 换行后焦点仍锚定同一卡片', focusAfterResize === 'card:wide:g-street', String(focusAfterResize));
    check('状态栏记录了换行重排次数', /换行重排 [1-9]\d* 次/.test(reflowAfter || ''), reflowAfter || '');
    await page.screenshot({ path: `${SHOT_DIR}/03-narrow-window.png` });
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(500);

    console.log('4. 审计: 增删图影响矩阵 + 点击核对 + 修复闭环');
    await page.locator('[data-focus-key="side-tab-audit"]').click();
    await sleep(200);
    const badge0 = await page.locator('[data-focus-key="side-tab-audit"] .side-tabs__badge').textContent();
    check('初始待核对徽标为 0', badge0.trim() === '0', badge0);
    await page.locator('[data-focus-key="scenario-remove-lock"]').click();
    await sleep(400);
    await page.waitForSelector('.audit-item--review', { timeout: 5000 });
    const badge1 = await page.locator('[data-focus-key="side-tab-audit"] .side-tabs__badge').textContent();
    check('撤掉锁定封面后徽标变为 1', badge1.trim() === '1', badge1);
    const matrixWideReview = await page.locator('.matrix-chip--review').count();
    const matrixNarrowInherit = await page.locator('.inherit-matrix__row').last().locator('.matrix-chip--inherit').count();
    check('矩阵中宽屏出现「需核对」、窄屏仍为「继承」', matrixWideReview >= 1 && matrixNarrowInherit >= 1);
    await page.screenshot({ path: `${SHOT_DIR}/04-audit-review.png` });
    await page.locator('[data-focus-key="audit-item:wide:g-cover:locked-cover-missing"]').click();
    await sleep(500);
    await page.waitForSelector('.repair-box', { timeout: 5000 });
    const sideTabAfterLocate = await page.locator('[data-focus-key="side-tab-inspect"]').getAttribute('aria-selected');
    check('点击核对条目 -> 切到属性页并显示修复框', sideTabAfterLocate === 'true');
    await page.locator('[data-focus-key="repair-relock:g-cover:p-cover-02"]').click();
    await sleep(400);
    check('重新锁定 #02 后修复框消失', (await page.locator('.repair-box').count()) === 0);
    await page.locator('[data-focus-key="side-tab-audit"]').click();
    await sleep(300);
    const badge2 = await page.locator('[data-focus-key="side-tab-audit"] .side-tabs__badge').textContent();
    const reviewCount = await page.locator('.audit-item--review').count();
    check('修复后待核对清零', badge2.trim() === '0' && reviewCount === 0, `badge=${badge2} review=${reviewCount}`);

    console.log('5. 窄屏键盘连移到最前 + 导出/导入往返');
    await page.locator('[data-profile="narrow"][data-group-id="g-night"]').click();
    await sleep(200);
    await page.locator('[data-profile="narrow"][data-group-id="g-night"]').focus();
    for (let i = 0; i < 4; i += 1) {
      await page.keyboard.press('Alt+ArrowUp');
      await sleep(120);
    }
    const narrowOrder = await orderOf(page, 'narrow');
    check('窄屏 Alt+↑×4 把《夜航》移到第一位', JSON.stringify(narrowOrder) === JSON.stringify(['g-night', 'g-cover', 'g-mist', 'g-lake', 'g-street']), JSON.stringify(narrowOrder));

    const exportPath = `${SHOT_DIR}/layout-export.json`;
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 8000 }),
      page.locator('[data-focus-key="export-btn"]').click(),
    ]);
    await download.saveAs(exportPath);
    const exported = JSON.parse(readFileSync(exportPath, 'utf8'));
    check('导出文件外壳正确', exported.app === 'photo-layout-console' && exported.kind === 'layout-export');
    check('导出数据还原宽屏顺序(含吸附+键盘)', JSON.stringify(exported.state.wide.order) === JSON.stringify(['g-cover', 'g-lake', 'g-street', 'g-mist', 'g-night']), JSON.stringify(exported.state.wide.order));
    check('导出数据还原窄屏顺序', JSON.stringify(exported.state.narrow.order) === JSON.stringify(['g-night', 'g-cover', 'g-mist', 'g-lake', 'g-street']));
    check('导出数据保留特殊摆法(小图占列 3)', exported.state.wide.specs['g-street'].thumbSpan === 3);
    check('导出数据保留修复后的锁定封面', exported.state.groups.find((g) => g.id === 'g-cover').lockedCoverPhotoId === 'p-cover-02');

    await page.locator('input[type="file"]').setInputFiles(exportPath);
    await page.waitForFunction(
      () => [...document.querySelectorAll('.toast')].some((t) => t.textContent?.includes('已读回')),
      null,
      { timeout: 8000 },
    );
    const importToast = await page.evaluate(
      () => [...document.querySelectorAll('.toast')].map((t) => t.textContent || '').find((t) => t.includes('已读回')) || '',
    );
    check('导入后出现成功提示', importToast.includes('已读回'), importToast || '');
    await sleep(400);
    const wideBack = await orderOf(page, 'wide');
    const narrowBack = await orderOf(page, 'narrow');
    check('导入后宽屏顺序重现', JSON.stringify(wideBack) === JSON.stringify(['g-cover', 'g-lake', 'g-street', 'g-mist', 'g-night']), JSON.stringify(wideBack));
    check('导入后窄屏顺序重现', JSON.stringify(narrowBack) === JSON.stringify(['g-night', 'g-cover', 'g-mist', 'g-lake', 'g-street']), JSON.stringify(narrowBack));
    await page.screenshot({ path: `${SHOT_DIR}/05-after-import.png` });

    check('浏览器无 pageerror', pageErrors.length === 0, pageErrors.join(' | '));
    if (consoleErrors.length) {
      console.log('  ℹ console.error 输出(供排查):\n    ' + consoleErrors.slice(0, 6).join('\n    '));
    }
  } catch (e) {
    failures += 1;
    console.error('  ✗ 脚本异常:', e);
    await page.screenshot({ path: `${SHOT_DIR}/99-error.png`, fullPage: true }).catch(() => {});
  } finally {
    await browser.close();
  }

  console.log(`\n${failures === 0 ? 'E2E 全部通过' : `E2E 有 ${failures} 项失败`}; 截图在 ${SHOT_DIR}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
