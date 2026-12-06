/*
 * 端到端行为核验脚本（不参与应用构建）。
 *
 * 前置：
 *   1. npm run build && npm run preview   （默认 http://127.0.0.1:4180/）
 *   2. npm i -D playwright-core            （只需驱动库，不下载浏览器）
 *   3. 本机有 Google Chrome（或用 CHROME_PATH 指定任意 Chromium 可执行文件）
 * 运行：
 *   node scripts/verify-e2e.cjs
 * 可选环境变量：BASE_URL、CHROME_PATH、SHOT_DIR。
 */
const os = require('os');
const { chromium } = require('playwright-core');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4180/';
const CHROME =
  process.env.CHROME_PATH ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOT_DIR = process.env.SHOT_DIR || `${os.tmpdir()}/workshop-e2e-shots`;
require('fs').mkdirSync(SHOT_DIR, { recursive: true });

const failures = [];
const logs = [];
function check(name, cond, extra = '') {
  if (cond) {
    console.log(`  PASS  ${name}`);
  } else {
    failures.push(`${name} ${extra}`);
    console.log(`  FAIL  ${name} ${extra}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function activeReaderMark(page) {
  return page.evaluate(() => {
    const el = document.querySelector('.reader mark.hit-mark.is-active');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, id: el.getAttribute('data-hit-id') };
  });
}

async function headerExpanded(page, id) {
  return page.getAttribute(`#fold-header-${id}`, 'aria-expanded');
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });

  // ---------- Desktop context ----------
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));

  console.log('\n[1] 初始渲染：三层折页与默认路径');
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('.app-header h1');
  check('标题渲染', (await page.textContent('h1')).includes('云栖工坊'));
  check('三层卷节点 = 3', await page.locator('.fold-level-1').count() === 3);
  // 折叠的折页不挂载子树：初始只有 v1 展开，故渲染 3 个节头（s11/s12/s13）
  check('初始渲染节头 = 3（其余卷折叠不挂载）', (await page.locator('.fold-level-2').count()) === 3);
  // 只有默认路径 s11 展开，挂载其 3 条
  check('初始渲染条头 = 3（仅 s11 展开）', (await page.locator('.fold-level-3').count()) === 3);
  check('默认展开 r111', (await headerExpanded(page, 'r111')) === 'true');
  check('v3 默认收起', (await headerExpanded(page, 'v3')) === 'false');
  check('s12 默认收起', (await headerExpanded(page, 's12')) === 'false');
  await page.screenshot({ path: `${SHOT_DIR}/01-desktop-initial.png`, fullPage: false });

  console.log('\n[2] 搜索「测量」：结果带折页路径与原句');
  await page.fill('input[type="search"]', '测量');
  await page.waitForSelector('.result-item');
  await sleep(300);
  const rowCount = await page.locator('.result-item').count();
  check('测量结果数 > 10（实际 ' + rowCount + '）', rowCount > 10);
  const firstBreadcrumb = await page.textContent('.result-card:first-child .result-breadcrumb');
  check('结果写明所属折页路径', /卷.*节.*条/.test(firstBreadcrumb || ''), firstBreadcrumb);
  const firstSnippetHtml = await page.innerHTML('.result-card:first-child .result-snippet');
  check('结果摘录含高亮 mark', firstSnippetHtml.includes('<mark'));
  const countText = await page.textContent('.search-count');
  check('搜索计数显示', /\d+\s*处/.test(countText || ''), countText);
  await page.screenshot({ path: `${SHOT_DIR}/02-search-celiang.png` });

  console.log('\n[3] 点击深层结果（3.1.2 共用段落）：展开路径，其余折页保持');
  const deepCard = page.locator('.result-card', { has: page.locator('.result-code', { hasText: '3.1.2' }) }).first();
  await deepCard.locator('.result-main').click();
  await page.waitForFunction(() => document.getElementById('fold-header-v3')?.getAttribute('aria-expanded') === 'true');
  await page.waitForFunction(() => document.getElementById('fold-header-s31')?.getAttribute('aria-expanded') === 'true');
  await page.waitForFunction(() => document.getElementById('fold-header-r312')?.getAttribute('aria-expanded') === 'true');
  await page.waitForSelector('.reader mark.hit-mark.is-active[data-hit-id^="r312"]');
  await sleep(1000); // 等平滑滚动
  const rect312 = await activeReaderMark(page);
  check('r312 路径三层全部展开', true);
  check('活动高亮是 r312 的命中', !!rect312 && rect312.id.startsWith('r312'), JSON.stringify(rect312));
  check('活动高亮滚动到视口内', !!rect312 && rect312.top > 60 && rect312.bottom < 880, JSON.stringify(rect312));
  check('无关折页 s12 仍保持收起', (await headerExpanded(page, 's12')) === 'false');
  check('默认路径 r111 仍展开（其余原样）', (await headerExpanded(page, 'r111')) === 'true');
  await page.screenshot({ path: `${SHOT_DIR}/03-jump-r312.png` });

  console.log('\n[4] 手动开合后清除检索，手动状态仍然算数');
  await page.click('#fold-header-r111'); // 手动关掉默认展开的第 1 条
  check('手动关闭 r111 生效', (await headerExpanded(page, 'r111')) === 'false');
  await page.click('.search-clear'); // 清掉检索
  await sleep(200);
  check('清除后输入框为空', (await page.inputValue('input[type="search"]')) === '');
  check('清除检索后 r111 仍为手动关闭', (await headerExpanded(page, 'r111')) === 'false');
  check('清除检索后 v3 仍为跳转展开', (await headerExpanded(page, 'v3')) === 'true');
  check('清除后结果列表回到空态提示', (await page.locator('.result-empty').count()) === 1);

  // 搜索 caliper，跳到 1.2.1，再手动收起 s12，清词后仍保持收起
  await page.fill('input[type="search"]', 'caliper');
  await page.waitForSelector('.result-item');
  await sleep(200);
  const card121 = page.locator('.result-card', { has: page.locator('.result-code', { hasText: '1.2.1' }) }).first();
  await card121.locator('.result-main').click();
  await page.waitForSelector('.reader mark.hit-mark.is-active[data-hit-id^="r121"]');
  await sleep(700);
  await page.click('#fold-header-s12'); // 手动收起刚被自动展开的节
  check('手动收起 s12 生效', (await headerExpanded(page, 's12')) === 'false');
  await page.click('.search-clear');
  await sleep(200);
  check('清词后手动收起的 s12 仍然收起', (await headerExpanded(page, 's12')) === 'false');
  check('清词后手动关闭的 r111 仍然关闭', (await headerExpanded(page, 'r111')) === 'false');
  check('清词后手动/自动展开的 v1 仍在', (await headerExpanded(page, 'v1')) === 'true');

  console.log('\n[5] 键盘 ↑↓ 选择 + Enter 回到原文焦点');
  await page.click('input[type="search"]');
  await page.fill('input[type="search"]', '精密测量工具');
  await page.waitForSelector('.result-item');
  await sleep(200);
  const longCount = await page.locator('.result-item').count();
  check('精密测量工具总命中 = 9（r111 一处 + 共用段 8）', longCount === 9, 'got ' + longCount);
  await page.keyboard.press('ArrowDown'); // 第一次 ↓ 应选第 1 条 r111
  await sleep(700);
  const activeRow0 = await page.getAttribute('#result-row-0', 'aria-current');
  check('首次 ↓ 选中第 1 行', activeRow0 === 'true', activeRow0);
  let activeMark = await page.evaluate(() => document.querySelector('.reader mark.hit-mark.is-active')?.getAttribute('data-hit-id'));
  check('首次 ↓ 跳到 r111 命中', activeMark === 'r111__p1__m0', activeMark);
  check('跳转把曾手动关闭的 r111 路径重新展开', (await headerExpanded(page, 'r111')) === 'true');
  await page.keyboard.press('ArrowDown'); // 第 2 条 → r113 共用段
  await sleep(700);
  activeMark = await page.evaluate(() => document.querySelector('.reader mark.hit-mark.is-active')?.getAttribute('data-hit-id'));
  check('第二次 ↓ 跳到 r113 共用段命中', activeMark === 'r113__p1__m0', activeMark);
  await page.keyboard.press('Enter');
  await sleep(150);
  const focusedTag = await page.evaluate(() => document.activeElement?.tagName + ':' + (document.activeElement?.getAttribute('data-hit-id') || ''));
  check('Enter 后焦点回到原文高亮 mark', focusedTag.startsWith('MARK:r113'), focusedTag);
  await page.screenshot({ path: `${SHOT_DIR}/04-keyboard-enter.png` });

  console.log('\n[6] 复制含章节标记的链接');
  const activeCard = page.locator('.result-card.is-active');
  await activeCard.locator('.copy-link-btn').click();
  await page.waitForSelector('.toast');
  const toastText = await page.textContent('.toast');
  check('复制成功 Toast', /已复制/.test(toastText || ''), toastText);
  let copiedUrl = '';
  try {
    copiedUrl = await page.evaluate(() => navigator.clipboard.readText());
  } catch (e) {
    check('读取剪贴板', false, String(e));
  }
  check('剪贴板是含 #/hit 章节标记的链接', /#\/hit\?c=1\.1\.3&q=.*&p=1&m=0&fp=/.test(copiedUrl), copiedUrl);
  await page.screenshot({ path: `${SHOT_DIR}/05-copy-toast.png` });

  console.log('\n[7] 新页面打开链接还原同一出现位置');
  const page2 = await context.newPage();
  const errs2 = [];
  page2.on('pageerror', (e) => errs2.push(e.message));
  await page2.goto(copiedUrl, { waitUntil: 'networkidle' });
  await page2.waitForSelector('.notice-success');
  const noticeText = await page2.textContent('.notice');
  check('还原成功提示', /已通过章节标记还原位置/.test(noticeText || ''), noticeText);
  await page2.waitForSelector('mark.hit-mark.is-active[data-hit-id="r113__p1__m0"]');
  await sleep(1000);
  const restoredRect = await page2.evaluate(() => {
    const el = document.getElementById('mark-r113__p1__m0');
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom };
  });
  check('新页还原到同一处且在视口内', restoredRect.top > 60 && restoredRect.bottom < 880, JSON.stringify(restoredRect));
  check('新页搜索词已回填', (await page2.inputValue('input[type="search"]')) === '精密测量工具');
  check('新页 r113 路径自动展开', (await page2.getAttribute('#fold-header-r113', 'aria-expanded')) === 'true');
  await page2.screenshot({ path: `${SHOT_DIR}/06-deeplink-restore.png` });
  check('还原页无运行时错误', errs2.length === 0, errs2.join(' | '));
  await page2.close();

  console.log('\n[8] 过期 / 不存在标记退回可读章节');
  const badPage = await context.newPage();
  await badPage.goto(BASE + '#/hit?c=9.9.9&q=' + encodeURIComponent('测量') + '&p=0&m=0&fp=x', { waitUntil: 'networkidle' });
  await badPage.waitForSelector('.notice-warning');
  const badNotice = await badPage.textContent('.notice');
  check('不存在标记给出警告', /不存在或已过期/.test(badNotice || ''), badNotice);
  check('退回第一条可读条款 r111 并展开', (await badPage.getAttribute('#fold-header-r111', 'aria-expanded')) === 'true');
  check('退回页仍执行搜索（有结果）', (await badPage.locator('.result-item').count()) > 10);
  await badPage.screenshot({ path: `${SHOT_DIR}/07-bad-marker.png` });
  await badPage.close();

  const stalePage = await context.newPage();
  await stalePage.goto(BASE + '#/hit?c=1.2.1&q=' + encodeURIComponent('测量') + '&p=0&m=0&fp=stalefp', { waitUntil: 'networkidle' });
  await stalePage.waitForSelector('.notice-warning');
  const staleNotice = await stalePage.textContent('.notice');
  check('过期指纹提示', /命中位置已过期/.test(staleNotice || ''), staleNotice);
  check('退回可读章节 r121 展开', (await stalePage.getAttribute('#fold-header-r121', 'aria-expanded')) === 'true');
  await stalePage.close();

  check('桌面全程无 console error / pageerror', consoleErrors.length === 0, consoleErrors.join(' | '));
  await context.close();

  // ---------- Mobile context ----------
  console.log('\n[9] 窄屏 390px：列表抽屉收起后当前项仍可见');
  const mContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mPage = await mContext.newPage();
  const mErrors = [];
  mPage.on('pageerror', (e) => mErrors.push(e.message));
  await mPage.goto(BASE, { waitUntil: 'networkidle' });
  await mPage.fill('input[type="search"]', 'caliper');
  await mPage.waitForSelector('.result-item');
  await sleep(300);
  const dockVisible = await mPage.locator('.mobile-dock').isVisible();
  check('底部当前项条可见', dockVisible);
  const dockCounter = await mPage.textContent('.dock-count');
  check('计数显示 1 / 12', /1\s*\/\s*12/.test(dockCounter || ''), dockCounter);
  const panelClosedTransform = await mPage.evaluate(() => getComputedStyle(document.querySelector('.result-panel')).transform);
  check('列表初始为收起（抽屉离屏）', panelClosedTransform !== 'none' && !/matrix\(1, 0, 0, 1, 0, 0\)/.test(panelClosedTransform), panelClosedTransform);

  await mPage.click('.dock-counter');
  await mPage.waitForSelector('.result-panel.is-mobile-open');
  await sleep(450);
  check('点计数打开命中抽屉', await mPage.locator('.drawer-backdrop').isVisible());
  await mPage.screenshot({ path: `${SHOT_DIR}/08-mobile-drawer.png` });

  await mPage.locator('.result-card').first().locator('.result-main').click();
  await sleep(1100);
  const drawerOpen = await mPage.locator('.result-panel.is-mobile-open').count();
  check('选中结果后抽屉自动收起', drawerOpen === 0);
  const mActive = await mPage.evaluate(() => {
    const el = document.querySelector('.reader mark.hit-mark.is-active');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { id: el.getAttribute('data-hit-id'), top: r.top, bottom: r.bottom };
  });
  check('窄屏当前高亮在视口内', mActive && mActive.top > 40 && mActive.bottom < 800, JSON.stringify(mActive));
  const dockAfter = await mPage.textContent('.dock-count');
  check('底部条仍显示当前 1 / 12', /1\s*\/\s*12/.test(dockAfter || ''), dockAfter);
  await mPage.screenshot({ path: `${SHOT_DIR}/09-mobile-current.png` });

  await mPage.click('.mobile-dock [aria-label="下一处命中"]');
  await sleep(1000);
  const dockNext = await mPage.textContent('.dock-count');
  check('下一处后计数变 2 / 12', /2\s*\/\s*12/.test(dockNext || ''), dockNext);
  const mActive2 = await mPage.evaluate(() => {
    const el = document.querySelector('.reader mark.hit-mark.is-active');
    const r = el.getBoundingClientRect();
    return { id: el.getAttribute('data-hit-id'), top: r.top, bottom: r.bottom };
  });
  check('下一处高亮仍在窄屏视口内', mActive2 && mActive2.top > 40 && mActive2.bottom < 800, JSON.stringify(mActive2));

  console.log('\n[10] 短时间连续改词：无错误、最终结果正确、无旧跳转残留');
  await mPage.click('input[type="search"]');
  for (const step of ['测', '测量', '测量工', '测量工具']) {
    await mPage.fill('input[type="search"]', step);
    await sleep(25);
  }
  await mPage.keyboard.press('ArrowDown');
  await sleep(900);
  const finalCount = await mPage.locator('.result-item').count();
  const inputVal = await mPage.inputValue('input[type="search"]');
  check('输入框最终值', inputVal === '测量工具', inputVal);
  // 「测量工具」作为子串命中：r111 一处 + 4 处共用段各含 2 个「精密测量工具」= 9
  check('「测量工具」命中数 = 9', finalCount === 9, 'got ' + finalCount);
  const rapidActive = await mPage.evaluate(() => document.querySelector('.reader mark.hit-mark.is-active')?.getAttribute('data-hit-id'));
  check('连续改词后键盘选择仍跳到当前词的第 1 条', rapidActive === 'r111__p1__m0', rapidActive);
  check('连续改词无运行时错误', mErrors.length === 0, mErrors.join(' | '));
  await mPage.screenshot({ path: `${SHOT_DIR}/10-mobile-rapid.png` });
  await mContext.close();

  console.log('\n[11] 刷新后手动开合状态保留（localStorage 为基准）');
  const pContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const pPage = await pContext.newPage();
  await pPage.goto(BASE, { waitUntil: 'networkidle' });
  check('首次默认展开 r111', (await pPage.getAttribute('#fold-header-r111', 'aria-expanded')) === 'true');
  await pPage.click('#fold-header-r111'); // 手动关闭默认项
  check('点击后 r111 关闭', (await pPage.getAttribute('#fold-header-r111', 'aria-expanded')) === 'false');
  await pPage.reload({ waitUntil: 'networkidle' });
  check('刷新后 r111 仍为手动关闭（默认值不复活）', (await pPage.getAttribute('#fold-header-r111', 'aria-expanded')) === 'false');
  check('刷新后 v1 仍展开', (await pPage.getAttribute('#fold-header-v1', 'aria-expanded')) === 'true');
  await pPage.click('#fold-header-s12'); // 手动打开默认收起的节
  await pPage.reload({ waitUntil: 'networkidle' });
  check('刷新后手动打开的 s12 保持展开', (await pPage.getAttribute('#fold-header-s12', 'aria-expanded')) === 'true');
  await pContext.close();

  await browser.close();

  console.log('\n================ 汇总 ================');
  if (failures.length === 0) {
    console.log(`全部检查通过（${logs.length} 条日志）`);
    process.exit(0);
  } else {
    console.log(`失败 ${failures.length} 项：`);
    for (const f of failures) console.log(' - ' + f);
    process.exit(1);
  }
})().catch((e) => {
  console.error('脚本异常:', e);
  process.exit(2);
});
