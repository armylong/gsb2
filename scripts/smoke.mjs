/**
 * 端到端冒烟（使用系统 Chrome，无需下载 Playwright 浏览器）：
 * 启动 `npm run preview` 后运行 `npm run smoke`。
 * 覆盖：结构与双栏默认剖面、同步触发结果一致、键盘切换、连点竞态与 stale 记录、
 * 展开/收起、Toast 同文案同时长与重置清场、设置中途切换落点、脚本自动连播。
 */

import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const BASE_URL = process.env.BASE_URL ?? 'http://127.0.0.1:4173';
const SHOT_DIR = process.env.SHOT_DIR ?? '/tmp/motion-lab-smoke';
mkdirSync(SHOT_DIR, { recursive: true });

let failures = 0;
function check(name, condition, extra = '') {
  if (condition) {
    console.log(`  ✓ ${name}`);
  } else {
    failures += 1;
    console.error(`  ✗ ${name} ${extra}`);
  }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });

const consoleErrors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));

try {
  console.log('\n[0] 打开页面');
  await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForSelector('#root .app', { timeout: 10000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOT_DIR}/01-initial.png`, fullPage: true });

  console.log('\n[1] 结构：3 个例子 × 2 栏，默认剖面 A=full / B=reduced');
  check('页面标题存在', (await page.locator('h1').first().textContent())?.includes('动效对照实验室'));
  const sections = await page.locator('.example-card').count();
  check('三个例子卡片', sections === 3, `got ${sections}`);
  const stages = page.locator('.stage');
  check('六个对比栏', await stages.count() === 6, `got ${await stages.count()}`);
  const profiles = await page.locator('.stage').evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-profile')),
  );
  check(
    '剖面顺序 full/reduced 交替',
    JSON.stringify(profiles) === JSON.stringify(['full', 'reduced', 'full', 'reduced', 'full', 'reduced']),
    JSON.stringify(profiles),
  );
  check('就绪矩阵 7 个单元', await page.locator('.matrix-cell').count() === 7);
  check('初始日志含就绪说明', await page.evaluate(() => window.__motionLab?.ledger.getSnapshot().length > 0));

  console.log('\n[2] 视图切换：同步工具条驱动两栏到达同一结果');
  await page.locator('#example-views .sync-bar button', { hasText: '数据' }).click();
  await page.waitForTimeout(700);
  let headings = await page.locator('#example-views .view-panel h3').allTextContents();
  check('两栏都到达「信息完整性对照」', headings.every((t) => t.includes('信息完整性对照')), JSON.stringify(headings));

  await page.locator('#example-views .sync-bar button', { hasText: '设置' }).click();
  await page.waitForTimeout(700);
  headings = await page.locator('#example-views .view-panel h3').allTextContents();
  check('两栏都到达「动效设置与覆盖」', headings.every((t) => t.includes('动效设置与覆盖')), JSON.stringify(headings));

  await page.locator('#example-views .sync-bar button', { hasText: '重播动画' }).click();
  await page.waitForTimeout(500);
  check('重播后仍停在设置视图', (await page.locator('#example-views .view-panel h3').first().textContent())?.includes('动效设置与覆盖'));

  console.log('\n[3] 键盘入口：reduced 栏标签方向键切换并跟随焦点');
  const reducedTabs = page.locator("#example-views .stage[data-profile='reduced'] [role='tablist']");
  const selectedTab = reducedTabs.locator("[role='tab'][aria-selected='true']");
  await selectedTab.focus();
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(400);
  const focusedTabText = await page.evaluate(() => document.activeElement?.textContent?.trim());
  const reducedSelected = await reducedTabs.locator("[role='tab'][aria-selected='true']").textContent();
  check('方向键后选中「数据」', reducedSelected?.includes('数据'), `selected=${reducedSelected}`);
  check('焦点跟随到新标签', focusedTabText?.includes('数据'), `focused=${focusedTabText}`);
  const reducedHeading = await page.locator("#example-views .stage[data-profile='reduced'] .view-panel h3").textContent();
  check('键盘切换后面板内容同步', reducedHeading?.includes('信息完整性对照'), reducedHeading);

  console.log('\n[4] 展开竞态：同步三连点按最后操作落状态，stale 通知入记录');
  await page.evaluate(() => {
    const r = window.__motionLab.stageRegistry;
    for (let i = 0; i < 3; i += 1) r.dispatch('expand:full', { type: 'toggle', id: 'faq-keyboard' });
  });
  await page.waitForTimeout(800);
  const tripleOpen = await page.locator("#example-expand .stage[data-profile='full'] .acc-item[data-open='true']").count();
  check('三连点（开→关→开）最终仅第四条展开', tripleOpen === 1, `openCount=${tripleOpen}`);
  const staleLogs = await page.evaluate(() =>
    window.__motionLab.ledger.getSnapshot().filter((e) => e.kind === 'stale' && e.example === 'expand').length,
  );
  check('展开例子产生过过期通知丢弃记录', staleLogs >= 1, `stale=${staleLogs}`);

  // 关闭后马上再打开（同一拍两次派发）
  await page.evaluate(() => {
    const r = window.__motionLab.stageRegistry;
    r.dispatch('expand:full', { type: 'set', id: 'faq-motion', open: true });
  });
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const r = window.__motionLab.stageRegistry;
    r.dispatch('expand:full', { type: 'toggle', id: 'faq-motion' });
    r.dispatch('expand:full', { type: 'toggle', id: 'faq-motion' });
  });
  await page.waitForTimeout(800);
  const motionOpen = await page.locator("#example-expand #expand\\:full-trigger-faq-motion").getAttribute('aria-expanded');
  check('关闭后立即再打开 → 第一条保持展开（aria-expanded=true）', motionOpen === 'true', `aria=${motionOpen}`);

  await page.locator('#example-expand .sync-bar button', { hasText: '全部展开' }).click();
  await page.waitForTimeout(800);
  const allOpen = await page.locator('#example-expand .acc-item[data-open="true"]').count();
  check('同步全部展开：两栏共 8 条', allOpen === 8, `open=${allOpen}`);
  await page.screenshot({ path: `${SHOT_DIR}/02-expand-all.png`, fullPage: false });

  await page.locator('#example-expand .sync-bar button', { hasText: '全部收起' }).click();
  await page.waitForTimeout(700);
  const allClosed = await page.locator('#example-expand .acc-item[data-open="true"]').count();
  check('同步全部收起：0 条展开', allClosed === 0, `open=${allClosed}`);

  console.log('\n[5] 临时提示：两栏同文案、同 5.2s 阅读时长、排队与重置清场');
  await page.locator('#example-toast .sync-bar button', { hasText: '同步发一条' }).click();
  await page.waitForTimeout(500);
  const toastCount = await page.locator('#example-toast .toast').count();
  const readTimes = await page.locator('#example-toast .toast__readtime').allTextContents();
  check('两栏各出现一条提示', toastCount === 2, `count=${toastCount}`);
  check('两边阅读时长均为 5.2s', readTimes.every((t) => t.includes('5.2s')), JSON.stringify(readTimes));
  const toastTitles = await page.locator('#example-toast .toast__title').first().textContent();
  check('提示内容为「保存成功」', toastTitles?.includes('保存成功'), toastTitles);

  await page.locator('#example-toast .sync-bar button', { hasText: '同步连发 3 条' }).click();
  await page.waitForTimeout(300);
  const queueBadges = await page.locator('#example-toast .queue-badge').allTextContents();
  check('两栏排队数均为 3', queueBadges.every((t) => t.replace(/\s/g, '').includes('排队3')), JSON.stringify(queueBadges));

  await page.evaluate(() => window.__motionLab.stageRegistry.resetAll());
  await page.waitForTimeout(400);
  const leftoverToasts = await page.locator('#example-toast .toast').count();
  const emptyHints = await page.locator('#example-toast .toast-dock__hint').count();
  check('重置后无残留提示（含未显示排队）', leftoverToasts === 0, `leftover=${leftoverToasts}`);
  check('两栏提示区回到空态提示', emptyHints === 2, `hints=${emptyHints}`);

  await page.evaluate(() => {
    const r = window.__motionLab.stageRegistry;
    r.dispatch('toast:full', { type: 'show', preset: 3 });
    r.dispatch('toast:reduced', { type: 'show', preset: 3 });
  });
  await page.waitForTimeout(400);
  const recovered = await page.locator('#example-toast .toast').count();
  check('重置后提示功能立即恢复', recovered === 2, `count=${recovered}`);
  await page.evaluate(() => window.__motionLab.stageRegistry.resetAll());
  await page.waitForTimeout(300);

  console.log('\n[6] 设置覆盖：动画中途切换 → 探针明确落点 + mode-switch 记录');
  await page.locator('#settings .segmented button', { hasText: '完整动效' }).click();
  await page.waitForTimeout(150);
  await page.evaluate(() => window.__motionLab.stageRegistry.dispatch('system:probe', { type: 'play' }));
  await page.waitForTimeout(320);
  await page.locator('#settings .segmented button', { hasText: '减少动态' }).click();
  await page.waitForTimeout(700);
  const effective = await page.evaluate(() => document.documentElement.dataset.effectiveMotion);
  check('根节点生效剖面切换为 reduced', effective === 'reduced', `effective=${effective}`);
  const modeLanding = await page.evaluate(() =>
    window.__motionLab.ledger.getSnapshot().some((e) => e.kind === 'settle' && e.text.includes('中途切换剖面')),
  );
  check('记录中有探针中途切换的 mode-switch 落点', modeLanding);
  const probeStatus = await page.locator('.matrix-cell').filter({ hasText: '设置探针' }).textContent();
  check('探针矩阵显示已落到终点 / 可操作', probeStatus.includes('终点') && probeStatus.includes('可操作'), probeStatus);
  await page.screenshot({ path: `${SHOT_DIR}/03-probe-midswitch.png`, fullPage: false });

  await page.locator('#settings .segmented button', { hasText: '跟随系统' }).click();
  await page.waitForTimeout(200);
  const systemChecked = await page.locator('#settings [role="radio"]', { hasText: '跟随系统' }).getAttribute('aria-checked');
  check('可切回跟随系统', systemChecked === 'true', `checked=${systemChecked}`);

  console.log('\n[7] 分步脚本：展开竞速脚本自动连播走完全部 7 步');
  await page.locator('.script-tab', { hasText: '展开竞速' }).click();
  await page.waitForTimeout(200);
  await page.locator('.script-console button', { hasText: '自动连播' }).click();
  await page.waitForFunction(
    () => {
      const label = document.querySelector('.script-progress-label span')?.textContent ?? '';
      return label.includes('7/7');
    },
    null,
    { timeout: 45000 },
  );
  await page.waitForTimeout(500);
  const doneSteps = await page.locator('.step--done').count();
  check('7 个步骤全部标记已执行', doneSteps === 7, `done=${doneSteps}`);
  const scriptLogs = await page.evaluate(() =>
    window.__motionLab.ledger.getSnapshot().filter((e) => e.kind === 'script' && e.text.includes('展开竞速')).length,
  );
  check('状态记录中有脚本步骤日志', scriptLogs >= 7, `scriptLogs=${scriptLogs}`);
  await page.screenshot({ path: `${SHOT_DIR}/04-script-done.png`, fullPage: true });

  await page.locator('.script-console button', { hasText: '从头重播' }).click();
  await page.waitForTimeout(300);
  const progressAfterReplay = await page.locator('.script-progress-label span').first().textContent();
  check('从头重播后进度归零', progressAfterReplay?.includes('0/7'), progressAfterReplay);
  await page.locator('.script-console button', { hasText: '执行第 1 步' }).click();
  await page.waitForTimeout(1200);
  const progressAfterStep = await page.locator('.script-progress-label span').first().textContent();
  check('手动执行下一步后进度为 1/7', progressAfterStep?.includes('1/7'), progressAfterStep);

  console.log('\n[8] 控制台错误检查');
  const realErrors = consoleErrors.filter((text) => !text.includes('Download the React DevTools'));
  check('无页面 / 控制台错误', realErrors.length === 0, realErrors.slice(0, 5).join(' | '));
} catch (error) {
  failures += 1;
  console.error('  ✗ 冒烟脚本异常:', error);
  await page.screenshot({ path: `${SHOT_DIR}/error.png`, fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  console.log(`\n${failures === 0 ? '✅ 冒烟全部通过' : `❌ 冒烟有 ${failures} 项失败`}`);
  console.log(`截图目录：${SHOT_DIR}`);
  if (failures > 0) process.exit(1);
}
