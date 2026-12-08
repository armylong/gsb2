// 测试 3：初始化失败路径 + 窄屏加载中途调宽。
//  A. 宽屏冷开时 examples.js 直接 404 -> 错误 UI 出现 -> 解除拦截后重试成功
//  B. 窄屏点开抽屉（examples.js 慢响应），加载途中调宽 -> 同一份在途 Promise，
//     examples.js 只请求一次，不出现重复初始化，最终在宽屏网格里就绪
//  C. annotations.json 404 -> 模块内错误盒 + 重试
//  D. 单张图片 404 -> 其余样品正常，坏图有 alt 兜底不阻塞
import { BASE, NARROW, WIDE, launchBrowser, instrumentedPage, domCounts, urlsOf } from './chrome-helpers.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runFailurePaths(browser) {
  const report = { scenarios: [], assertions: [] };
  const check = (scn, name, pass, detail = '') =>
    report.assertions.push({ scenario: scn, name, pass, detail });

  // ---- A. 宽屏冷开模块 404 -> 重试成功 ----
  {
    const scn = 'A 宽屏模块404后重试';
    const { page, client, requests } = await instrumentedPage(browser, {
      blockUrls: ['*/js/examples.js*'],
    });
    await page.setViewport(WIDE);
    await page.goto(`${BASE}/index.html`, { waitUntil: 'networkidle0' });
    await sleep(300);
    let dom = await domCounts(page);
    const hasErrorUI = await page.$('.error-box .retry-btn') !== null;
    check(scn, '失败时渲染错误 UI 与重试按钮', hasErrorUI);
    check(scn, '分级区不受模块失败影响仍可用', dom.sizingPanels === 1 && dom.filterChips === 6);
    check(scn, '失败时无例图面板实例', dom.examplesPanels === 0);

    // 解除拦截并点击重试（必须复用启用拦截的同一个 CDP session）
    await client.send('Network.setBlockedURLs', { urls: [] });
    await page.click('.error-box .retry-btn');
    await page.waitForSelector('.example-card', { timeout: 8000 });
    await page.waitForNetworkIdle({ idleTime: 500 });
    dom = await domCounts(page);
    check(scn, '重试后面板在宽屏网格就绪', dom.examplesInWide === 1 && dom.exampleCards === 10,
      `cards=${dom.exampleCards}`);
    const moduleReqs = requests.filter((r) => /\/js\/examples\.js/.test(r.url));
    check(scn, '首次 404 + 重试请求（带 cache-bust）',
      moduleReqs.length === 2 && /retry=/.test(moduleReqs[1].fullUrl),
      moduleReqs.map((r) => r.fullUrl.replace(BASE, '')).join(' , '));
    await page.close();
    report.scenarios.push(scn);
  }

  // ---- B. 窄屏慢加载途中调宽：在途 Promise 复用 ----
  {
    const scn = 'B 窄屏加载中途调宽';
    const { page, requests } = await instrumentedPage(browser);
    await page.setViewport(NARROW);
    await page.goto(`${BASE}/index.html?delayJs=2200`, { waitUntil: 'networkidle0' });
    await page.click('#open-examples'); // 开始动态 import（examples.js 服务端延迟 2.2s）
    await sleep(700); // 仍在加载中，立刻调宽
    await page.setViewport(WIDE);
    await page.waitForSelector('#wide-grid .example-card', { timeout: 8000 });
    await page.waitForNetworkIdle({ idleTime: 500 });
    const dom = await domCounts(page);
    check(scn, '加载完成后例图落在宽屏网格', dom.examplesInWide === 1 && dom.examplesInDrawer === 0);
    check(scn, '面板只有一份实例', dom.examplesPanels === 1);
    const nModule = requests.filter((r) => /\/js\/examples\.js/.test(r.url)).length;
    const nJson = requests.filter((r) => /annotations\.json/.test(r.url)).length;
    check(scn, 'examples.js 在途复用仅一次请求', nModule === 1, `count=${nModule}`);
    check(scn, 'annotations.json 仅一次请求', nJson === 1, `count=${nJson}`);
    const initRuns = await page.evaluate(() => performance.getEntriesByName('examples:init').length);
    check(scn, 'examples:init 只执行一次', initRuns === 1, `runs=${initRuns}`);
    await page.close();
    report.scenarios.push(scn);
  }

  // ---- C. 数据 404：模块内错误盒与重试 ----
  {
    const scn = 'C 注释数据404后重试';
    const { page, client, requests } = await instrumentedPage(browser, {
      blockUrls: ['**/data/annotations.json*'],
    });
    await page.setViewport(WIDE);
    await page.goto(`${BASE}/index.html`, { waitUntil: 'networkidle0' });
    await sleep(300);
    const errBox = await page.$('.examples-panel .error-box .retry-btn') !== null;
    check(scn, '模块加载成功但数据失败，面板内出现错误盒', errBox);
    await client.send('Network.setBlockedURLs', { urls: [] });
    await page.click('.examples-panel .error-box .retry-btn');
    await page.waitForSelector('.example-card', { timeout: 8000 });
    const dom = await domCounts(page);
    check(scn, '重试后 10 张卡片渲染', dom.exampleCards === 10, `cards=${dom.exampleCards}`);
    const jsonReqs = requests.filter((r) => /annotations\.json/.test(r.url));
    check(scn, 'annotations.json 共两次请求（失败+重试）', jsonReqs.length === 2, `count=${jsonReqs.length}`);
    await page.close();
    report.scenarios.push(scn);
  }

  // ---- D. 单张图片 404：局部失败不拖垮整区 ----
  {
    const scn = 'D 单图404局部容错';
    const { page, requests } = await instrumentedPage(browser, {
      blockUrls: ['**/images/apple-a05.svg'],
    });
    await page.setViewport(WIDE);
    await page.goto(`${BASE}/index.html`, { waitUntil: 'networkidle0' });
    await sleep(300);
    const dom = await domCounts(page);
    const broken = await page.$$eval('.example-figure img', (imgs) =>
      imgs.filter((i) => i.complete && i.naturalWidth === 0).length);
    check(scn, '其余 9 张卡片正常', dom.exampleCards === 10 && broken === 1, `broken=${broken}`);
    check(scn, '坏图保留 alt 文本', await page.$eval('.example-figure img[src*="a05"]', (i) => i.alt.length > 0));
    await page.close();
    report.scenarios.push(scn);
  }

  return report;
}
