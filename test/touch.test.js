'use strict';

/**
 * 触屏路径（真实 Chrome 移动模拟：hasTouch + 移动 UA + 触摸事件）
 *  T8 触屏滚过热点不预取/不展开：从热点上起手滑动滚动页面
 *  T9 tap 打开；T10 tap 切换到另一部位
 * 另验证：触屏 pointerenter 不安排 dwell 预取
 */

const { newTouchPage, waitUntilPanelOpen, assert, DELAY, sleep } = require('./helpers');

async function t8TouchScrollNoOpen() {
  const { page, requests, close } = await newTouchPage();
  try {
    const el = await page.$('[data-part="figures"]');
    const box = await el.boundingBox();
    const x = box.x + box.width / 2;
    const startY = box.y + box.height / 2;

    // 从热点上起手，垂直滑动 260px —— 这是滚动，不是 tap
    const touch = await page.touchscreen;
    await touch.touchStart(x, startY);
    await touch.touchMove(x, startY - 90);
    await touch.touchMove(x, startY - 180);
    await touch.touchMove(x, startY - 260, { steps: 4 });
    await touch.touchEnd();
    await sleep(500);

    assert(requests.length === 0, '触屏滚动不得产生请求，实际 ' + requests.length);
    assert(await page.evaluate(() => window.__exhibit.getActivePart() === null),
      '触屏滚动不得展开面板');
    const s = await page.evaluate(() => window.__exhibit.getStates());
    assert(Object.values(s).every((v) => v === 'idle'),
      '触屏滚过后部位状态保持 idle，实际 ' + JSON.stringify(s));

    return { id: 'T8', name: '触屏滚过热点不预取/不展开', pass: true, metrics: {}, requests: [] };
  } catch (e) {
    return { id: 'T8', name: '触屏滚过热点不预取/不展开', pass: false, error: e.message, requests: requests.map((r) => r.part) };
  } finally {
    await close();
  }
}

async function t9TouchTapOpens() {
  const { page, requests, close } = await newTouchPage();
  const metrics = {};
  try {
    const el = await page.$('[data-part="mountain"]');
    const box = await el.boundingBox();

    const t0 = Date.now();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await waitUntilPanelOpen(page, 'mountain');
    metrics.firstCorrectDisplayMs = Date.now() - t0;
    metrics.simulatedApiDelay = DELAY;

    const title = await page.$eval('[data-role="title"]', (el) => el.textContent);
    assert(title === '山峦纹样', 'tap 后标题应为山峦纹样，实际 ' + title);
    assert(requests.length === 1 && requests[0].part === 'mountain',
      'tap 只发起一个该部位请求，实际 ' + JSON.stringify(requests));
    // 触屏没有预取阶段，状态直接经 opening -> open
    const s = await page.evaluate(() => window.__exhibit.getStates());
    assert(s.mountain === 'open', '触屏打开后状态 open，实际 ' + s.mountain);

    return { id: 'T9', name: '触屏 tap 打开（按下才下载）', pass: true, metrics, requests: ['mountain'] };
  } catch (e) {
    return { id: 'T9', name: '触屏 tap 打开（按下才下载）', pass: false, error: e.message, requests: requests.map((r) => r.part) };
  } finally {
    await close();
  }
}

async function t10TouchTapSwitch() {
  const { page, requests, close } = await newTouchPage();
  try {
    for (const [part, expected] of [['water', '水波纹带'], ['figures', '人物队列']]) {
      const el = await page.$(`[data-part="${part}"]`);
      const box = await el.boundingBox();
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await waitUntilPanelOpen(page, part);
      const title = await page.$eval('[data-role="title"]', (el) => el.textContent);
      assert(title === expected, `应显示 ${expected}，实际 ${title}`);
    }
    const parts = requests.map((r) => r.part);
    assert(parts.length === 2 && new Set(parts).size === 2,
      '两次 tap 各一个请求、无重复，实际 ' + JSON.stringify(parts));

    return { id: 'T10', name: '触屏 tap 切换部位正确', pass: true, metrics: {}, requests: parts };
  } catch (e) {
    return { id: 'T10', name: '触屏 tap 切换部位正确', pass: false, error: e.message, requests: requests.map((r) => r.part) };
  } finally {
    await close();
  }
}

module.exports = [t8TouchScrollNoOpen, t9TouchTapOpens, t10TouchTapSwitch];
