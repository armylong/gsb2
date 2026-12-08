// 测试 2：窄↔宽反复跨断点。
// 断言：筛选条件延续、例图滚动位置延续、两个面板各只有一份实例、
// examples.js / annotations.json / 每张图片全程只请求一次。
import { BASE, NARROW, WIDE, launchBrowser, instrumentedPage, domCounts, urlsOf, setViewport } from './chrome-helpers.mjs';

export async function runCrossBreakpoint(browser) {
  const report = { steps: [], assertions: [] };
  const check = (name, pass, detail = '') => report.assertions.push({ name, pass, detail });

  const { page, requests } = await instrumentedPage(browser);
  await page.setViewport(NARROW);
  await page.goto(`${BASE}/index.html`, { waitUntil: 'networkidle0' });

  // 窄屏冷开：分级区可用，例图完全不存在
  let dom = await domCounts(page);
  report.steps.push({ step: '窄屏冷开', dom });
  check('窄屏冷开分级区已挂载', dom.sizingPanels === 1 && dom.filterChips === 6);
  check('窄屏冷开例图区未构建', dom.examplesPanels === 0 && dom.exampleImgs === 0);
  check('窄屏冷开零例图相关请求',
    !requests.some((r) => /examples\.js|annotations\.json|\/images\//.test(r.url)),
    urlsOf(requests).join(', '));

  // 选一个筛选等级
  await page.click('.filter-chip[data-grade="2A"]');
  await new Promise((r) => setTimeout(r, 100));
  dom = await domCounts(page);
  check('窄屏筛选写入共享 store', dom.store.filter === '2A');

  // 打开抽屉，等待例图
  await page.click('#open-examples');
  await page.waitForSelector('.example-card', { timeout: 8000 });
  await page.waitForNetworkIdle({ idleTime: 500 });
  dom = await domCounts(page);
  report.steps.push({ step: '窄屏打开抽屉', dom });
  check('抽屉打开后例图构建', dom.examplesPanels === 1 && dom.drawerOpen === true);
  check('例图只显示筛选后的 2A 卡片', dom.exampleCards === 2, `cards=${dom.exampleCards}`);

  // 窄 -> 宽：先在 2A 筛选下验证状态延续（卡片少，断言明确）
  await setViewport(page, WIDE);
  dom = await domCounts(page);
  report.steps.push({ step: '调宽后（2A 筛选）', dom });
  check('宽屏两区并列且各一份实例',
    dom.sizingPanels === 1 && dom.examplesPanels === 1 &&
    dom.sizingInWide === 1 && dom.examplesInWide === 1);
  check('宽屏筛选状态延续', dom.store.filter === '2A');
  const cardsWide = await page.$$eval('.example-card', (n) => n.length);
  check('宽屏例图仍按 2A 筛选', cardsWide === 2, `cards=${cardsWide}`);

  // 宽 -> 窄
  await setViewport(page, NARROW);
  dom = await domCounts(page);
  report.steps.push({ step: '再调窄（2A 筛选）', dom });
  check('调窄后仍是各一份实例',
    dom.sizingPanels === 1 && dom.examplesPanels === 1 && dom.examplesInDrawer === 1);
  check('调窄筛选仍为 2A', dom.store.filter === '2A');

  // 切回"全部"：10 张卡片在窄/宽布局下都会溢出，可稳定验证滚动与全量去重
  await page.click('.filter-chip[data-grade="全部"]');
  await page.waitForFunction(() => document.querySelectorAll('.example-card').length === 10);
  await page.waitForNetworkIdle({ idleTime: 500 });

  // 记录滚动位置（滚动区在面板内部，reparent 后应原样保留）
  const scroll1 = await page.evaluate(() => {
    const el = document.querySelector('.examples-panel .panel-scroll');
    el.scrollTop = 120;
    return el.scrollTop;
  });

  // 再窄 -> 宽 -> 窄 -> 宽，制造多次跨断点
  await setViewport(page, WIDE);
  await setViewport(page, NARROW);
  await setViewport(page, WIDE);
  dom = await domCounts(page);
  report.steps.push({ step: '三次跨断点后（全部）', dom });
  check('三次跨断点后仍各只有一份实例',
    dom.sizingPanels === 1 && dom.examplesPanels === 1 && dom.examplesInWide === 1);
  check('跨断点后筛选仍为全部', dom.store.filter === '全部' && dom.exampleCards === 10);
  const scroll2 = await page.evaluate(() => document.querySelector('.examples-panel .panel-scroll').scrollTop);
  check('例图滚动位置延续', scroll2 === scroll1, `${scroll1} -> ${scroll2}`);

  // 全程请求去重（按去除查询串后的 URL 统计；retry/delay 只影响 examples.js）
  const countUrl = (re) => requests.filter((r) => re.test(r.url)).length;
  const uniqueUrl = (re) => new Set(requests.filter((r) => re.test(r.url)).map((r) => r.url)).size;
  const nExamplesJs = uniqueUrl(/\/js\/examples\.js/);
  const nJson = uniqueUrl(/annotations\.json/);
  const imgTotal = countUrl(/\/images\/apple-.*\.svg/);
  const nImgs = uniqueUrl(/\/images\/apple-.*\.svg/);
  check('examples.js 全程仅请求一次', nExamplesJs === 1, `unique=${nExamplesJs}`);
  check('annotations.json 全程仅请求一次', nJson === 1, `unique=${nJson}`);
  check('10 张例图各请求一次且零重复', nImgs === 10 && imgTotal === 10,
    `unique=${nImgs}, total=${imgTotal}`);

  // 节点身份探针：记录当前例图节点引用，再跨两次断点比较引用
  await page.evaluate(() => { window.__demo._probe = window.__demo.getExamplesNode(); });
  await setViewport(page, NARROW);
  await setViewport(page, WIDE);
  const sameNode = await page.evaluate(() => window.__demo.getExamplesNode() === window.__demo._probe);
  check('跨断点前后是同一个例图 DOM 节点', sameNode === true);

  await page.close();
  report.allRequests = urlsOf(requests);
  return report;
}
