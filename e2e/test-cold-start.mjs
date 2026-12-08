// 测试 1：冷启动资源与主线程对照。
// 场景：窄屏冷开(420px) / 宽屏冷开(1100px) × 新模式 index / 旧模式 legacy
import { BASE, NARROW, WIDE, launchBrowser, instrumentedPage, getCounters, mainThreadProfile, resourceTiming, classify, urlsOf, getMarks, domCounts } from './chrome-helpers.mjs';

async function coldStart(browser, file, vp, { openDrawer = false } = {}) {
  const { page, client, requests } = await instrumentedPage(browser);
  await page.setViewport(vp);
  await page.goto(`${BASE}/${file}`, { waitUntil: 'networkidle0' });
  if (openDrawer) {
    await page.click('#open-examples');
    await page.waitForSelector('.example-card', { timeout: 8000 });
    await page.waitForNetworkIdle({ idleTime: 500 });
  }
  const counters = await getCounters(client);
  const profile = await mainThreadProfile(page);
  const timing = await resourceTiming(page);
  const marks = await getMarks(page);
  const dom = await domCounts(page);
  await page.close();
  const c = classify(requests);
  return {
    file, vp: vp.width, openDrawer,
    requests: urlsOf(requests),
    counts: { scripts: c.scripts.length, images: c.images.length, fetch: c.fetch.length, total: requests.length },
    exampleRequests: c.examplesRelated.map((r) => r.url.replace(BASE, '')),
    exampleImages: c.exampleImages.length,
    bytes: { total: c.totalBytes, exampleShare: c.exampleBytes },
    mainThread: profile,
    resourceTiming: {
      scriptMs: +timing.totals.scripts.toFixed(2),
      fetchMs: +timing.totals.fetch.toFixed(2),
      imageMs: +timing.totals.images.toFixed(2),
    },
    marks, dom,
    domNodes: counters.domNodes,
    jsHeap: counters.jsHeapUsed,
  };
}

export async function runColdStart(browser) {
  const results = [];
  // 窄屏：新模式冷开（不打开抽屉）vs 旧模式冷开
  results.push(await coldStart(browser, 'index.html', NARROW));
  results.push(await coldStart(browser, 'legacy.html', NARROW));
  // 窄屏：新模式用户点开抽屉后
  results.push(await coldStart(browser, 'index.html', NARROW, { openDrawer: true }));
  // 宽屏冷开：两模式都应直接呈现两区
  results.push(await coldStart(browser, 'index.html', WIDE));
  results.push(await coldStart(browser, 'legacy.html', WIDE));
  return results;
}
