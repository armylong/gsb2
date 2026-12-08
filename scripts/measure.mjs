// 用真实 Chrome 测四个入口：冷开 → 切换另一语言 → 回切。
// 记录每个阶段实际请求的语言资源（应用语言包 / 日期语言文件）与传输字节。
// 同时算出「文件改写前」的源模块闭包，作为与「改写后」产物的传输对照。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.PORT ?? 4173);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const OUT = path.join(root, 'artifacts/measurements.json');

const OTHER = { 'zh-CN': 'en-US', 'en-US': 'zh-CN' };
const TITLE = { 'zh-CN': '纸品库存价签', 'en-US': 'Paper stock price tags' };

// ---------- 改写前的源模块闭包 ----------

function resolveSpecifier(spec, fromDir) {
  if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/')) {
    const base = path.resolve(fromDir, spec);
    for (const candidate of [base, `${base}.js`, `${base}.mjs`]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
    return null;
  }
  // date-fns 的 exports 在 require / import 条件下指向不同文件。
  // 这里要量的是浏览器实际会走的 ESM，所以直接按包内 ESM 路径解析。
  if (spec === 'date-fns/locale') return path.join(root, 'node_modules/date-fns/locale.js');
  const m = spec.match(/^date-fns\/locale\/(.+)$/);
  if (m) return path.join(root, `node_modules/date-fns/locale/${m[1].replace(/\.js$/, '')}.js`);
  if (spec === 'date-fns') return path.join(root, 'node_modules/date-fns/index.js');
  if (spec.startsWith('date-fns/')) {
    const sub = spec.slice('date-fns/'.length).replace(/\.js$/, '');
    return path.join(root, `node_modules/date-fns/${sub}.js`);
  }
  return null;
}

function sourceClosure(entryFile) {
  const seen = new Map();
  const visit = (file) => {
    if (seen.has(file)) return;
    if (!file.endsWith('.js') && !file.endsWith('.mjs')) return;
    seen.set(file, fs.statSync(file).size);
    const text = fs.readFileSync(file, 'utf8');
    // 只统计静态 import/export；动态 import 属于切换时才发生的部分。
    for (const m of text.matchAll(/(?:import|export)\s*(?:[^;']*?)\s*from\s*['"]([^'"]+)['"]/g)) {
      const next = resolveSpecifier(m[1], path.dirname(file));
      if (next) visit(next);
    }
    for (const m of text.matchAll(/import\s*['"]([^'"]+)['"]/g)) {
      const next = resolveSpecifier(m[1], path.dirname(file));
      if (next) visit(next);
    }
  };
  visit(entryFile);
  const files = [...seen.entries()];
  return {
    files: files.length,
    bytes: files.reduce((n, [, size]) => n + size, 0),
    entries: files.map(([file]) => path.relative(root, file)),
  };
}

const RAW_ENTRIES = {
  full: { 'zh-CN': 'src/entries/full-zh-CN.js', 'en-US': 'src/entries/full-en-US.js' },
  split: { 'zh-CN': 'src/entries/split-zh-CN.js', 'en-US': 'src/entries/split-en-US.js' },
};

// ---------- 浏览器测量 ----------

function classifyUrl(url) {
  const name = new URL(url).pathname.split('/').pop() ?? '';
  if (/^lang-pack-/.test(name) || /^en-US\.js$|^zh-CN\.js$/.test(name)) return 'app-language-pack';
  if (/^date-locale-helpers-/.test(name)) return 'date-locale-core';
  if (/^date-locale-/.test(name)) return 'date-locale';
  if (/^date-core/.test(name)) return 'date-core';
  if (name.endsWith('.css')) return 'style';
  if (name.endsWith('.html')) return 'html';
  return 'runtime';
}

function trackPhase(page) {
  const requests = [];
  const handler = async (response) => {
    const url = response.url();
    if (!url.startsWith(ORIGIN)) return;
    let headers = {};
    try {
      headers = await response.headers();
    } catch {}
    const length = Number(headers['content-length'] ?? 0);
    requests.push({
      url: url.slice(ORIGIN.length),
      kind: classifyUrl(url),
      status: response.status(),
      transferBytes: length,
      contentEncoding: headers['content-encoding'] ?? 'identity',
      fromCache: false,
    });
  };
  page.on('response', handler);
  return {
    requests,
    stop() {
      page.off('response', handler);
    },
  };
}

function summarize(requests) {
  const byKind = {};
  for (const r of requests) {
    const bucket = (byKind[r.kind] ??= { files: 0, bytes: 0 });
    bucket.files += 1;
    bucket.bytes += r.transferBytes;
  }
  const language = requests.filter((r) => ['app-language-pack', 'date-locale', 'date-locale-core'].includes(r.kind));
  return {
    requestCount: requests.length,
    transferBytes: requests.reduce((n, r) => n + r.transferBytes, 0),
    byKind,
    languageFileCount: language.length,
    languageBytes: language.reduce((n, r) => n + r.transferBytes, 0),
    languageFiles: language.map((r) => r.url),
    dateLocaleFileCount: language.filter((r) => r.kind === 'date-locale').length,
    files: requests.map((r) => r.url),
  };
}

async function waitReady(page, lang) {
  await page.waitForFunction(
    (expected) => document.body.dataset.ready === 'true' && document.body.dataset.lang === expected,
    lang,
    { timeout: 15000 },
  );
}

async function readFace(page) {
  return page.evaluate(() => {
    const title = document.querySelector('.tag-title')?.textContent?.trim() ?? null;
    const status = document.getElementById('status-text')?.textContent?.trim() ?? null;
    const priceNode = document.querySelector('.field-value.num');
    const price = priceNode?.textContent?.trim() ?? null;
    const amount = priceNode?.dataset.amount ?? null;
    const catalog = [...document.querySelectorAll('#diag dd')].map((n) => n.textContent.trim());
    const fallbacks = [...document.querySelectorAll('.fallback-list li')].map((n) => n.textContent.trim());
    return {
      title,
      status,
      price,
      amount,
      diagnostics: catalog,
      fallbacks,
      lang: document.documentElement.lang,
      packsShown: document.querySelectorAll('#diag dd').length,
    };
  });
}

async function switchTo(page, lang, { delayDynamic = 0 } = {}) {
  let release;
  let intercepted = false;
  if (delayDynamic) {
    const gate = new Promise((resolve) => (release = resolve));
    await page.route('**/assets/*.js', async (route) => {
      const name = route.request().url().split('/').pop();
      const isDynamic = /^lang-pack-|^date-locale-/.test(name) && !name.includes('helpers');
      if (isDynamic && !intercepted) {
        intercepted = true;
        await gate;
      }
      await route.continue();
    });
  }
  const phase = trackPhase(page);
  await page.locator(`.lang-btn[data-lang="${lang}"]`).click();
  return {
    phase,
    release,
    unroute: () => {
      try {
        page.unroute('**/assets/*.js');
      } catch {
        // 页面/上下文已关闭时无需再解绑。
      }
    },
  };
}

async function measureEntry(browser, entry) {
  const result = {
    mode: entry.mode,
    lang: entry.lang,
    url: entry.url,
    entryUrl: `${ORIGIN}${entry.url}`,
    phases: {},
    assertions: [],
  };

  const context = await browser.newContext();
  const page = await context.newPage();

  // 冷开：新 context，没有缓存。
  const cold = trackPhase(page);
  await page.goto(`${ORIGIN}${entry.url}`, { waitUntil: 'load' });
  await waitReady(page, entry.lang);
  await page.waitForTimeout(60);
  cold.stop();
  result.phases.cold = summarize(cold.requests);
  result.coldFace = await readFace(page);

  // 切换 + 回切（每次都在新阶段重新挂 response 监听）
  const target = OTHER[entry.lang];
  const firstSwitch = await switchTo(page, target);
  await waitReady(page, target);
  await page.waitForTimeout(60);
  firstSwitch.phase.stop();
  firstSwitch.unroute();
  result.phases.switch = summarize(firstSwitch.phase.requests);
  result.switchFace = await readFace(page);

  const backSwitch = await switchTo(page, entry.lang);
  await waitReady(page, entry.lang);
  await page.waitForTimeout(60);
  backSwitch.phase.stop();
  backSwitch.unroute();
  result.phases.switchBack = summarize(backSwitch.phase.requests);
  result.switchBackFace = await readFace(page);

  // 验证：直接进入时缺失翻译的回退记录是否与预期一致。
  const packPath = `/src/packs/${entry.lang}.js`;
  const missing = fs.existsSync(path.join(root, packPath))
    ? await computeMissing(path.join(root, packPath))
    : [];
  result.assertions.push({
    name: 'fallback-on-cold',
    ok: entry.lang === 'en-US' ? result.phases.cold.languageFiles.length >= 0 && result.coldFace.fallbacks.length === missing.length : result.coldFace.fallbacks.length === 0,
    detail: { expectedMissing: missing, renderedFallbacks: result.coldFace.fallbacks },
  });
  result.assertions.push({
    name: 'fallback-after-switch-back',
    ok:
      entry.lang === 'en-US'
        ? result.switchBackFace.fallbacks.length === missing.length
        : result.switchBackFace.fallbacks.length === 0,
    detail: { renderedFallbacks: result.switchBackFace.fallbacks },
  });

  await context.close();
  return result;
}

async function computeMissing(packPath) {
  const mod = await import(`file://${packPath}?t=${Date.now()}`);
  const { USED_KEYS, hasKey } = await import('file://' + path.join(root, 'src/lib/i18n.js'));
  const pack = mod.default;
  return USED_KEYS.filter((key) => !hasKey(pack, key));
}

// 「文件改写前后」的传输差距：同一入口，分别走 /baseline（原样、不压缩）
// 与 /（服务器改写：gzip + 明确的 content-length）各冷开一次，比较传输字节。
async function measureRewriteDelta(browser, entry) {
  const paths = [
    { label: 'beforeRewrite', url: `/baseline${entry.url}` },
    { label: 'afterRewrite', url: entry.url },
  ];
  const phases = {};
  for (const item of paths) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const track = trackPhase(page);
    await page.goto(`${ORIGIN}${item.url}`, { waitUntil: 'load' });
    await waitReady(page, entry.lang);
    await page.waitForTimeout(60);
    track.stop();
    const summary = summarize(track.requests);
    phases[item.label] = summary;
    await context.close();
  }
  const before = phases.beforeRewrite;
  const after = phases.afterRewrite;
  return {
    mode: entry.mode,
    lang: entry.lang,
    beforeRewrite: { files: before.requestCount, bytes: before.transferBytes },
    afterRewrite: { files: after.requestCount, bytes: after.transferBytes },
    savedBytes: before.transferBytes - after.transferBytes,
    savedRatio: before.transferBytes ? Number((1 - after.transferBytes / before.transferBytes).toFixed(3)) : 0,
  };
}

async function measureReadabilityDuringSwitch(browser, entry) {
  // 只在按语言构建上做：动态语言包还没到时，旧页必须保持可读。
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${ORIGIN}${entry.url}`, { waitUntil: 'load' });
  await waitReady(page, entry.lang);

  const target = OTHER[entry.lang];
  const sw = await switchTo(page, target, { delayDynamic: true });
  // 让点击生效、但动态 chunk 被拦住。
  await page.waitForFunction(
    (t) => document.getElementById('status-text')?.textContent?.includes(t),
    target === 'en-US' ? 'English (US)' : '中文（简体）',
    { timeout: 10000 },
  ).catch(() => {});
  const during = await readFace(page);
  const stillOld = during.title === TITLE[entry.lang];
  sw.release?.();
  await waitReady(page, target);
  const after = await readFace(page);
  sw.unroute();
  await context.close().catch(() => {});

  return {
    interceptedDynamic: Boolean(sw.release),
    titleDuringSwitch: during.title,
    statusDuringSwitch: during.status,
    oldPageStillReadable: stillOld,
    titleAfterSwitch: after.title,
    langAfterSwitch: after.lang,
  };
}

// ---------- 主流程 ----------

async function waitForServer() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`${ORIGIN}/meta.json`);
      if (res.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function main() {
  if (!fs.existsSync(CHROME)) throw new Error(`找不到 Chrome：${CHROME}（可用 CHROME_PATH 覆盖）`);

  let server;
  if (!(await waitForServer())) {
    server = spawn(process.execPath, [path.join(root, 'scripts/serve.mjs')], {
      cwd: root,
      stdio: 'ignore',
      env: { ...process.env, PORT: String(PORT) },
    });
    if (!(await waitForServer())) throw new Error('本地服务器没有起来');
  }

  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const entries = [
    { mode: 'full', lang: 'zh-CN', url: '/full/zh-CN/' },
    { mode: 'full', lang: 'en-US', url: '/full/en-US/' },
    { mode: 'split', lang: 'zh-CN', url: '/split/zh-CN/' },
    { mode: 'split', lang: 'en-US', url: '/split/en-US/' },
  ];

  const results = [];
  for (const entry of entries) results.push(await measureEntry(browser, entry));
  const readability = await measureReadabilityDuringSwitch(browser, {
    mode: 'split',
    lang: 'zh-CN',
    url: '/split/zh-CN/',
  });
  // 真实浏览器里：未改写（baseline）→ 改写（gzip）的传输对照。
  const rewriteDelta = [];
  for (const entry of entries) rewriteDelta.push(await measureRewriteDelta(browser, entry));

  await browser.close();
  server?.kill();

  // 改写前的源模块闭包（未打包、未压缩）。
  const preRewrite = {};
  for (const mode of ['full', 'split']) {
    preRewrite[mode] = {};
    for (const lang of ['zh-CN', 'en-US']) {
      preRewrite[mode][lang] = sourceClosure(path.join(root, RAW_ENTRIES[mode][lang]));
    }
  }

  const comparison = results.map((r) => {
    const raw = preRewrite[r.mode][r.lang];
    const cold = r.phases.cold;
    return {
      mode: r.mode,
      lang: r.lang,
      sourceClosureBeforeBuild: { files: raw.files, bytes: raw.bytes },
      artifactAfterBuild: { files: cold.requestCount, bytes: cold.transferBytes },
      languagesInArtifact: r.phases.cold.languageFileCount,
      dateLocalesInArtifact: r.phases.cold.dateLocaleFileCount,
    };
  });

  const report = {
    generatedAt: new Date().toISOString(),
    origin: ORIGIN,
    browser: { executable: CHROME, headless: true },
    note:
      '冷开 = 新浏览器上下文首次打开；切换 = 点击另一语言按钮；回切 = 再点回原语言。transferBytes 取 HTTP content-length（服务器开启了 gzip）。beforeRewrite 为未打包的源模块静态闭包（不含动态 import、未压缩）。',
    comparison,
    rewriteDelta,
    readability: { 'split/zh-CN': readability },
    entries: results,
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  printSummary(report);
}

function printSummary(report) {
  const pad = (s, n) => String(s).padEnd(n);
  console.log('mode  lang   phase       files  transfer   langFiles  dateLocales');
  for (const entry of report.entries) {
    for (const phase of ['cold', 'switch', 'switchBack']) {
      const p = entry.phases[phase];
      console.log(
        `${pad(entry.mode, 5)} ${pad(entry.lang, 6)} ${pad(phase, 11)} ${pad(p.requestCount, 6)} ${pad(p.transferBytes, 10)} ${pad(p.languageFileCount, 10)} ${p.dateLocaleFileCount}`,
      );
    }
  }
  console.log('\n源模块闭包（未打包）→ 构建产物（冷开实际传输）：');
  for (const c of report.comparison) {
    console.log(
      `${c.mode}/${c.lang}: ${c.sourceClosureBeforeBuild.files} file(s) ${c.sourceClosureBeforeBuild.bytes} B → ${c.artifactAfterBuild.files} file(s) ${c.artifactAfterBuild.bytes} B`,
    );
  }
  console.log('\n改写前后（同一产物，baseline 不压缩 → 线上 gzip）：');
  for (const d of report.rewriteDelta) {
    console.log(
      `${d.mode}/${d.lang}: ${d.beforeRewrite.files} file(s) ${d.beforeRewrite.bytes} B → ${d.afterRewrite.files} file(s) ${d.afterRewrite.bytes} B，节省 ${d.savedBytes} B (${(d.savedRatio * 100).toFixed(1)}%)`,
    );
  }
  console.log(`\n切换中旧页可读性（split/zh-CN）：${report.readability['split/zh-CN'].oldPageStillReadable ? 'OK' : 'FAIL'}`);
  console.log(`wrote ${OUT}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
