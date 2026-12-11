#!/usr/bin/env node
/**
 * 真实浏览器功能/韧性验证（Playwright + 本机 Chrome，驱动 dist 生产产物）。
 * 覆盖：
 *  V1 纯正文路径零高精度表请求 + 双栏缩放/翻页独立
 *  V2 窗口尺寸变化后页码/比例/归一化位置恢复
 *  V3 单份直达 + 浏览器历史返回恢复原位置
 *  V4 慢下载中关闭一档：请求被中止、后台归零、另一栏不受影响、重开恢复
 *  V5 临时失败自动重试成功、两档互不影响、重开走 Blob 缓存零新请求
 *  V6 持续失败进入错误态，手动重试在路由恢复后成功
 *  V7 单份直达路由与未知路由
 *  V8 表格图加载期间 CLS 与横向溢出
 *
 * 退出码非 0 表示有断言失败。结果写入 bench/results/verify-latest.json。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  REPO_ROOT,
  FIXTURE,
  startStaticServer,
  launchBrowser,
  newPage,
  attachNetworkLog,
  sleep,
  waitForPane,
  gotoPageByInput,
  waitForTableImage,
  waitForTableStatus,
  debugPanes,
  debugActivity,
} from './lib/harness.mjs';

const results = [];
let failureCount = 0;

function check(name, condition, detail = '') {
  const pass = Boolean(condition);
  results.push({ name, pass, detail: String(detail) });
  if (!pass) failureCount += 1;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

async function runScenario(name, fn) {
  console.log(`\n=== ${name} ===`);
  try {
    await fn();
  } catch (error) {
    failureCount += 1;
    results.push({ name, pass: false, detail: `场景异常: ${error?.stack || error}` });
    console.log(`ERROR  ${name}: ${error?.message || error}`);
  }
}

const compareUrl = (server) =>
  `${server.url}/#/compare/${FIXTURE.leftId}/${FIXTURE.rightId}`;
const docUrl = (server, id) => `${server.url}/#/doc/${id}`;

async function paneInfo(page, slot) {
  const panes = await debugPanes(page);
  return panes.find((p) => p.slot === slot);
}

async function waitForEmptySlot(page, slot, timeout = 8000) {
  await page.waitForSelector(`.empty-slot[data-slot="${slot}"]`, { state: 'visible', timeout });
}

async function reopenSlot(page, slot, archiveId) {
  await page.click(
    `.empty-slot[data-slot="${slot}"] [data-testid="open-archive"][data-archive="${archiveId}"]`,
  );
  await waitForPane(page, slot);
}

async function main() {
  const server = await startStaticServer('dist');
  const { browser, executablePath } = await launchBrowser();
  console.log(`[verify] Chrome: ${executablePath}`);
  console.log(`[verify] server: ${server.url}`);

  try {
    /* ------------------------------------------------------------ V1 */
    await runScenario('V1 纯正文路径无表下载 + 双栏状态独立', async () => {
      const { context, page } = await newPage(browser);
      const net = attachNetworkLog(page);
      await page.goto(compareUrl(server), { waitUntil: 'load' });
      await waitForPane(page, 'left');
      await waitForPane(page, 'right');

      // 两栏都翻到正文页（索引 2），停留并操作
      await gotoPageByInput(page, 'left', 2);
      await gotoPageByInput(page, 'right', 2);
      await page.waitForSelector('.pane[data-slot="left"] .sheet[data-page-kind="text"]');
      await page.waitForSelector('.pane[data-slot="right"] .sheet[data-page-kind="text"]');
      await sleep(1200);

      const tableReqs = net.tableRecords();
      check('V1.1 纯正文路径不发起任何高精度表请求', tableReqs.length === 0, `table requests=${tableReqs.length}`);
      const archiveJson = net.apiRecords().map((r) => r.url);
      check(
        'V1.2 索引与两份清单/正文已加载',
        archiveJson.some((u) => u.endsWith('/archives/index.json')) &&
          archiveJson.some((u) => u.includes(FIXTURE.leftId + '/manifest.json')) &&
          archiveJson.some((u) => u.includes(FIXTURE.rightId + '/manifest.json')),
        `${archiveJson.length} archive json requests`,
      );

      const before = await paneInfo(page, 'left');
      const rightBefore = await paneInfo(page, 'right');
      for (let i = 0; i < 3; i++) {
        await page.click('.pane[data-slot="left"] [data-testid="zoom-in"]');
        await sleep(60);
      }
      const leftZoomed = await paneInfo(page, 'left');
      const rightAfterLeft = await paneInfo(page, 'right');
      check('V1.3 左栏连续放大后比例增大', leftZoomed.scale > before.scale + 0.3, `${before.scale} → ${leftZoomed.scale}`);
      check(
        'V1.4 左栏缩放不改变右栏比例',
        Math.abs(rightAfterLeft.scale - rightBefore.scale) < 0.001,
        `right ${rightBefore.scale} → ${rightAfterLeft.scale}`,
      );

      await page.click('.pane[data-slot="right"] [data-testid="zoom-in"]');
      await sleep(80);
      const rightZoomed = await paneInfo(page, 'right');
      const leftAfterRight = await paneInfo(page, 'left');
      check('V1.5 右栏独立放大', rightZoomed.scale > rightBefore.scale + 0.15, `${rightBefore.scale} → ${rightZoomed.scale}`);
      check(
        'V1.6 右栏缩放不回改左栏比例（原 bug 回归）',
        Math.abs(leftAfterRight.scale - leftZoomed.scale) < 0.001,
        `left ${leftZoomed.scale} → ${leftAfterRight.scale}`,
      );

      // 页码独立：左栏去第一张表，右栏仍停在正文页
      await gotoPageByInput(page, 'left', FIXTURE.leftTablePages[0]);
      await waitForTableImage(page, 'left');
      const leftOnTable = await paneInfo(page, 'left');
      const rightStillText = await paneInfo(page, 'right');
      check('V1.7 左栏选中表页', leftOnTable.pageIndex === FIXTURE.leftTablePages[0], `page=${leftOnTable.pageIndex}`);
      check('V1.8 右栏页码不受左栏翻页影响', rightStillText.pageIndex === 2, `page=${rightStillText.pageIndex}`);
      check(
        'V1.9 表图为固定 2600×1800',
        (await page.locator('.pane[data-slot="left"] [data-testid="table-image"]').evaluate((img) => [img.naturalWidth, img.naturalHeight]).then(([w, h]) => w === 2600 && h === 1800)),
      );
      const bannerHidden = await page.locator('.pane[data-slot="left"] .table-retry-banner').isHidden();
      const errorBoxHidden = await page.locator('.pane[data-slot="left"] [data-testid="table-error"]').isHidden();
      check('V1.10 正常加载后重试横幅与错误框保持隐藏', bannerHidden && errorBoxHidden, `bannerHidden=${bannerHidden}, errorHidden=${errorBoxHidden}`);

      await context.close();
    });

    /* ------------------------------------------------------------ V2 */
    await runScenario('V2 尺寸变化后回到原档案位置', async () => {
      const { context, page } = await newPage(browser, { width: 1440, height: 900 });
      await page.goto(compareUrl(server), { waitUntil: 'load' });
      await waitForPane(page, 'left');
      await waitForPane(page, 'right');

      await gotoPageByInput(page, 'left', FIXTURE.leftTablePages[0]);
      await waitForTableImage(page, 'left');
      for (let i = 0; i < 2; i++) {
        await page.click('.pane[data-slot="left"] [data-testid="zoom-in"]');
        await sleep(50);
      }
      // 主动把左栏阅读区滚到一个确定位置
      await page.evaluate(() => {
        const vp = document.querySelector('.pane[data-slot="left"] [data-testid="viewport"]');
        vp.scrollTop = 420;
        vp.scrollLeft = 90;
        vp.dispatchEvent(new Event('scroll'));
      });
      await sleep(250);
      const before = await paneInfo(page, 'left');
      const ratioBefore = before.ratios[String(FIXTURE.leftTablePages[0])];
      check('V2.0 滚动位置已被记录为归一化比例', ratioBefore && ratioBefore.y > 0.2, JSON.stringify(ratioBefore));

      for (const [w, h] of [[1280, 720], [1024, 768], [1440, 900]]) {
        await page.setViewportSize({ width: w, height: h });
        await sleep(650);
        const after = await paneInfo(page, 'left');
        const ratioAfter = after.ratios[String(FIXTURE.leftTablePages[0])];
        const pageOk = after.pageIndex === FIXTURE.leftTablePages[0];
        const zoomOk = Math.abs(after.scale - before.scale) < 0.002;
        const ratioOk = ratioAfter && Math.abs(ratioAfter.y - ratioBefore.y) < 0.04;
        check(
          `V2 视口 ${w}×${h} 后页码/比例/纵向位置恢复`,
          pageOk && zoomOk && ratioOk,
          `page ${after.pageIndex}, scale ${before.scale}→${after.scale}, ry ${ratioBefore.y.toFixed(3)}→${ratioAfter?.y.toFixed(3)}`,
        );
      }
      await context.close();
    });

    /* ------------------------------------------------------------ V3 */
    await runScenario('V3 单份直达与历史返回恢复', async () => {
      const { context, page } = await newPage(browser);
      await page.goto(compareUrl(server), { waitUntil: 'load' });
      await waitForPane(page, 'left');

      await gotoPageByInput(page, 'left', FIXTURE.leftTablePages[1]);
      await waitForTableImage(page, 'left');
      await page.click('.pane[data-slot="left"] [data-testid="zoom-in"]');
      await sleep(80);
      await page.evaluate(() => {
        const vp = document.querySelector('.pane[data-slot="left"] [data-testid="viewport"]');
        vp.scrollTop = 300;
        vp.dispatchEvent(new Event('scroll'));
      });
      await sleep(250);
      const expected = await paneInfo(page, 'left');

      await page.click('.pane[data-slot="left"] [data-testid="single-direct"]');
      await page.waitForURL(/\/#\/doc\/manual-cnc-milling$/, { timeout: 8000 });
      await waitForPane(page, 'single');
      const singlePanes = await debugPanes(page);
      check('V3.1 单份直达只渲染一个窗格', singlePanes.length === 1 && singlePanes[0].slot === 'single', `panes=${singlePanes.length}`);
      const single = singlePanes[0];
      check(
        'V3.2 单份页恢复离开前页码与比例',
        single.pageIndex === expected.pageIndex && Math.abs(single.scale - expected.scale) < 0.002,
        `page ${single.pageIndex}/${expected.pageIndex}, scale ${single.scale}/${expected.scale}`,
      );
      await waitForTableImage(page, 'single');

      await page.goBack();
      await waitForPane(page, 'left');
      await waitForPane(page, 'right');
      await page.waitForURL(/#\/compare\//, { timeout: 8000 });
      const backLeft = await paneInfo(page, 'left');
      const backRight = await paneInfo(page, 'right');
      const backRatio = backLeft.ratios[String(expected.pageIndex)];
      const expRatio = expected.ratios[String(expected.pageIndex)];
      check(
        'V3.3 历史返回后左栏回到原页码/比例',
        backLeft.pageIndex === expected.pageIndex && Math.abs(backLeft.scale - expected.scale) < 0.002,
        `page ${backLeft.pageIndex}, scale ${backLeft.scale}`,
      );
      check(
        'V3.4 历史返回后左栏滚动位置恢复',
        backRatio && expRatio && Math.abs(backRatio.y - expRatio.y) < 0.05,
        `ry ${expRatio?.y.toFixed(3)} → ${backRatio?.y.toFixed(3)}`,
      );
      check('V3.5 右栏档案仍在且保持自身初始页', backRight.archiveId === FIXTURE.rightId && backRight.pageIndex === 0, `${backRight.archiveId} page=${backRight.pageIndex}`);
      await context.close();
    });

    /* ------------------------------------------------------------ V4 */
    await runScenario('V4 慢下载中关闭：中止请求且不影响另一栏', async () => {
      const { context, page } = await newPage(browser);
      const net = attachNetworkLog(page);

      // A 的首张表：响应头延迟 2.5s，制造“正在下载”的窗口；只对第一次请求延迟
      const aDelayCount = { n: 0 };
      await page.route(/\/archives\/manual-cnc-milling\/tables\/cnc-t1\.png/, async (route) => {
        aDelayCount.n += 1;
        if (aDelayCount.n === 1) {
          await sleep(2500);
          try { await route.continue(); } catch { /* 请求可能已被中止 */ }
        } else {
          try { await route.continue(); } catch { /* ignore */ }
        }
      });
      // B 的首张表：小延迟，保证与 A 同时在途
      await page.route(/\/archives\/manual-spectrum-analyzer\/tables\/sa-t1\.png/, async (route) => {
        await sleep(250);
        try { await route.continue(); } catch { /* ignore */ }
      });

      await page.goto(compareUrl(server), { waitUntil: 'load' });
      await waitForPane(page, 'left');
      await waitForPane(page, 'right');

      // 顺序驱动两栏到表页：左栏慢请求先在途，右栏随后开始，形成并发下载窗口
      await gotoPageByInput(page, 'left', FIXTURE.leftTablePages[0]);
      await gotoPageByInput(page, 'right', FIXTURE.rightTablePages[0]);

      // 等到至少一个表格加载活动出现
      await page.waitForFunction(() => window.__archivePreview.activity().activeLoads >= 1, null, { timeout: 10000 });
      await sleep(350);
      const closeAt = Date.now();
      await page.click('.pane[data-slot="left"] [data-testid="pane-close"]');
      await waitForEmptySlot(page, 'left');
      await sleep(1200);

      // A 的在途请求应被中止
      const aRecords = net.tableRecords().filter((r) => r.url.includes('manual-cnc-milling'));
      const abortedA = aRecords.some((r) => r.failure || (r.finishedAt && r.status === null));
      check('V4.1 关闭左栏后 A 的在途表请求被取消', abortedA, JSON.stringify(aRecords.map((r) => ({ s: r.status, f: r.failure }))));

      // 关闭时刻之后，不得再有 A 的新请求
      const aAfterClose = aRecords.filter((r) => r.startedAt > closeAt);
      check('V4.2 关闭后没有新的 A 表请求', aAfterClose.length === 0, `${aAfterClose.length} new A requests`);

      // 右栏不受影响，最终加载成功
      await waitForTableImage(page, 'right', 20000);
      const rightInfo = await paneInfo(page, 'right');
      check('V4.3 右栏慢/并发下载不受左栏关闭影响', rightInfo.currentTable?.phase?.phase === 'ready', rightInfo.currentTable?.phase?.phase);

      // 台账中不存在仍在 loading 的 A 条目
      const activity = await debugActivity(page);
      const aLoading = activity.entries.filter((e) => e.archiveId === FIXTURE.leftId && e.outcome === 'loading');
      check('V4.4 活动台账无 A 的悬挂加载', aLoading.length === 0, `active=${activity.activeLoads}, retry=${activity.pendingRetries}`);

      // 重开 A：路由第二次立即放行；状态恢复到表页并加载成功
      await reopenSlot(page, 'left', FIXTURE.leftId);
      await page.waitForFunction(
        () => {
          const p = window.__archivePreview.panes().find((x) => x.slot === 'left');
          return p && p.pageIndex === 4;
        },
        null,
        { timeout: 8000 },
      );
      await waitForTableImage(page, 'left', 15000);
      const reopenedLeft = await paneInfo(page, 'left');
      check('V4.5 重开 A 恢复到原表页并加载成功', reopenedLeft.pageIndex === 4 && reopenedLeft.currentTable?.phase?.phase === 'ready', `page=${reopenedLeft.pageIndex}`);

      // 关闭两栏后后台归零（右栏仍在挂载；左栏为重开后的完整窗格）
      await page.click('.pane[data-slot="right"] [data-testid="pane-close"]');
      await waitForEmptySlot(page, 'right');
      await page.click('.pane[data-slot="left"] [data-testid="pane-close"]');
      await waitForEmptySlot(page, 'left');
      await sleep(1000);
      const finalActivity = await debugActivity(page);
      check('V4.6 两栏关闭后无活动下载/重试定时器', finalActivity.activeLoads === 0 && finalActivity.pendingRetries === 0, JSON.stringify({ a: finalActivity.activeLoads, r: finalActivity.pendingRetries }));

      await context.close();
    });

    /* ------------------------------------------------------------ V5 */
    await runScenario('V5 临时失败重试 + 重开缓存零请求', async () => {
      const { context, page } = await newPage(browser);
      const net = attachNetworkLog(page);

      const bCalls = { n: 0 };
      await page.route(/\/archives\/manual-spectrum-analyzer\/tables\/sa-t1\.png/, async (route) => {
        bCalls.n += 1;
        if (bCalls.n <= 2) {
          await route.abort('failed');
        } else {
          await route.continue();
        }
      });
      const aCalls = { n: 0 };
      await page.route(/\/archives\/manual-cnc-milling\/tables\/cnc-t1\.png/, async (route) => {
        aCalls.n += 1;
        if (aCalls.n === 1) await sleep(800);
        await route.continue();
      });

      await page.goto(compareUrl(server), { waitUntil: 'load' });
      await waitForPane(page, 'left');
      await waitForPane(page, 'right');
      await gotoPageByInput(page, 'left', FIXTURE.leftTablePages[0]);
      await gotoPageByInput(page, 'right', FIXTURE.rightTablePages[0]);

      await waitForTableStatus(page, 'right', 'retrying', 10000);
      const bannerVisible = await page.locator('.pane[data-slot="right"] .table-retry-banner').isVisible();
      check('V5.1 B 前两次临时失败后进入自动重试提示', bannerVisible, 'retry banner visible');

      await waitForTableImage(page, 'left', 15000);
      await waitForTableImage(page, 'right', 30000);
      const bRecords = net.tableRecords().filter((r) => r.url.includes('sa-t1.png'));
      check('V5.2 B 共发起 3 次请求（2 次失败 + 1 次成功）', bRecords.length === 3, `requests=${bRecords.length}`);

      const activity = await debugActivity(page);
      const bEntry = [...activity.entries].reverse().find((e) => e.tableId === 'sa-t1');
      check('V5.3 台账记录 B 最终成功且重试 2 次', bEntry?.outcome === 'ok' && bEntry.retries === 2, JSON.stringify(bEntry && { o: bEntry.outcome, r: bEntry.retries, a: bEntry.attempts }));

      const leftInfo = await paneInfo(page, 'left');
      const rightInfo = await paneInfo(page, 'right');
      check('V5.4 A 在 B 重试期间正常就绪、状态互不干扰', leftInfo.currentTable?.phase?.phase === 'ready' && rightInfo.currentTable?.phase?.phase === 'ready');

      // 关闭 B 再重开：应从内存 Blob 缓存即时呈现，不再发网络请求
      const bBeforeReopen = net.tableRecords().filter((r) => r.url.includes('sa-t1.png')).length;
      await page.click('.pane[data-slot="right"] [data-testid="pane-close"]');
      await waitForEmptySlot(page, 'right');
      await reopenSlot(page, 'right', FIXTURE.rightId);
      await page.waitForFunction(() => {
        const p = window.__archivePreview.panes().find((x) => x.slot === 'right');
        return p && p.pageIndex === 4 && p.currentTable?.phase?.phase === 'ready';
      }, null, { timeout: 8000 });
      await waitForTableImage(page, 'right', 8000);
      await sleep(500);
      const bAfterReopen = net.tableRecords().filter((r) => r.url.includes('sa-t1.png')).length;
      check('V5.5 B 重开后恢复表页且命中缓存、零新表请求', bAfterReopen === bBeforeReopen, `${bBeforeReopen} → ${bAfterReopen}`);

      // A 同样关闭重开走缓存
      const aBeforeReopen = net.tableRecords().filter((r) => r.url.includes('cnc-t1.png')).length;
      await page.click('.pane[data-slot="left"] [data-testid="pane-close"]');
      await waitForEmptySlot(page, 'left');
      await reopenSlot(page, 'left', FIXTURE.leftId);
      await waitForTableImage(page, 'left', 8000);
      await sleep(400);
      const aAfterReopen = net.tableRecords().filter((r) => r.url.includes('cnc-t1.png')).length;
      check('V5.6 A 重开同样零新请求', aAfterReopen === aBeforeReopen, `${aBeforeReopen} → ${aAfterReopen}`);

      await context.close();
    });

    /* ------------------------------------------------------------ V6 */
    await runScenario('V6 持续失败错误态与手动重试恢复', async () => {
      const { context, page } = await newPage(browser);
      await page.route(/\/archives\/manual-spectrum-analyzer\/tables\/sa-t1\.png/, async (route) => {
        await route.fulfill({ status: 503, contentType: 'text/plain', body: 'temporary failure' });
      });
      await page.goto(compareUrl(server), { waitUntil: 'load' });
      await waitForPane(page, 'left');
      await waitForPane(page, 'right');
      await gotoPageByInput(page, 'right', FIXTURE.rightTablePages[0]);

      await page.waitForSelector('.pane[data-slot="right"] [data-testid="table-error"]:visible', { timeout: 20000 });
      const errorText = await page.locator('.pane[data-slot="right"] [data-testid="table-error"] .table-error-msg').textContent();
      const retryVisible = await page.locator('.pane[data-slot="right"] [data-testid="table-retry"]').isVisible();
      check('V6.1 四次尝试耗尽后显示错误态与重试按钮', retryVisible && /HTTP 503|临时出错/.test(errorText || ''), errorText);

      // 左栏未受影响（仍在封面，无表请求）
      const leftInfo = await paneInfo(page, 'left');
      check('V6.2 另一栏保持可用', leftInfo.archiveId === FIXTURE.leftId && leftInfo.pageCount === 16);

      await page.unrouteAll().catch(() => page.unroute());
      await page.click('.pane[data-slot="right"] [data-testid="table-retry"]');
      await waitForTableImage(page, 'right', 15000);
      const rightInfo = await paneInfo(page, 'right');
      check('V6.3 路由恢复后手动重试成功', rightInfo.currentTable?.phase?.phase === 'ready');
      await context.close();
    });

    /* ------------------------------------------------------------ V7 */
    await runScenario('V7 单份直达与未知路由', async () => {
      const { context, page } = await newPage(browser);
      await page.goto(docUrl(server, FIXTURE.rightId), { waitUntil: 'load' });
      await waitForPane(page, 'single');
      const panes = await debugPanes(page);
      const paneCount = await page.locator('.pane').count();
      const closeCount = await page.locator('[data-testid="pane-close"]').count();
      const directCount = await page.locator('[data-testid="single-direct"]').count();
      check('V7.1 #/doc/<id> 直达单份档案', panes.length === 1 && panes[0].archiveId === FIXTURE.rightId && paneCount === 1, `title=${panes[0].archiveTitle}`);
      check('V7.2 单份模式无关闭按钮与“单份直达”链接', closeCount === 0 && directCount === 0);

      await page.click('[data-testid="nav-compare"]');
      await waitForPane(page, 'left');
      await waitForPane(page, 'right');
      check('V7.3 顶栏可回到并排审查', (await debugPanes(page)).length === 2);
      await context.close();

      const bad = await newPage(browser);
      await bad.page.goto(`${server.url}/#/doc/archive-not-exist`, { waitUntil: 'load' });
      await bad.page.waitForSelector('[data-testid="pane-error"]', { timeout: 10000 });
      const msg = await bad.page.locator('[data-testid="pane-error"] .empty-desc').textContent();
      check('V7.4 未知档案给出可返回的错误面板', /不存在/.test(msg || ''), msg);
      await bad.page.click('[data-testid="pane-error"] a.ghost-btn');
      await waitForPane(bad.page, 'left');
      check('V7.5 错误面板可返回默认并排', (await debugPanes(bad.page)).length === 2);
      await bad.context.close();
    });

    /* ------------------------------------------------------------ V8 */
    await runScenario('V8 表格加载期间布局稳定（CLS）', async () => {
      const { context, page } = await newPage(browser, {
        initScript: () => {
          window.__cls = 0;
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (!entry.hadRecentInput) window.__cls += entry.value;
            }
          }).observe({ type: 'layout-shift', buffered: true });
        },
      });
      await page.goto(compareUrl(server), { waitUntil: 'load' });
      await waitForPane(page, 'left');
      await gotoPageByInput(page, 'left', FIXTURE.leftTablePages[0]);
      await waitForTableImage(page, 'left');
      await sleep(700);
      const cls = await page.evaluate(() => window.__cls);
      const overflow = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        iw: window.innerWidth,
      }));
      check('V8.1 表格图加载完成前后累计 CLS < 0.1', cls < 0.1, `CLS=${cls.toFixed(4)}`);
      check('V8.2 页面无横向溢出', overflow.sw <= overflow.iw + 1, `scrollWidth=${overflow.sw} innerWidth=${overflow.iw}`);
      await context.close();
    });

    /* ------------------------------------------------------------ V9 */
    await runScenario('V9 顺序浏览两份档案的全部 8 张高精度表', async () => {
      const { context, page } = await newPage(browser);
      const net = attachNetworkLog(page);
      await page.goto(compareUrl(server), { waitUntil: 'load' });
      await waitForPane(page, 'left');
      await waitForPane(page, 'right');

      const scale = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'bench', 'results', 'fixture-scale.json'), 'utf8'),
      );
      const initial = await debugPanes(page);
      for (const info of initial) {
        const evidence = scale.archives.find((a) => a.id === info.archiveId);
        check(
          `V9 运行时表页索引与夹具证据一致（${info.slot}/${info.archiveId}）`,
          Array.isArray(evidence?.tablePageIndexes) &&
            JSON.stringify(evidence.tablePageIndexes) === JSON.stringify(info.tablePages),
          `runtime=${JSON.stringify(info.tablePages)} evidence=${JSON.stringify(evidence?.tablePageIndexes)}`,
        );
      }

      let loaded = 0;
      for (const slot of ['left', 'right']) {
        const info = (await debugPanes(page)).find((p) => p.slot === slot);
        for (const pageIndex of info.tablePages) {
          await gotoPageByInput(page, slot, pageIndex);
          await waitForTableImage(page, slot, 20000);
          loaded += 1;
        }
      }
      check('V9.1 两份档案共 8 张表顺序加载成功', loaded === 8, `loaded=${loaded}`);

      const tableReqs = net.tableRecords();
      check(
        'V9.2 8 个表资源各请求一次且全部 200',
        tableReqs.length === 8 && tableReqs.every((r) => r.status === 200 && !r.failure),
        tableReqs.map((r) => `${r.url.split('/').pop()}:${r.status}`).join(', '),
      );

      const finalPanes = await debugPanes(page);
      const left = finalPanes.find((p) => p.slot === 'left');
      const right = finalPanes.find((p) => p.slot === 'right');
      check(
        'V9.3 两栏最终停在各自最后一张表页（索引不对称但各自正确）',
        left.pageIndex === FIXTURE.leftTablePages.at(-1) && right.pageIndex === FIXTURE.rightTablePages.at(-1),
        `left=${left.pageIndex}(expect ${FIXTURE.leftTablePages.at(-1)}) right=${right.pageIndex}(expect ${FIXTURE.rightTablePages.at(-1)})`,
      );
      await context.close();
    });
  } finally {
    await browser.close();
    await server.stop();
  }

  const summary = {
    total: results.length,
    passed: results.length - failureCount,
    failed: failureCount,
    results,
    ranAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.join(REPO_ROOT, 'bench', 'results'), { recursive: true });
  fs.writeFileSync(
    path.join(REPO_ROOT, 'bench', 'results', 'verify-latest.json'),
    JSON.stringify(summary, null, 2),
  );
  console.log(`\n[verify] ${summary.passed}/${summary.total} passed, ${failureCount} failed`);
  process.exit(failureCount === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('[verify] fatal', error);
  process.exit(2);
});
