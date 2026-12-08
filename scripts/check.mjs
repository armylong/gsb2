/*
 * check.mjs —— 真实浏览器按需资源检查器
 *
 * 对三个本地发布目标执行 Playwright(Chromium) 场景：
 *   good-root   好版本 · 根目录挂载        http://127.0.0.1:8788/
 *   good-sub    好版本 · 一层子目录挂载     http://127.0.0.1:8789/flora/
 *   broken-sub  故意损坏样例 · 档案子目录   http://127.0.0.1:8790/archive/flora/
 *
 * 每个目标独立浏览器上下文；全程记录请求（完整 URL / 功能归属 / 状态 /
 * 前缀是否正确），执行首次访问、分类深链接刷新、图解与测量交互、
 * 独立深链接刷新与浏览器返回、跨分类导航。结果交给 report.mjs 落盘。
 *
 * 单独运行：npm run check （要求三个服务已由 npm run verify 或 serve:* 启动）
 */

import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeReports } from './report.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPORT_DIR = path.join(ROOT, 'reports');
export const SHOT_DIR = path.join(REPORT_DIR, 'shots');

export const DEFAULT_TARGETS = [
  {
    id: 'good-root',
    label: '好版本（办公室根目录部署）',
    kind: 'good',
    origin: 'http://127.0.0.1:8788',
    base: '/',
    homeUrl: 'http://127.0.0.1:8788/'
  },
  {
    id: 'good-sub',
    label: '好版本（档案网站一层子目录部署）',
    kind: 'good',
    origin: 'http://127.0.0.1:8789',
    base: '/flora/',
    homeUrl: 'http://127.0.0.1:8789/flora/'
  },
  {
    id: 'broken-sub',
    label: '故意损坏的发布样例（档案子目录，懒加载路径错误）',
    kind: 'broken',
    origin: 'http://127.0.0.1:8790',
    base: '/archive/flora/',
    homeUrl: 'http://127.0.0.1:8790/archive/flora/'
  }
];

/* ---------------- 资源 → 功能归属规则 ---------------- */

const ATTR_RULES = [
  { re: /\/assets\/js\/diagram-page\.js$/, feature: '图解功能', role: '例图独立页入口脚本' },
  { re: /\/assets\/js\/measure-page\.js$/, feature: '测量工具', role: '测量独立页入口脚本' },
  { re: /\/assets\/js\/diagram\.js$/, feature: '图解功能', role: '按需脚本 diagram.js（动态 import）' },
  { re: /\/assets\/js\/measure\.js$/, feature: '测量工具', role: '按需脚本 measure.js（动态 import）' },
  { re: /\/assets\/js\/diagram-render\.js$/, feature: '图解/测量共享', role: '形态绘图 chunk diagram-render.js' },
  { re: /\/assets\/js\/app\.js$/, feature: '站点框架', role: '导航与按需加载器 app.js（首屏）' },
  { re: /\/assets\/js\/base\.js$/, feature: '站点框架', role: '基路径运行时 base.js' },
  { re: /\/assets\/css\/diagram-art\.css$/, feature: '图解/测量共享', role: '共享形态绘图样式 diagram-art.css（两个按需功能都加载）' },
  { re: /\/assets\/css\/diagram\.css$/, feature: '图解功能', role: '按需样式 diagram.css' },
  { re: /\/assets\/css\/tool\.css$/, feature: '测量工具', role: '按需样式 tool.css' },
  { re: /\/assets\/css\/base\.css$/, feature: '站点框架', role: '基础样式 base.css（首屏）' },
  { re: /\/assets\/data\/diagrams\.json$/, feature: '图解功能', role: '辅助数据 diagrams.json（标注坐标）' },
  { re: /\/assets\/data\/measure-presets\.json$/, feature: '测量工具', role: '辅助数据 measure-presets.json（比例尺）' },
  { re: /\/assets\/data\/flora\.json$/, feature: '植物志数据', role: '目录数据 flora.json' },
  { re: /\/assets\/img\/[^/]+\.svg$/, feature: '植物例图', role: '分类/标本 SVG 插图' }
];

export function attributeUrl(url) {
  let pathname = url;
  try {
    pathname = new URL(url).pathname;
  } catch {
    /* data: 等非 http URL */
  }
  for (const rule of ATTR_RULES) {
    if (rule.re.test(pathname)) return { feature: rule.feature, role: rule.role };
  }
  if (/\.html?$/.test(pathname) || pathname.endsWith('/')) {
    return { feature: '页面导航', role: 'HTML 文档 / 深链接' };
  }
  if (pathname === '/favicon.ico') return { feature: '站点框架', role: 'favicon' };
  return { feature: '其他资源', role: pathname.split('/').pop() || 'unknown' };
}

const RESOURCE_CHECKS = [
  { id: 'base-css', label: '基础样式 assets/css/base.css（首屏）', re: /\/assets\/css\/base\.css$/ },
  { id: 'app-js', label: '全站脚本 assets/js/app.js（首屏）', re: /\/assets\/js\/app\.js$/ },
  { id: 'base-js', label: '基路径运行时 assets/js/base.js', re: /\/assets\/js\/base\.js$/ },
  { id: 'diagram-js', label: '图解按需脚本 assets/js/diagram.js', re: /\/assets\/js\/diagram\.js$/ },
  { id: 'diagram-render-js', label: '共享绘图 chunk assets/js/diagram-render.js', re: /\/assets\/js\/diagram-render\.js$/ },
  { id: 'diagram-css', label: '图解按需样式 assets/css/diagram.css', re: /\/assets\/css\/diagram\.css$/ },
  { id: 'diagram-art-css', label: '共享绘图样式 assets/css/diagram-art.css（图解与测量共用）', re: /\/assets\/css\/diagram-art\.css$/ },
  { id: 'diagrams-json', label: '图解辅助数据 assets/data/diagrams.json', re: /\/assets\/data\/diagrams\.json$/ },
  { id: 'diagram-page-js', label: '例图独立深链接入口 diagram-page.js', re: /\/assets\/js\/diagram-page\.js$/ },
  { id: 'measure-js', label: '测量按需脚本 assets/js/measure.js', re: /\/assets\/js\/measure\.js$/ },
  { id: 'tool-css', label: '测量按需样式 assets/css/tool.css', re: /\/assets\/css\/tool\.css$/ },
  { id: 'measure-presets-json', label: '测量辅助数据 measure-presets.json', re: /\/assets\/data\/measure-presets\.json$/ },
  { id: 'measure-page-js', label: '测量独立深链接入口 measure-page.js', re: /\/assets\/js\/measure-page\.js$/ },
  { id: 'flora-json', label: '目录辅助数据 assets/data/flora.json', re: /\/assets\/data\/flora\.json$/ }
];

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function applyRowVerdict(row, target) {
  let origin = '';
  try {
    origin = new URL(row.url).origin;
  } catch {
    /* data: 等非 http URL */
  }
  row.prefixOk = origin === target.origin ? row.pathname.startsWith(target.base) : true;
  row.statusOk = row.status === null ? false : row.status < 400;
  row.pass = row.statusOk && row.prefixOk;
}

/**
 * 场景/目标级是否算通过：除严格判定外，容忍浏览器对同一 URL 重复子资源
 * （典型：分类页头部与多个标本缩略图引用同一张 SVG）做请求合并时产生的
 * net::ERR_ABORTED 取消——只要同一目标内该 URL 另有 2xx 且前缀正确的记录，
 * 就说明资源真实可达。真正的 404 / 前缀错误不会被此规则放过。
 */
function rowEffectiveOk(row, allRows) {
  if (row.pass) return true;
  const benignAbort =
    (row.failureText === 'net::ERR_ABORTED' ||
      (row.status === null && row.failureText === 'net::ERR_ABORTED')) &&
    allRows.some(
      (o) =>
        o !== row &&
        o.url === row.url &&
        o.status != null &&
        o.status < 400 &&
        o.prefixOk
    );
  return benignAbort;
}

function attachRecorder(page, target) {
  const rec = { rows: [], lazyLogs: [], consoleErrors: [], pageErrors: [], activeScenario: '' };
  const reqToRow = new Map();

  page.on('request', (req) => {
    const url = req.url();
    let pathname = url;
    try { pathname = new URL(url).pathname; } catch { /* noop */ }
    const attr = attributeUrl(url);
    const row = {
      seq: rec.rows.length + 1,
      scenario: rec.activeScenario,
      method: req.method(),
      url,
      pathname,
      resourceType: req.resourceType(),
      feature: attr.feature,
      role: attr.role,
      status: null,
      fromCache: false,
      failureText: null,
      probed: false
    };
    applyRowVerdict(row, target);
    rec.rows.push(row);
    reqToRow.set(req, row);
  });

  page.on('response', (res) => {
    const row = reqToRow.get(res.request());
    if (row) {
      row.status = res.status();
      try { row.fromCache = !!res.fromCache(); } catch { /* noop */ }
      applyRowVerdict(row, target);
    }
  });

  page.on('requestfailed', (req) => {
    const row = reqToRow.get(req);
    if (row) {
      row.failureText = req.failure()?.errorText || 'requestfailed';
      applyRowVerdict(row, target);
    }
  });

  page.on('console', (msg) => {
    const text = msg.text();
    if (text.includes('[flora:lazy]')) rec.lazyLogs.push({ scenario: rec.activeScenario, text });
    if (msg.type() === 'error') rec.consoleErrors.push({ scenario: rec.activeScenario, text });
  });

  page.on('pageerror', (err) => {
    rec.pageErrors.push({ scenario: rec.activeScenario, text: err.message || String(err) });
  });

  return rec;
}

async function probeUrl(page, rec, url) {
  const status = await page.evaluate(async (u) => {
    try {
      const r = await fetch(u, { cache: 'no-store' });
      return r.status;
    } catch (e) {
      return `fetch-error: ${e.message}`;
    }
  }, url);
  // 标记检查器探活产生的记录
  for (const row of rec.rows) {
    if (row.url === url && row.scenario === rec.activeScenario) row.probed = true;
  }
  return status;
}

/* ---------------- 单个目标的场景 ---------------- */

async function runTarget(browser, target) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const context = await browser.newContext({
    viewport: { width: 1360, height: 900 },
    locale: 'zh-CN',
    ignoreHTTPSErrors: true
  });
  const page = await context.newPage();
  const rec = attachRecorder(page, target);

  const result = {
    id: target.id,
    label: target.label,
    kind: target.kind,
    origin: target.origin,
    base: target.base,
    homeUrl: target.homeUrl,
    scenarios: [],
    rows: rec.rows, // 同一数组引用，结束时补判定字段
    lazyLogs: rec.lazyLogs,
    consoleErrors: rec.consoleErrors,
    pageErrors: rec.pageErrors,
    diagnosis: [],
    resourceChecks: [],
    verdict: 'pass',
    fatalError: null
  };

  const categoryUrl = (slug) => `${target.origin}${target.base}categories/${slug}/`;
  const featureUrl = (slug, feature, spec) =>
    `${target.origin}${target.base}categories/${slug}/${feature}.html?spec=${encodeURIComponent(spec)}`;

  async function runScenario(id, title, expect, fn) {
    rec.activeScenario = id;
    const sr = { id, title, expect, status: 'pass', assertions: [], screenshot: null, error: null };
    result.scenarios.push(sr);
    const assert = (name, cond, detail = '') => {
      sr.assertions.push({ name, pass: Boolean(cond), detail: detail == null ? '' : String(detail).slice(0, 600) });
      if (!cond) sr.status = 'fail';
    };
    const shot = async (name) => {
      const file = `${target.id}-${id}-${name}.png`;
      try {
        await page.screenshot({ path: path.join(SHOT_DIR, file), fullPage: false });
        sr.screenshot = `shots/${file}`;
      } catch (e) {
        sr.assertions.push({ name: `截图 ${name}`, pass: false, detail: e.message });
      }
    };
    try {
      await fn({ page, target, rec, sr, assert, shot, probe: (u) => probeUrl(page, rec, u) });
      if (sr.status === 'pass' && expect === 'diagnose-broken') sr.status = 'diagnosed';
    } catch (e) {
      sr.status = 'fail';
      sr.error = e?.stack ? String(e.stack).slice(0, 1200) : String(e);
    }
    return sr;
  }

  const closeOverlayIfOpen = async () => {
    const close = page.locator('[data-feature-overlay] [data-feature-close]');
    if (await close.count()) {
      await close.first().click().catch(() => {});
      await page.waitForSelector('[data-feature-overlay]', { state: 'detached', timeout: 5000 }).catch(() => {});
    }
  };

  try {
    if (target.kind === 'good') {
      /* ---- G1 首次访问首页 ---- */
      await runScenario('G1-home-first-visit', '首次访问首页（根/子挂载）', 'good', async ({ page, target, assert, shot }) => {
        await page.goto(target.homeUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForSelector('.cat-card', { timeout: 10000 });
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        const title = await page.title();
        const cards = await page.locator('a.cat-card').count();
        const navCount = await page.locator('.site-nav a[data-nav]').count();
        const baseBadge = await page.locator('.hero .chip code').first().textContent().catch(() => '');
        assert('页面标题包含「秦岭植物志」', title.includes('秦岭植物志'), title);
        assert('首页渲染 4 张分类卡片', cards === 4, `cards=${cards}`);
        assert('导航含首页 + 4 分类共 5 个深链接', navCount === 5, `nav=${navCount}`);
        assert('首页构建基线徽章与目标挂载前缀一致', (baseBadge || '').trim() === target.base, `badge=${JSON.stringify(baseBadge)} expected=${target.base}`);
        await shot('home');
      });

      /* ---- G2 分类深链接直达 + 刷新 ---- */
      await runScenario('G2-category-deeplink-refresh', '分类深链接直达并直接刷新', 'good', async ({ page, target, assert, shot }) => {
        const url = categoryUrl('fern');
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForSelector('.specimen-row', { timeout: 10000 });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('.specimen-row', { timeout: 10000 });
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        const heading = await page.locator('.cat-header h1').first().textContent();
        const rows = await page.locator('.specimen-row').count();
        const active = await page.locator('.site-nav a[data-nav="fern"][aria-current="page"]').count();
        assert('深链接 URL 保持为分类目录地址', page.url() === url, `page.url=${page.url()}`);
        assert('分类页标题为「蕨类植物门」', (heading || '').includes('蕨类'), heading);
        assert('分类下有 3 个标本行', rows === 3, `rows=${rows}`);
        assert('导航高亮当前分类 fern', active === 1, `active=${active}`);
        await shot('category-fern');
      });

      /* ---- G3 图解按需加载 + 交互 ---- */
      await runScenario('G3-diagram-on-demand', '点击「查看图解」：按需脚本/样式/数据加载与标注交互', 'good', async ({ page, target, rec, assert, shot }) => {
        const sid = 'G3-diagram-on-demand';
        await page.click('[data-action="open-diagram"][data-spec="fern-01"]');
        await page.waitForSelector('.feature-overlay [data-diagram-root][data-ready="true"]', { timeout: 15000 });
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});

        const annoGroups = await page.locator('[data-diagram-root] .anno-group').count();
        const annoLabels = await page.locator('[data-diagram-root] .anno-label').count();
        assert('图解 SVG 渲染出 3 组标注', annoGroups === 3 && annoLabels === 3, `groups=${annoGroups} labels=${annoLabels}`);

        const sceneRows = rec.rows.filter((r) => r.scenario === sid);
        const mustHave = [
          { re: /\/assets\/js\/diagram\.js$/, name: 'diagram.js 按需脚本' },
          { re: /\/assets\/css\/diagram-art\.css$/, name: 'diagram-art.css 共享绘图样式' },
          { re: /\/assets\/css\/diagram\.css$/, name: 'diagram.css 按需样式' },
          { re: /\/assets\/data\/diagrams\.json$/, name: 'diagrams.json 辅助数据' },
          { re: /\/assets\/data\/flora\.json$/, name: 'flora.json 目录数据' }
        ];
        for (const m of mustHave) {
          const hit = sceneRows.find((r) => m.re.test(r.pathname));
          assert(`${m.name} 请求成功且前缀正确`, Boolean(hit && hit.pass), hit ? `${hit.url} → ${hit.status}` : '未捕获到请求');
        }
        const bad = sceneRows.filter((r) => !rowEffectiveOk(r, rec.rows));
        assert('本场景所有请求均通过（无 404/前缀错误）', bad.length === 0, bad.map((r) => `${r.url}:${r.status}`).join('; '));

        // 交互 1：隐藏/显示标注
        const toggle = page.locator('[data-diagram-toggle]');
        await toggle.click();
        const labelsOff = await page.locator('svg.diagram-svg').evaluate((el) => el.classList.contains('labels-off'));
        const toggleText = await toggle.textContent();
        assert('点击「隐藏标注」后 SVG 进入 labels-off 状态', labelsOff && toggleText.includes('显示标注'), `labelsOff=${labelsOff} text=${toggleText}`);
        await toggle.click();

        // 交互 2：标注列表高亮图上锚点
        await page.click('[data-anno-focus="a2"]');
        const highlighted = await page.locator('.anno-group[data-anno-id="a2"].is-highlight').count();
        assert('点击标注列表项高亮对应图上标注组', highlighted === 1, `highlighted=${highlighted}`);

        await shot('diagram-open');
        await closeOverlayIfOpen();
      });

      /* ---- G4 例图独立深链接 + 刷新 + 返回 ---- */
      await runScenario('G4-diagram-standalone-refresh', '例图独立页深链接直达/刷新与浏览器返回', 'good', async ({ page, target, rec, assert, shot }) => {
        const sid = 'G4-diagram-standalone-refresh';
        const url = featureUrl('fern', 'diagram', 'fern-01');
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForSelector('#diagram-slot [data-diagram-root][data-ready="true"]', { timeout: 15000 });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#diagram-slot [data-diagram-root][data-ready="true"]', { timeout: 15000 });
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});

        const errors = await page.locator('[data-feature-error]').count();
        const annos = await page.locator('#diagram-slot .anno-group').count();
        assert('刷新独立深链接后图解仍然渲染（无错误面板）', errors === 0 && annos === 3, `errors=${errors} annos=${annos}`);
        const sceneRows = rec.rows.filter((r) => r.scenario === sid);
        for (const [re, name] of [
          [/\/assets\/js\/diagram-page\.js$/, '独立页入口 diagram-page.js'],
          [/\/assets\/js\/base\.js$/, 'base.js 相对导入'],
          [/\/assets\/js\/diagram\.js$/, '动态加载 diagram.js'],
          [/\/assets\/css\/diagram\.css$/, 'diagram.css'],
          [/\/assets\/data\/diagrams\.json$/, 'diagrams.json']
        ]) {
          const hit = sceneRows.find((r) => re.test(r.pathname));
          assert(`${name} 在深链接刷新时正确找到`, Boolean(hit && hit.pass), hit ? `${hit.url} → ${hit.status}` : '未捕获');
        }
        await shot('diagram-standalone');

        // 页内返回链接 → 分类页
        await page.locator('a.back-link').first().click();
        await page.waitForURL(new RegExp(`^${escapeRegExp(categoryUrl('fern'))}$`), { timeout: 10000 });
        await page.waitForSelector('.cat-header h1', { timeout: 10000 });
        assert('独立页「返回分类」链接回到蕨类分类页', (await page.locator('.cat-header h1').textContent()).includes('蕨类'));

        // 浏览器后退 → 独立页（bfcache 或重新加载都应可用）
        await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
        await page.waitForSelector('#diagram-slot [data-diagram-root][data-ready="true"]', { timeout: 15000 });
        assert('浏览器后退后例图独立页仍可用', await page.locator('#diagram-slot [data-diagram-root][data-ready="true"]').count() === 1);
      });

      /* ---- G5 测量工具按需 + 真实鼠标测距 ---- */
      await runScenario('G5-measure-on-demand', '测量工具按需加载、真实点击两点测距与比例尺切换', 'good', async ({ page, target, rec, assert, shot }) => {
        const sid = 'G5-measure-on-demand';
        await page.goto(categoryUrl('fern'), { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('.specimen-row', { timeout: 10000 });
        await page.click('[data-action="open-measure"][data-spec="fern-01"]');
        await page.waitForSelector('.feature-overlay [data-measure-root][data-ready="true"]', { timeout: 15000 });
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});

        const options = await page.locator('[data-measure-preset] option').count();
        assert('比例尺预设来自 measure-presets.json（3 个选项）', options === 3, `options=${options}`);
        const sceneRows = rec.rows.filter((r) => r.scenario === sid);
        for (const m of [
          { re: /\/assets\/js\/measure\.js$/, name: 'measure.js 按需脚本' },
          { re: /\/assets\/js\/diagram-render\.js$/, name: 'diagram-render.js 共享 chunk' },
          { re: /\/assets\/css\/diagram-art\.css$/, name: 'diagram-art.css 共享绘图样式' },
          { re: /\/assets\/css\/tool\.css$/, name: 'tool.css 按需样式' },
          { re: /\/assets\/data\/measure-presets\.json$/, name: 'measure-presets.json 辅助数据' }
        ]) {
          const hit = sceneRows.find((r) => m.re.test(r.pathname));
          assert(`${m.name} 请求成功且前缀正确`, Boolean(hit && hit.pass), hit ? `${hit.url} → ${hit.status}` : '未捕获');
        }
        const bad = sceneRows.filter((r) => !rowEffectiveOk(r, rec.rows));
        assert('测量场景所有请求均通过', bad.length === 0, bad.map((r) => `${r.url}:${r.status}`).join('; '));

        // 真实鼠标在 SVG 上点击两个端点（约 1/3 与 2/3 宽度、垂直居中）
        const svg = page.locator('svg.measure-svg');
        await svg.scrollIntoViewIfNeeded();
        const box = await svg.boundingBox();
        assert('测量底图 SVG 有可见尺寸', Boolean(box && box.width > 200), JSON.stringify(box));
        await page.mouse.click(box.x + box.width * 0.3333, box.y + box.height * 0.5);
        await page.waitForTimeout(150);
        await page.mouse.click(box.x + box.width * 0.6667, box.y + box.height * 0.5);
        await page.waitForFunction(
          () => /cm$/.test(document.querySelector('[data-measure-result]')?.textContent || ''),
          null,
          { timeout: 10000 }
        );
        const cm1 = Number(await page.locator('[data-measure-root]').getAttribute('data-measure-cm'));
        const lineCount = await page.locator('svg.measure-svg .m-line').count();
        const tagText = await page.locator('svg.measure-svg .m-distance-tag').textContent();
        assert('两点测距结果约为 2.00 cm（默认 100 单位/cm，图上距离≈200 单位）', cm1 > 1.7 && cm1 < 2.3, `cm=${cm1}`);
        assert('SVG 上绘制了测量线与长度标签', lineCount === 1 && /cm/.test(tagText || ''), `lines=${lineCount} tag=${tagText}`);
        await shot('measure-result');

        // 切换比例尺 → 同一两点重算（60 单位/cm → ≈3.33 cm）
        await page.selectOption('[data-measure-preset]', 'leaf-closeup');
        await page.waitForFunction(
          () => {
            const v = Number(document.querySelector('[data-measure-root]')?.dataset.measureCm);
            return Number.isFinite(v) && v > 3.0 && v < 3.7;
          },
          null,
          { timeout: 10000 }
        );
        const cm2 = Number(await page.locator('[data-measure-root]').getAttribute('data-measure-cm'));
        assert('切换「叶片特写比例」后读数重算为约 3.33 cm', cm2 > 3.0 && cm2 < 3.7, `cm=${cm2}`);

        // 清除
        await page.click('[data-measure-clear]');
        await page.waitForTimeout(200);
        const resultText = await page.locator('[data-measure-result]').textContent();
        const linesAfterClear = await page.locator('svg.measure-svg .m-line').count();
        assert('清除测量后结果复位、测量线移除', (resultText || '').trim() === '—' && linesAfterClear === 0, `result=${resultText} lines=${linesAfterClear}`);
        await closeOverlayIfOpen();
      });

      /* ---- G6 测量独立深链接 + 刷新 ---- */
      await runScenario('G6-measure-standalone-refresh', '测量工具独立页深链接直达/刷新', 'good', async ({ page, target, rec, assert, shot }) => {
        const sid = 'G6-measure-standalone-refresh';
        const url = featureUrl('fern', 'measure', 'fern-01');
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForSelector('#measure-slot [data-measure-root][data-ready="true"]', { timeout: 15000 });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#measure-slot [data-measure-root][data-ready="true"]', { timeout: 15000 });
        const errors = await page.locator('[data-feature-error]').count();
        const options = await page.locator('[data-measure-preset] option').count();
        assert('刷新测量独立深链接后工具就绪且无错误', errors === 0 && options === 3, `errors=${errors} options=${options}`);
        const sceneRows = rec.rows.filter((r) => r.scenario === sid);
        for (const [re, name] of [
          [/\/assets\/js\/measure-page\.js$/, 'measure-page.js'],
          [/\/assets\/js\/measure\.js$/, 'measure.js'],
          [/\/assets\/css\/tool\.css$/, 'tool.css'],
          [/\/assets\/data\/measure-presets\.json$/, 'measure-presets.json']
        ]) {
          const hit = sceneRows.find((r) => re.test(r.pathname));
          assert(`${name} 在测量深链接刷新时正确找到`, Boolean(hit && hit.pass), hit ? `${hit.url} → ${hit.status}` : '未捕获');
        }
        await shot('measure-standalone');
        await page.locator('a.back-link').first().click();
        await page.waitForURL(new RegExp(`^${escapeRegExp(categoryUrl('fern'))}$`), { timeout: 10000 });
      });

      /* ---- G7 跨分类导航 + 另一分类图解 + 首页/后退 ---- */
      await runScenario('G7-cross-category-navigation', '跨分类导航、兰科/苔藓深链接与浏览器返回', 'good', async ({ page, target, assert, shot }) => {
        await page.click('.site-nav a[data-nav="moss"]');
        await page.waitForURL(new RegExp(`^${escapeRegExp(categoryUrl('moss'))}$`), { timeout: 10000 });
        await page.waitForSelector('.cat-header h1', { timeout: 10000 });
        const mossHeading = await page.locator('.cat-header h1').textContent();
        const mossRows = await page.locator('.specimen-row').count();
        assert('导航到苔藓分类深链接', (mossHeading || '').includes('苔藓') && mossRows === 3, `${mossHeading} rows=${mossRows}`);

        await page.click('[data-action="open-diagram"][data-spec="moss-01"]');
        await page.waitForSelector('.feature-overlay [data-diagram-root][data-ready="true"]', { timeout: 15000 });
        const diagTitle = await page.locator('[data-diagram-root] .diagram-caption span').first().textContent();
        assert('苔藓标本图解按 spec=moss-01 取到对应数据（葫芦藓）', (diagTitle || '').includes('葫芦藓'), diagTitle);
        await shot('moss-diagram');
        await closeOverlayIfOpen();

        await page.click('.brand');
        await page.waitForURL(new RegExp(`^${escapeRegExp(target.homeUrl)}$`), { timeout: 10000 });
        await page.waitForSelector('a.cat-card', { timeout: 10000 });
        assert('点击品牌回到首页', page.url() === target.homeUrl, page.url());

        await page.click('a.cat-card[href$="/categories/orchid/"]');
        await page.waitForURL(new RegExp(`^${escapeRegExp(categoryUrl('orchid'))}$`), { timeout: 10000 });
        await page.waitForSelector('.cat-header h1', { timeout: 10000 });
        assert('首页卡片进入兰科分类深链接', (await page.locator('.cat-header h1').textContent()).includes('兰科'));

        await page.goBack({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('a.cat-card', { timeout: 10000 });
        assert('浏览器后退回到首页且卡片可用', await page.locator('a.cat-card').count() === 4);
      });
    } else {
      /* ---- 损坏样例：B1/B2 首屏与深链接正常 ---- */
      await runScenario('B1-broken-home-ok', '损坏样例首页首访（首屏资源应全部位于正确前缀）', 'good', async ({ page, target, assert, shot }) => {
        await page.goto(target.homeUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForSelector('.cat-card', { timeout: 10000 });
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        assert('损坏样例首页仍正常渲染 4 卡片（复现“首页看起来正常”）', await page.locator('a.cat-card').count() === 4);
        const badge = (await page.locator('.hero .chip code').first().textContent().catch(() => '')) || '';
        assert('首页基线徽章为 /archive/flora/', badge.trim() === target.base, `badge=${badge}`);
        const bad = rec.rows.filter((r) => r.scenario === 'B1-broken-home-ok' && !rowEffectiveOk(r, rec.rows));
        assert('首页场景无错误前缀请求', bad.length === 0, bad.map((r) => r.url).join('; '));
        await shot('broken-home');
      });

      await runScenario('B2-broken-category-deeplink-ok', '损坏样例分类深链接直达/刷新（导航本身正常）', 'good', async ({ page, target, assert, shot }) => {
        const url = categoryUrl('fern');
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForSelector('.specimen-row', { timeout: 10000 });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('.specimen-row', { timeout: 10000 });
        assert('分类深链接刷新后 3 个标本行正常', await page.locator('.specimen-row').count() === 3);
        const bad = rec.rows.filter((r) => r.scenario === 'B2-broken-category-deeplink-ok' && !rowEffectiveOk(r, rec.rows));
        assert('分类页首屏请求全部带正确前缀', bad.length === 0, bad.map((r) => `${r.url}:${r.status}`).join('; '));
        await shot('broken-category');
      });

      /* ---- B3 图解按钮 → 错误路径 404 被精确定位 ---- */
      await runScenario('B3-broken-diagram-wrong-path', '损坏样例点击图解：定位错误访问路径与 404 包请求', 'diagnose-broken', async ({ page, target, rec, assert, shot, probe }) => {
        const sid = 'B3-broken-diagram-wrong-path';
        const entryUrl = categoryUrl('fern');
        await page.click('[data-action="open-diagram"][data-spec="fern-01"]');
        await page.waitForSelector('[data-feature-error]', { timeout: 15000 });

        const errPath = (await page.locator('[data-feature-error] [data-error-url]').getAttribute('data-error-url')) || '';
        const attemptedFullUrl = new URL(errPath, target.origin).href;
        const wrongRow = rec.rows.find((r) => r.scenario === sid && r.url === attemptedFullUrl);
        const expectedFullUrl = `${target.origin}${target.base}assets/js/diagram.js`;
        const probeStatus = await probe(expectedFullUrl);

        assert('错误面板展示了实际尝试的根绝对路径 /assets/js/diagram.js', errPath === '/assets/js/diagram.js', `errPath=${errPath}`);
        assert('捕获到对错误完整地址的请求', Boolean(wrongRow), attemptedFullUrl);
        assert('错误请求返回 404', wrongRow?.status === 404, `status=${wrongRow?.status}`);
        assert('错误请求 URL 缺少挂载前缀（prefixOk=false）', wrongRow?.prefixOk === false, `${wrongRow?.url} prefixOk=${wrongRow?.prefixOk}`);
        assert('正确前缀地址对照探活返回 200（证明文件存在、只是路径拼错）', probeStatus === 200, `probe=${probeStatus} ${expectedFullUrl}`);

        const lazyEvidence = rec.lazyLogs.filter((l) => l.scenario === sid).map((l) => l.text);
        result.diagnosis.push({
          feature: 'diagram',
          featureLabel: '图解（diagram 按需脚本）',
          scenarioId: sid,
          entryUrl,
          action: '贯众(fern-01) 行的「查看图解」按钮',
          attemptedPath: errPath,
          attemptedFullUrl,
          actualStatus: wrongRow?.status ?? null,
          failureText: wrongRow?.failureText || null,
          expectedFullUrl,
          probeStatus,
          consoleEvidence: lazyEvidence.filter((t) => t.includes('diagram')),
          screenshot: `shots/${target.id}-${sid}-error.png`,
          chain: [
            `在真实浏览器打开分类深链接 ${entryUrl}（B2 已验证刷新正常）`,
            '点击标本 fern-01 的「查看图解」按钮（app.js 的 openFeature）',
            `app.js 计算按需脚本地址：${errPath}（故障注入把 asset('assets/js/diagram.js') 替换成了硬编码 '/assets/js/diagram.js'，未拼接 window.FLORA_BASE=${target.base}）`,
            `浏览器动态 import 解析为完整请求 ${attemptedFullUrl}`,
            `该服务器只把 ${target.base} 映射到 samples/broken-release，前缀外路径返回 404（实测状态 ${wrongRow?.status}）`,
            '动态模块加载被 reject，app.js catch 后在面板显示「按需资源加载失败」与错误地址',
            `对照：同一文件的正确地址 ${expectedFullUrl} 实测 HTTP ${probeStatus}`
          ]
        });
        await shot('error');
        await closeOverlayIfOpen();
      });

      /* ---- B4 测量按钮同样的错误路径 ---- */
      await runScenario('B4-broken-measure-wrong-path', '损坏样例点击测量工具：定位第二条错误访问路径', 'diagnose-broken', async ({ page, target, rec, assert, shot, probe }) => {
        const sid = 'B4-broken-measure-wrong-path';
        const entryUrl = categoryUrl('fern');
        await page.click('[data-action="open-measure"][data-spec="fern-01"]');
        await page.waitForSelector('[data-feature-error]', { timeout: 15000 });

        const errPath = (await page.locator('[data-feature-error] [data-error-url]').getAttribute('data-error-url')) || '';
        const attemptedFullUrl = new URL(errPath, target.origin).href;
        const wrongRow = rec.rows.find((r) => r.scenario === sid && r.url === attemptedFullUrl);
        const expectedFullUrl = `${target.origin}${target.base}assets/js/measure.js`;
        const probeStatus = await probe(expectedFullUrl);

        assert('测量按钮错误路径为 /assets/js/measure.js', errPath === '/assets/js/measure.js', `errPath=${errPath}`);
        assert('错误测量脚本请求 404 且前缀不符', wrongRow?.status === 404 && wrongRow?.prefixOk === false, `status=${wrongRow?.status}`);
        assert('正确测量脚本地址对照探活 200', probeStatus === 200, `probe=${probeStatus}`);

        result.diagnosis.push({
          feature: 'measure',
          featureLabel: '测量工具（measure 按需脚本）',
          scenarioId: sid,
          entryUrl,
          action: '贯众(fern-01) 行的「测量工具」按钮',
          attemptedPath: errPath,
          attemptedFullUrl,
          actualStatus: wrongRow?.status ?? null,
          failureText: wrongRow?.failureText || null,
          expectedFullUrl,
          probeStatus,
          consoleEvidence: rec.lazyLogs.filter((l) => l.scenario === sid).map((l) => l.text).filter((t) => t.includes('measure')),
          screenshot: `shots/${target.id}-${sid}-error.png`,
          chain: [
            `仍在分类深链接 ${entryUrl} 页面`,
            '点击标本 fern-01 的「测量工具」按钮',
            `app.js 得到硬编码地址 ${errPath}（同样丢失 ${target.base} 前缀）`,
            `浏览器请求 ${attemptedFullUrl} → HTTP ${wrongRow?.status}`,
            'measure.js / tool.css / measure-presets.json 均未开始加载，工具面板显示错误',
            `对照正确地址 ${expectedFullUrl} → HTTP ${probeStatus}`
          ]
        });
        await shot('error');
        await closeOverlayIfOpen();
      });

      /* ---- B5 对照：独立页路径正确，仍可工作 ---- */
      await runScenario('B5-broken-standalone-contrast', '对照：损坏样例的例图独立深链接（未被注入的入口路径）仍可用', 'good', async ({ page, target, assert, shot }) => {
        const url = featureUrl('fern', 'diagram', 'fern-01');
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForSelector('#diagram-slot [data-diagram-root][data-ready="true"]', { timeout: 15000 });
        const errors = await page.locator('[data-feature-error]').count();
        assert('独立页走 diagram-page.js + asset() 正确前缀，图解正常渲染', errors === 0 && (await page.locator('#diagram-slot .anno-group').count()) === 3, `errors=${errors}`);
        await shot('standalone-contrast');
      });
    }
  } catch (e) {
    result.fatalError = e?.stack ? String(e.stack).slice(0, 1500) : String(e);
    result.verdict = 'error';
  } finally {
    await context.close().catch(() => {});
  }

  // 汇总每条请求的判定
  for (const r of rec.rows) {
    applyRowVerdict(r, target);
    r.effectivePass = rowEffectiveOk(r, rec.rows);
    r.benignAbort = !r.pass && r.effectivePass;
  }

  // 好版本：关键资源校对清单
  if (target.kind === 'good') {
    for (const c of RESOURCE_CHECKS) {
      const hit = rec.rows.find((r) => c.re.test(r.pathname) && r.pass);
      result.resourceChecks.push({
        id: c.id,
        label: c.label,
        found: Boolean(hit),
        url: hit?.url || null,
        scenario: hit?.scenario || null,
        status: hit?.status ?? null
      });
    }
    const scenarioAllPass = result.scenarios.every((s) => s.status === 'pass');
    const resourcesAllFound = result.resourceChecks.every((c) => c.found);
    const noBadRows = rec.rows.every((r) => rowEffectiveOk(r, rec.rows));
    result.verdict = scenarioAllPass && resourcesAllFound && noBadRows && !result.fatalError ? 'pass' : 'fail';
  } else {
    const diagOk = result.diagnosis.length >= 2 && result.diagnosis.every((d) => d.actualStatus === 404 && d.probeStatus === 200);
    const scenariosOk = result.scenarios.every((s) => s.status !== 'fail');
    result.verdict = diagOk && scenariosOk && !result.fatalError ? 'diagnosed' : 'fail';
  }

  return result;
}

/* ---------------- 入口 ---------------- */

export async function runChecks(targets = DEFAULT_TARGETS, options = {}) {
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  const startedAt = new Date();
  // 优先用 Playwright 缓存的 Chromium；若本机未安装对应浏览器，回退到系统 Google Chrome。
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (e) {
    console.warn(`[check] 内置 Chromium 启动失败（${e.message.split('\n')[0]}），尝试系统 Google Chrome…`);
    browser = await chromium.launch({ headless: true, channel: 'chrome' });
  }
  let browserVersion = '';
  try {
    browserVersion = browser.version();
  } catch { /* noop */ }

  const targetResults = [];
  for (const target of targets) {
    console.log(`[check] === ${target.id} ${target.homeUrl} ===`);
    const t0 = Date.now();
    const r = await runTarget(browser, target);
    console.log(`[check] ${target.id} verdict=${r.verdict} scenarios=${r.scenarios.length} requests=${r.rows.length} (${Date.now() - t0}ms)`);
    for (const s of r.scenarios) {
      console.log(`        - ${s.id}: ${s.status} (${s.assertions.filter((a) => a.pass).length}/${s.assertions.length} assertions)`);
    }
    targetResults.push(r);
  }
  await browser.close();

  const finishedAt = new Date();
  const report = {
    meta: {
      generatedAtIso: finishedAt.toISOString(),
      generatedAtLocal: finishedAt.toLocaleString('zh-CN', { hour12: false }),
      startedAtIso: startedAt.toISOString(),
      durationMs: finishedAt - startedAt,
      node: process.version,
      browserVersion,
      command: options.command || 'node scripts/check.mjs',
      checker: 'scripts/check.mjs (Playwright + Chromium)'
    },
    targets: targetResults
  };

  const paths = writeReports(report, options.reportDir || REPORT_DIR);
  console.log(`[check] 报告已写入：\n  ${paths.mdPath}\n  ${paths.jsonPath}${paths.diagPath ? `\n  ${paths.diagPath}` : ''}`);

  const goodOk = targetResults.filter((t) => t.kind === 'good').every((t) => t.verdict === 'pass');
  const brokenOk = targetResults.filter((t) => t.kind === 'broken').every((t) => t.verdict === 'diagnosed');
  return { report, paths, goodOk, brokenOk, allOk: goodOk && brokenOk };
}

async function main() {
  try {
    const { allOk } = await runChecks(DEFAULT_TARGETS);
    process.exit(allOk ? 0 : 1);
  } catch (e) {
    console.error('[check] 检查器启动/运行失败（请确认三个服务已启动，或直接运行 npm run verify 一键完成）：');
    console.error(e);
    process.exit(2);
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  main();
}
