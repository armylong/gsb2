'use strict';

/**
 * 键盘路径
 *  T5 Tab 只移动焦点：依次聚焦三个热点，零请求、零展开
 *  T6 Enter 打开；T7 失焦不收起、聚焦别的部位不误展开
 *  T8 Space 打开另一部位，验证同一套说明与切换
 */

const { newPage, waitUntilPanelOpen, assert, DELAY, sleep } = require('./helpers');

async function t5TabFocusOnly() {
  const { page, requests, close } = await newPage();
  try {
    await page.focus('[data-part="mountain"]');
    await sleep(150);
    await page.keyboard.press('Tab'); // -> figures
    await sleep(150);
    await page.keyboard.press('Tab'); // -> water
    await sleep(400);

    const focused = await page.evaluate(() =>
      document.activeElement ? document.activeElement.dataset.part : null);
    assert(focused === 'water', `Tab 后焦点应在 water，实际 ${focused}`);
    assert(requests.length === 0, '焦点移动不得产生请求，实际 ' + requests.length);
    assert(await page.evaluate(() => window.__exhibit.getActivePart() === null),
      '焦点移动不得展开面板');
    const s = await page.evaluate(() => window.__exhibit.getStates());
    assert(Object.values(s).every((v) => v === 'idle'),
      '焦点移动后所有部位保持 idle');

    return { id: 'T5', name: 'Tab 仅移动焦点不预取/不展开', pass: true, metrics: {}, requests: [] };
  } catch (e) {
    return { id: 'T5', name: 'Tab 仅移动焦点不预取/不展开', pass: false, error: e.message, requests: requests.map((r) => r.part) };
  } finally {
    await close();
  }
}

async function t6EnterOpensAndBlurSafe() {
  const { page, requests, close } = await newPage();
  const metrics = {};
  try {
    await page.focus('[data-part="figures"]');
    const t0 = Date.now();
    await page.keyboard.press('Enter');
    await waitUntilPanelOpen(page, 'figures');
    metrics.firstCorrectDisplayMs = Date.now() - t0;
    metrics.simulatedApiDelay = DELAY;

    let title = await page.$eval('[data-role="title"]', (el) => el.textContent);
    assert(title === '人物队列', 'Enter 后标题应为人物队列，实际 ' + title);

    // 聚焦到另一个热点：不能自动展开它
    await page.focus('[data-part="water"]');
    await sleep(300);
    title = await page.$eval('[data-role="title"]', (el) => el.textContent);
    assert(title === '人物队列', '仅移动焦点不能切换已展开内容，实际 ' + title);
    assert(await page.evaluate(() => window.__exhibit.getActivePart() === 'figures'),
      'activePart 仍应为 figures');

    // 焦点离开到 body：面板保持，不错误收起
    await page.evaluate(() => document.body.focus());
    await sleep(100);
    assert(await page.$eval('[data-role="body"]', (el) => !el.hidden), '失焦后面板保持展开');
    assert(requests.length === 1 && requests[0].part === 'figures',
      '整个过程只应请求 figures 一次，实际 ' + JSON.stringify(requests));

    return { id: 'T6', name: 'Enter 打开·移动焦点/失焦均无误动作', pass: true, metrics, requests: ['figures'] };
  } catch (e) {
    return { id: 'T6', name: 'Enter 打开·移动焦点/失焦均无误动作', pass: false, error: e.message, requests: requests.map((r) => r.part) };
  } finally {
    await close();
  }
}

async function t7SpaceSwitchesPart() {
  const { page, requests, close } = await newPage();
  try {
    // 先 Enter 打开 mountain
    await page.focus('[data-part="mountain"]');
    await page.keyboard.press('Enter');
    await waitUntilPanelOpen(page, 'mountain');

    // Tab 到 figures，Space 打开
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => document.activeElement.dataset.part);
    assert(focused === 'figures', `焦点应切到 figures，实际 ${focused}`);
    await page.keyboard.press('Space');
    await waitUntilPanelOpen(page, 'figures');

    const title = await page.$eval('[data-role="title"]', (el) => el.textContent);
    assert(title === '人物队列', 'Space 后应切换到人物队列，实际 ' + title);
    const expanded = await page.$$eval('.hotspot',
      (els) => els.map((el) => [el.dataset.part, el.getAttribute('aria-expanded')]));
    const map = Object.fromEntries(expanded);
    assert(map.figures === 'true' && map.mountain === 'false',
      'aria-expanded 应只标记 figures，实际 ' + JSON.stringify(map));
    const parts = requests.map((r) => r.part).sort();
    assert(parts.join(',') === 'figures,mountain', '两个部位各请求一次，实际 ' + parts);

    return { id: 'T7', name: 'Space 切换到另一部位且 ARIA 正确', pass: true, metrics: {}, requests: parts };
  } catch (e) {
    return { id: 'T7', name: 'Space 切换到另一部位且 ARIA 正确', pass: false, error: e.message, requests: requests.map((r) => r.part) };
  } finally {
    await close();
  }
}

module.exports = [t5TabFocusOnly, t6EnterOpensAndBlurSafe, t7SpaceSwitchesPart];
