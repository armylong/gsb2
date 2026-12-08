'use strict';

/**
 * 竞态与去重
 *  T11 动作与未就绪资源交错：A 加载中快速改选 B，最终面板必须是 B，A 的结果不得渲染
 *  T12 连续三次打开同一部位：整页对该部位只有 1 个网络请求
 *  T13 预取在途时立即点击：复用同一请求，打开的是所点部位，且无第二份下载
 *  T14 A 在途时点 B、再点回 A：请求各一份，最终显示 A
 */

const { newPage, waitUntilPanelOpen, assert, DELAY, sleep } = require('./helpers');

async function t11InterleaveLastWins() {
  const { page, requests, close } = await newPage();
  try {
    // A 发起（500ms 延迟），200ms 后改选 B —— 两者都在途
    await page.evaluate(() => window.__exhibit.openPart('mountain'));
    await sleep(200);
    await page.evaluate(() => window.__exhibit.openPart('water'));

    await waitUntilPanelOpen(page, 'water');
    const title = await page.$eval('[data-role="title"]', (el) => el.textContent);
    assert(title === '水波纹带', '交错后最终必须显示最后选择的 water，实际 ' + title);
    assert(await page.evaluate(() => window.__exhibit.getActivePart() === 'water'),
      'activePart 应为 water');

    // 等 A 的请求也落地，确认它的结果没有反过来覆盖面板
    await sleep(DELAY + 300);
    const title2 = await page.$eval('[data-role="title"]', (el) => el.textContent);
    assert(title2 === '水波纹带', '过期的 mountain 结果不得覆盖面板，实际 ' + title2);
    const events = await page.evaluate(() =>
      window.__exhibit.getEvents().filter((e) => e.type === 'render:stale-discarded').map((e) => e.part));
    assert(events.includes('mountain'), 'mountain 的过期渲染应被丢弃，事件=' + events.join(','));

    const counts = requests.reduce((m, r) => (m[r.part] = (m[r.part] || 0) + 1, m), {});
    assert(counts.mountain === 1 && counts.water === 1,
      '交错时两部位各只请求一次，实际 ' + JSON.stringify(counts));

    return {
      id: 'T11', name: '加载中改选部位·最后选择胜出', pass: true,
      metrics: { simulatedApiDelay: DELAY, switchAtMs: 200 }, requests: Object.keys(counts),
    };
  } catch (e) {
    return { id: 'T11', name: '加载中改选部位·最后选择胜出', pass: false, error: e.message, requests: requests.map((r) => r.part) };
  } finally {
    await close();
  }
}

async function t12RepeatedClicksDedup() {
  const { page, requests, close } = await newPage();
  try {
    // 同一部位连续三次激活（模拟快速重复点击）
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.__exhibit.openPart('figures'));
      await sleep(60);
    }
    await waitUntilPanelOpen(page, 'figures');
    await sleep(300);

    const figs = requests.filter((r) => r.part === 'figures');
    assert(figs.length === 1, `重复点击不得增加资源份数，期望 1，实际 ${figs.length}`);
    assert(await page.evaluate(() => window.__exhibit.getCacheKeys().length === 1),
      '缓存中只有一份资源');
    const title = await page.$eval('[data-role="title"]', (el) => el.textContent);
    assert(title === '人物队列', '正常显示讲解，实际 ' + title);

    return {
      id: 'T12', name: '重复点击同一部位只下载一份', pass: true,
      metrics: { clicks: 3, requests: 1 }, requests: ['figures'],
    };
  } catch (e) {
    return { id: 'T12', name: '重复点击同一部位只下载一份', pass: false, error: e.message, requests: requests.map((r) => r.part) };
  } finally {
    await close();
  }
}

async function t13PrefetchInFlightClick() {
  const { page, requests, close } = await newPage();
  const metrics = {};
  try {
    // 鼠标进入触发热点的 dwell 预取
    const el = await page.$('[data-part="mountain"]');
    const box = await el.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await sleep(450); // dwell 300ms 已触发，请求在途（500ms 延迟）
    const stateMid = await page.evaluate(() => window.__exhibit.getStates().mountain);
    assert(stateMid === 'prefetching', `预取应在途，实际 ${stateMid}`);

    // 在途立刻点击 —— 必须复用同一个 Promise，不允许第二份请求
    const clickAt = Date.now();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await waitUntilPanelOpen(page, 'mountain');
    metrics.firstCorrectDisplayMs = Date.now() - clickAt;
    metrics.simulatedApiDelay = DELAY;

    const mReqs = requests.filter((r) => r.part === 'mountain');
    assert(mReqs.length === 1, `预取在途点击只允许 1 个请求，实际 ${mReqs.length}`);
    const title = await page.$eval('[data-role="title"]', (el) => el.textContent);
    assert(title === '山峦纹样', '正确显示所点部位，实际 ' + title);

    return { id: 'T13', name: '预取在途即点击·复用请求不重复下载', pass: true, metrics, requests: ['mountain'] };
  } catch (e) {
    return { id: 'T13', name: '预取在途即点击·复用请求不重复下载', pass: false, error: e.message, requests: requests.map((r) => r.part) };
  } finally {
    await close();
  }
}

async function t14TripleSwitchRace() {
  const { page, requests, close } = await newPage();
  try {
    // A -> B -> A，全部在资源未就绪时快速发起
    await page.evaluate(() => window.__exhibit.openPart('mountain'));
    await sleep(100);
    await page.evaluate(() => window.__exhibit.openPart('water'));
    await sleep(100);
    await page.evaluate(() => window.__exhibit.openPart('mountain'));

    await waitUntilPanelOpen(page, 'mountain');
    await sleep(DELAY + 200);
    const title = await page.$eval('[data-role="title"]', (el) => el.textContent);
    assert(title === '山峦纹样', '最终应回到 mountain，实际 ' + title);

    const counts = requests.reduce((m, r) => (m[r.part] = (m[r.part] || 0) + 1, m), {});
    assert(counts.mountain === 1 && counts.water === 1,
      '每个部位至多一份请求，实际 ' + JSON.stringify(counts));

    return { id: 'T14', name: '快速往返切换·请求不增且结果正确', pass: true, metrics: {}, requests: Object.keys(counts) };
  } catch (e) {
    return { id: 'T14', name: '快速往返切换·请求不增且结果正确', pass: false, error: e.message, requests: requests.map((r) => r.part) };
  } finally {
    await close();
  }
}

module.exports = [t11InterleaveLastWins, t12RepeatedClicksDedup, t13PrefetchInFlightClick, t14TripleSwitchRace];
