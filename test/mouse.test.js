'use strict';

/**
 * 鼠标路径
 *  T1 停留预取：hover 满 dwell 后只准备不展开，点击瞬间命中缓存，几乎无等待
 *  T2 无意经过：快速划过（不满 dwell）不产生任何请求
 *  T3 取消停留：hover 后在 dwell 内离开，不请求、不留错误状态
 *  T4 鼠标切换：打开 A 后点 B，面板内容正确切换
 */

const { newPage, waitUntilPanelOpen, assert, DELAY, sleep } = require('./helpers');

async function states(page) {
  return page.evaluate(() => window.__exhibit.getStates());
}

async function t1HoverPrefetchThenClick() {
  const { page, requests, close } = await newPage();
  const metrics = {};
  try {
    const part = 'mountain';
    const hotspot = await page.$(`[data-part="${part}"]`);
    const box = await hotspot.boundingBox();

    // —— 阶段一：停留触发预取（准备阶段，可观测） ——
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    // 等待状态机进入 prefetching -> ready
    await page.waitForFunction(
      (p) => window.__exhibit.getStates()[p] === 'ready',
      { timeout: 3000 }, part
    );
    metrics.simulatedApiDelay = DELAY;
    // 准备耗时以页面事件日志为准：dwell:start（指针进入）→ request:end（资源就绪）
    const prep = await page.evaluate((p) => {
      const ev = window.__exhibit.getEvents().filter((e) => e.part === p);
      const t = (type) => ev.find((e) => e.type === type)?.t;
      return {
        dwellWaitMs: t('dwell:fire') - t('dwell:start'),   // 停留判定耗时（应≈300ms）
        fetchMs: t('request:end') - t('request:start'),     // 纯资源准备耗时
        totalPrepMs: t('request:end') - t('dwell:start'),   // 进入到就绪总耗时
      };
    }, part);
    Object.assign(metrics, prep);

    const s1 = await states(page);
    assert(s1[part] === 'ready', `预取后状态应为 ready，实际 ${s1[part]}`);
    assert(await page.evaluate(() => window.__exhibit.getActivePart() === null),
      '预取不得自动展开面板');
    assert(await page.$eval('[data-role="body"]', (el) => el.hidden), '预取阶段面板正文保持隐藏');
    assert(await page.$eval('[data-role="loading"]', (el) => el.hidden), '预取阶段不得显示加载提示');
    assert(await page.$eval('[data-role="placeholder"]', (el) => !el.hidden), '预取阶段占位提示保持可见');
    assert(requests.length === 1 && requests[0].part === part, '预取恰好发出 1 个该部位请求');

    // —— 阶段二：点击真正使用，应命中缓存 ——
    const clickAt = Date.now();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await waitUntilPanelOpen(page, part);
    metrics.firstCorrectDisplayMs = Date.now() - clickAt;

    const title = await page.$eval('[data-role="title"]', (el) => el.textContent);
    assert(title === '山峦纹样', `标题应为山峦纹样，实际 ${title}`);
    const s2 = await states(page);
    assert(s2[part] === 'open', `打开后状态 open，实际 ${s2[part]}`);
    assert(await page.$eval('[data-role="loading"]', (el) => el.hidden), '打开后加载提示必须隐藏');
    // 关键收益：点击之后没有再发请求（用的是预取缓存）
    assert(requests.length === 1, `点击命中缓存不应新增请求，实际请求数 ${requests.length}`);

    return { id: 'T1', name: '鼠标停留预取→点击零等待打开', pass: true, metrics, requests };
  } catch (e) {
    return { id: 'T1', name: '鼠标停留预取→点击零等待打开', pass: false, error: e.message, requests };
  } finally {
    await close();
  }
}

async function t2AccidentalSweepNoDownload() {
  const { page, requests, close } = await newPage();
  const extraRequests = [];
  try {
    // 快速依次划过三个热点，每个都短于 dwell(300ms)
    for (const part of ['mountain', 'figures', 'water']) {
      const el = await page.$(`[data-part="${part}"]`);
      const box = await el.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 2 });
      await sleep(40); // 远小于 300ms dwell
      await page.mouse.move(10, 10);
    }
    await sleep(500); // 越过 dwell 窗口再确认

    const s = await states(page);
    assert(Object.values(s).every((v) => v === 'idle'),
      '无意经过后所有部位应保持 idle，实际 ' + JSON.stringify(s));
    assert(requests.length === 0, '无意经过不应产生下载，实际 ' + requests.length);
    assert(await page.evaluate(() => window.__exhibit.getActivePart() === null),
      '无意经过不得展开面板');

    return {
      id: 'T2', name: '无意划过不触发下载/展开', pass: true,
      metrics: { extraDownloads: 0 }, requests: [],
    };
  } catch (e) {
    return {
      id: 'T2', name: '无意划过不触发下载/展开', pass: false, error: e.message,
      metrics: { extraDownloads: requests.length }, requests: requests.map((r) => r.part),
    };
  } finally {
    await close();
  }
}

async function t3CancelDwell() {
  const { page, requests, close } = await newPage();
  try {
    const el = await page.$('[data-part="water"]');
    const box = await el.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await sleep(120); // 未满 300ms dwell
    await page.mouse.move(10, 10); // 离开 -> 取消停留
    await sleep(600);

    const events = await page.evaluate(() =>
      window.__exhibit.getEvents().filter((e) => e.part === 'water')
        .map((e) => e.type));
    assert(events.includes('dwell:start') && events.includes('dwell:cancel'),
      '应记录 dwell:start 与 dwell:cancel，实际 ' + events.join(','));
    assert(!events.includes('dwell:fire'), '取消后不得触发 dwell:fire');
    assert(requests.length === 0, '取消停留不应发请求，实际 ' + requests.length);
    const s = await states(page);
    assert(s.water === 'idle', `取消后 water 应 idle，实际 ${s.water}`);

    return { id: 'T3', name: '取消停留不留请求/错误状态', pass: true, metrics: {}, requests: [] };
  } catch (e) {
    return { id: 'T3', name: '取消停留不留请求/错误状态', pass: false, error: e.message, requests: requests.map((r) => r.part) };
  } finally {
    await close();
  }
}

async function t4MouseSwitchPart() {
  const { page, requests, close } = await newPage();
  const metrics = {};
  try {
    const a = await page.$('[data-part="mountain"]');
    const b = await page.$('[data-part="water"]');
    const ba = await a.boundingBox();
    const bb = await b.boundingBox();

    const t0 = Date.now();
    await page.mouse.click(ba.x + ba.width / 2, ba.y + ba.height / 2);
    await waitUntilPanelOpen(page, 'mountain');
    metrics.firstDisplayA = Date.now() - t0;

    // 切到 B：B 未预取，走完整加载
    const t1 = Date.now();
    await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2);
    await waitUntilPanelOpen(page, 'water');
    metrics.firstDisplayB = Date.now() - t1;

    const title = await page.$eval('[data-role="title"]', (el) => el.textContent);
    assert(title === '水波纹带', '切换后标题应为水波纹带，实际 ' + title);
    const s = await states(page);
    assert(s.water === 'open' && s.mountain === 'ready',
      '切换后 water=open、mountain 退回 ready，实际 ' + JSON.stringify(s));
    const parts = requests.map((r) => r.part).sort();
    assert(parts.join(',') === 'mountain,water', '应各请求一次，实际 ' + parts.join(','));

    return { id: 'T4', name: '鼠标切换部位内容正确', pass: true, metrics, requests: parts };
  } catch (e) {
    return { id: 'T4', name: '鼠标切换部位内容正确', pass: false, error: e.message, requests: requests.map((r) => r.part) };
  } finally {
    await close();
  }
}

module.exports = [t1HoverPrefetchThenClick, t2AccidentalSweepNoDownload, t3CancelDwell, t4MouseSwitchPart];
