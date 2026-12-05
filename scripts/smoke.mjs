/**
 * 端到端冒烟（优先使用系统 Chrome，失败则回退 Playwright 自带 Chromium）：
 *   先 `npm run build && npm run preview`，再 `npm run smoke`
 * 覆盖需求 1–6 的可机械验证部分：
 * 结构/双栏剖面、同步同结果、键盘方向键与焦点编排、连点竞态与 stale 记录、
 * 关闭后马上再打开、Toast 同文案同时长/排队/重置清场/恢复、设置中途切换落点、
 * 脚本自动连播 7/7 与单步、控制台错误检查。
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE_URL = process.env.BASE_URL ?? 'http://127.0.0.1:4173';
const SHOT_DIR = process.env.SHOT_DIR ?? '/tmp/motion-parity-smoke';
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

async function launchBrowser() {
  try {
    return await chromium.launch({ channel: 'chrome', headless: true });
  } catch (error) {
    console.warn('  ! 系统 Chrome 启动失败，回退自带 Chromium：', String(error).split('\n')[0]);
    return await chromium.launch({ headless: true });
  }
}

const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });

const consoleErrors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));

const labEval = (fn) => page.evaluate(fn);
const wait = (ms) => page.waitForTimeout(ms);
const overrideBtn = (mode) => page.locator(`#settings button[data-override="${mode}"]`);

try {
  console.log('\n[0] 打开页面');
  await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForSelector('#root .app', { timeout: 10000 });
  await wait(500);
  await page.screenshot({ path: `${SHOT_DIR}/01-initial.png`, fullPage: true });

  console.log('\n[1] 结构：3 个例子 × 2 栏，剖面顺序 full/reduced 交替');
  check('H1 点题', (await page.locator('h1').first().textContent())?.includes('信息会不会少一截'));
  check('三个例子卡片', (await page.locator('.example-card').count()) === 3);
  check('六个对照栏', (await page.locator('.stage').count()) === 6);
  const profiles = await page.locator('.stage').evaluateAll((els) => els.map((el) => el.getAttribute('data-profile')));
  check(
    '剖面顺序 full/reduced ×3',
    JSON.stringify(profiles) === JSON.stringify(['full', 'reduced', 'full', 'reduced', 'full', 'reduced']),
    JSON.stringify(profiles),
  );
  const cellIds = await page.locator('[data-cell-id]').evaluateAll((els) => els.map((el) => el.getAttribute('data-cell-id')));
  check('就绪矩阵 7 个单元且顺序正确', JSON.stringify(cellIds) === JSON.stringify(['views:full', 'views:reduced', 'expand:full', 'expand:reduced', 'toast:full', 'toast:reduced', 'probe']), JSON.stringify(cellIds));
  const labReady = await labEval(() => Boolean(window.__motionLab) && window.__motionLab.ledger.getEvents().length > 0);
  check('window.__motionLab 桥接与初始记录可用', labReady);

  console.log('\n[2] 视图切换：同步工具条驱动两栏到达同一结果');
  await page.locator('[data-sync="views-select-compare"]').click();
  await wait(800);
  let titles = await page.locator('#example-views .view-panel__title').allTextContents();
  check('两栏都到达「信息完整性对照」', titles.every((t) => t.includes('信息完整性对照')), JSON.stringify(titles));

  await page.locator('[data-sync="views-select-settings"]').click();
  await wait(800);
  titles = await page.locator('#example-views .view-panel__title').allTextContents();
  check('两栏都到达「动效设置与覆盖」', titles.every((t) => t.includes('动效设置与覆盖')), JSON.stringify(titles));

  await page.locator('[data-sync="views-replay"]').click();
  await wait(600);
  titles = await page.locator('#example-views .view-panel__title').allTextContents();
  check('重播后仍停在设置视图', titles.every((t) => t.includes('动效设置与覆盖')));

  await page.locator('[data-sync="views-race"]').click();
  await wait(1000);
  titles = await page.locator('#example-views .view-panel__title').allTextContents();
  check('连切三格后按最后操作停在设置视图', titles.every((t) => t.includes('动效设置与覆盖')), JSON.stringify(titles));

  console.log('\n[3] 键盘入口：减少栏方向键切换 + 焦点跟随');
  const reducedTabs = page.locator('[data-stage-id="views:reduced"] .tablist');
  await reducedTabs.locator('.tab.is-selected').focus();
  await page.keyboard.press('ArrowLeft');
  await wait(500);
  const focusedTab = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
  const selectedTab = await reducedTabs.locator('.tab[aria-selected="true"]').textContent();
  const reducedTitle = await page.locator('[data-stage-id="views:reduced"] .view-panel__title').textContent();
  check('方向键后选中「数据对照」', selectedTab?.includes('数据对照'), `selected=${selectedTab}`);
  check('焦点跟随到新标签', focusedTab.includes('数据对照'), `focused=${focusedTab}`);
  check('键盘切换后面板内容同步', reducedTitle?.includes('信息完整性对照'), reducedTitle ?? '');

  console.log('\n[4] 展开竞态：重置 → 竞态三连 → 关闭后马上再打开');
  await page.locator('[data-reset="expand"]').click();
  await wait(450);
  const staleBefore = await labEval(() => window.__motionLab.ledger.getEvents().filter((e) => e.kind === 'stale' && e.example === 'expand').length);
  await page.locator('[data-sync="expand-race"]').click();
  await wait(1100);
  const raceOpen = await page.locator('[data-stage-id="expand:full"] [data-acc-item="faq-race"]').getAttribute('data-open');
  check('竞态三连（开→关→开）后普通栏条目保持展开', raceOpen === 'true', `data-open=${raceOpen}`);
  const staleAfter = await labEval(() => window.__motionLab.ledger.getEvents().filter((e) => e.kind === 'stale' && e.example === 'expand').length);
  check('三连产生至少 4 条过期通知丢弃记录（两栏各 2）', staleAfter - staleBefore >= 4, `delta=${staleAfter - staleBefore}`);

  await labEval(() => window.__motionLab.dispatch('expand:full', { type: 'set', id: 'faq-switch', open: true }));
  await wait(750);
  await labEval(() => {
    const lab = window.__motionLab;
    lab.dispatch('expand:full', { type: 'toggle', id: 'faq-switch' });
    lab.dispatch('expand:full', { type: 'toggle', id: 'faq-switch' });
  });
  await wait(1000);
  const switchAria = await page.locator('[data-stage-id="expand:full"] [data-acc-trigger="faq-switch"]').getAttribute('aria-expanded');
  const switchOpen = await page.locator('[data-stage-id="expand:full"] [data-acc-item="faq-switch"]').getAttribute('data-open');
  check('关闭后立即再打开 → aria-expanded=true', switchAria === 'true', `aria=${switchAria}`);
  check('关闭后立即再打开 → data-open=true（旧回调未收掉新内容）', switchOpen === 'true', `open=${switchOpen}`);

  await page.locator('[data-sync="expand-all-open"]').click();
  await wait(1100);
  const allOpen = await page.locator('#example-expand [data-acc-item][data-open="true"]').count();
  check('同步全部展开：两栏共 8 条', allOpen === 8, `open=${allOpen}`);
  await page.screenshot({ path: `${SHOT_DIR}/02-expand-all.png`, fullPage: false });

  await page.locator('[data-sync="expand-all-close"]').click();
  await wait(950);
  const allClosed = await page.locator('#example-expand [data-acc-item][data-open="true"]').count();
  check('同步全部收起：0 条展开', allClosed === 0, `open=${allClosed}`);

  console.log('\n[5] 键盘手风琴：Enter 展开后焦点进入面板，收起后焦点回触发钮');
  const kbTrigger = page.locator('[data-stage-id="expand:reduced"] [data-acc-trigger="faq-keyboard"]');
  await kbTrigger.focus();
  await page.keyboard.press('Enter');
  await wait(200);
  const kbExpanded = await kbTrigger.getAttribute('aria-expanded');
  const focusInPanel = await page.evaluate(() => document.activeElement?.getAttribute('data-acc-collapse'));
  check('键盘 Enter 展开条目', kbExpanded === 'true', `aria=${kbExpanded}`);
  check('焦点跟随到面板内「收起这条」', focusInPanel === 'faq-keyboard', `active=${focusInPanel}`);
  await page.keyboard.press('Enter');
  await wait(250);
  const kbClosed = await kbTrigger.getAttribute('aria-expanded');
  const focusBack = await page.evaluate(() => document.activeElement?.getAttribute('data-acc-trigger'));
  check('面板内 Enter 收起条目', kbClosed === 'false', `aria=${kbClosed}`);
  check('收起后焦点回到问题触发钮', focusBack === 'faq-keyboard', `active=${focusBack}`);

  console.log('\n[6] 临时提示：同文案、同 5.2s、排队、重置清场、重置后恢复');
  await page.locator('[data-reset="toast"]').click();
  await wait(450);
  check('重置后两栏为空态提示', (await page.locator('.toast-dock__hint').count()) === 2);

  await page.locator('[data-sync="toast-sync-one"]').click();
  await wait(650);
  const toastCount = await page.locator('#example-toast .toast').count();
  check('同步发一条：两栏各一条', toastCount === 2, `count=${toastCount}`);
  const readTimes = await page.locator('#example-toast .toast__readtime').allTextContents();
  check('两边阅读时长均为 5.2s', readTimes.length === 2 && readTimes.every((t) => t.includes('5.2s')), JSON.stringify(readTimes));
  const toastTitles = await page.locator('#example-toast .toast__title').allTextContents();
  check('两栏文案同为「保存成功」', toastTitles.every((t) => t.includes('保存成功')), JSON.stringify(toastTitles));

  await page.locator('[data-sync="toast-sync-burst"]').click();
  await wait(450);
  const badges = await page.locator('#example-toast [data-queue-badge]').allTextContents();
  check('两栏排队徽章均为「排队 3」', badges.length === 2 && badges.every((t) => t.replace(/\s/g, '').includes('排队3')), JSON.stringify(badges));
  const queueTitles = await page.locator('#example-toast .queue-list li').allTextContents();
  check('排队标题在两栏都可见（信息不少）', queueTitles.length === 6, `queueItems=${queueTitles.length}`);

  await page.locator('[data-reset="toast"]').click();
  await wait(550);
  check('重置后无残留提示（含排队）', (await page.locator('#example-toast .toast').count()) === 0);
  check('重置后队列徽章消失', (await page.locator('#example-toast [data-queue-badge]').count()) === 0);
  check('两栏回到空态提示', (await page.locator('.toast-dock__hint').count()) === 2);

  await labEval(() => window.__motionLab.dispatchPair('toast', { type: 'send', preset: 3 }));
  await wait(550);
  const recovered = await page.locator('#example-toast .toast').count();
  const recoveredTitle = await page.locator('#example-toast .toast__title').first().textContent();
  check('重置后提示功能立即恢复', recovered === 2 && recoveredTitle?.includes('阅读时间未缩短'), `count=${recovered} title=${recoveredTitle}`);
  await page.locator('[data-reset="toast"]').click();
  await wait(300);

  console.log('\n[7] 动效设置：中途切换 → 探针明确落点 + mode-switch 记录');
  await overrideBtn('full').click();
  await wait(250);
  await labEval(() => window.__motionLab.dispatch('probe', { type: 'play' }));
  await wait(480);
  await overrideBtn('reduced').click();
  await wait(950);
  const effective = await page.evaluate(() => document.documentElement.dataset.motion);
  check('根节点生效剖面切换为 reduced', effective === 'reduced', `effective=${effective}`);
  const modeLanding = await labEval(() =>
    window.__motionLab.ledger.getEvents().some((e) => e.kind === 'settle' && e.example === 'probe' && e.text.includes('中途切换')),
  );
  check('记录中有探针中途切换的 mode-switch 落点', modeLanding);
  const probeCell = await page.locator('[data-cell-id="probe"]').textContent();
  check('探针矩阵显示已到终点且可操作', probeCell?.includes('终点') && probeCell.includes('可操作'), probeCell ?? '');
  const probeCanReplay = await labEval(() => {
    window.__motionLab.dispatch('probe', { type: 'play' });
    return true;
  });
  await wait(400);
  const probeAfterReplay = await page.locator('[data-cell-id="probe"]').textContent();
  check('切换后探针仍可重播并落终点', probeCanReplay && probeAfterReplay?.includes('终点'), probeAfterReplay ?? '');
  await page.screenshot({ path: `${SHOT_DIR}/03-probe-midswitch.png`, fullPage: false });
  await overrideBtn('system').click();
  await wait(250);
  const systemPressed = await overrideBtn('system').getAttribute('aria-pressed');
  check('可切回跟随系统（aria-pressed=true）', systemPressed === 'true', `pressed=${systemPressed}`);

  console.log('\n[8] 分步脚本：展开竞速自动连播走完全部 7 步');
  await page.locator('.script-tab[data-script="expand"]').click();
  await wait(400);
  await page.locator('[data-script-autoplay]').click();
  await page.waitForFunction(
    () => (document.querySelector('[data-script-progress]')?.textContent ?? '').includes('7/7'),
    null,
    { timeout: 60000 },
  );
  await wait(600);
  check('7 个步骤全部标记已执行', (await page.locator('.step--done').count()) === 7);
  const scriptLogs = await labEval(() =>
    window.__motionLab.ledger.getEvents().filter((e) => e.kind === 'script' && e.text.includes('展开竞速')).length,
  );
  check('状态记录中有 ≥7 条脚本步骤日志', scriptLogs >= 7, `scriptLogs=${scriptLogs}`);
  await page.screenshot({ path: `${SHOT_DIR}/04-script-expand-done.png`, fullPage: true });

  await page.locator('[data-script-replay]').click();
  await wait(400);
  const progressReplay = await page.locator('[data-script-progress]').textContent();
  check('从头重播后进度归零（0/7）', progressReplay?.includes('0/7'), progressReplay ?? '');
  await page.locator('[data-script-next]').click();
  await page.waitForFunction(
    () => (document.querySelector('[data-script-progress]')?.textContent ?? '').includes('1/7'),
    null,
    { timeout: 10000 },
  );
  check('手动执行下一步后进度为 1/7', (await page.locator('[data-script-progress]').textContent())?.includes('1/7'));

  console.log('\n[9] 系统偏好跟随：emulateMedia reduce 时，跟随系统档生效 reduced');
  await overrideBtn('system').click();
  await wait(200);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await wait(400);
  const sysReduced = await page.evaluate(() => document.documentElement.dataset.motion);
  check('模拟系统减少动态后，跟随系统解析为 reduced', sysReduced === 'reduced', `motion=${sysReduced}`);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await wait(300);
  const sysFull = await page.evaluate(() => document.documentElement.dataset.motion);
  check('恢复系统无偏好后解析回 full', sysFull === 'full', `motion=${sysFull}`);

  console.log('\n[10] 控制台错误检查');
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
