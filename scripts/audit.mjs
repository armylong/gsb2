/**
 * 发布审计：用真实 Chrome 重放冷访问 / 首次开解释 / 复访，
 * 把「浏览器实收字节、解码后字节、构建记录、服务器发送字节」对到同一资源。
 *
 * 场景：
 *  healthy    所有资源正常压缩
 *  regression 按需 explanations JSON 强制不压缩（NO_COMPRESS）
 *
 * 访问（慢网条件下，Slow 3G 预设）：
 *  cold-entry   冷画像，入口页搜索 -> 点开符号 -> 首次打开解释（交互路径）
 *  cold-deep    冷画像，直接打开深链接 ?explain=1（深链接路径）
 *  warm-revisit 复用 cold-entry 画像，再走一遍交互（缓存路径，单列不并入压缩收益）
 *
 * 输出：reports/audit/<时间戳>/ 下的 Markdown、JSON、截图。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reportsRoot = path.join(repoRoot, 'reports/audit');
const buildRecordPath = path.join(repoRoot, 'reports/build-records/build-record.json');

const SLOW_3G = {
  offline: false,
  downloadThroughput: Math.round((400 * 1024) / 8), // 400 kbps
  uploadThroughput: Math.round((400 * 1024) / 8),
  latency: 400,
};
const SYMBOL_ID = 'paint-ripple'; // 用于交互/深链接的固定虚构符号
const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];
const scenarios = process.argv.includes('--scenario=both')
  ? ['healthy', 'regression']
  : process.argv.includes('--scenario=regression')
    ? ['regression']
    : ['healthy'];

function chromePath() {
  const env = process.env.CHROME_PATH;
  if (env && fs.existsSync(env)) return env;
  const hit = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
  if (!hit) throw new Error('找不到 Chrome，请用 CHROME_PATH 指定可执行文件路径');
  return hit;
}

function startServer(scenario, port, logFile) {
  return new Promise((resolve, reject) => {
    // 访问日志由服务器直接写文件（ACCESS_LOG），QUIET 只抑制 stdout 噪音
    const env = {
      ...process.env,
      PORT: String(port),
      QUIET: '1',
      ACCESS_LOG: logFile,
    };
    if (scenario === 'regression') env.NO_COMPRESS = 'explanations-.*\\.json$';
    const child = spawn(process.execPath, [path.join(repoRoot, 'server/server.mjs')], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      if (line.includes('"server"')) {
        try {
          resolve({ child, info: JSON.parse(line), rl });
        } catch (e) {
          reject(e);
        }
      }
    });
    child.stderr.on('data', (d) => fs.appendFileSync(`${logFile}.stderr`, d));
    child.on('exit', (code) => reject(new Error(`服务器提前退出 code=${code}`)));
    setTimeout(() => reject(new Error('服务器启动超时')), 8000);
  });
}

function stopServer(server) {
  return new Promise((resolve) => {
    server.child.on('exit', () => resolve());
    server.child.kill('SIGTERM');
    setTimeout(resolve, 2000);
  });
}

/** 解析访问日志的指定字节区间，按 pathname 聚合该次访问产生的响应 */
function parseServerLogs(logFile, startOffset = 0, endOffset = Infinity) {
  const fd = fs.openSync(logFile, 'r');
  try {
    const len = fs.fstatSync(fd).size;
    const end = Math.min(endOffset === Infinity ? len : endOffset, len);
    if (end <= startOffset) return new Map();
    const buf = Buffer.alloc(end - startOffset);
    fs.readSync(fd, buf, 0, buf.length, startOffset);
    const text = buf.toString('utf8');
    const byPath = new Map();
    for (const line of text.split('\n').filter(Boolean)) {
      try {
        const rec = JSON.parse(line);
        if (!rec.path || rec.path === '/favicon.ico') continue;
        if (!byPath.has(rec.path)) byPath.set(rec.path, []);
        byPath.get(rec.path).push(rec);
      } catch {
        /* 忽略非 JSON 行 */
      }
    }
    return byPath;
  } finally {
    fs.closeSync(fd);
  }
}

function attachNetworkTracker(page) {
  const requests = new Map();
  page.on('request', (req) => {
    requests.set(req.url(), { url: req.url(), resourceType: req.resourceType() });
  });
  page.on('response', (res) => {
    const entry = requests.get(res.url()) || { url: res.url(), resourceType: res.request().resourceType() };
    entry.status = res.status();
    entry.contentEncoding = res.headers()['content-encoding'] || null;
    entry.cacheControl = res.headers()['cache-control'] || null;
    entry.contentLengthHeader = Number(res.headers()['content-length']) || null;
    entry.etag = res.headers()['etag'] || null;
    requests.set(res.url(), entry);
  });
  page.on('requestfinished', async (req) => {
    const entry = requests.get(req.url());
    if (!entry) return;
    // 注意：response.buffer() 会按 content-encoding 自动解码，拿到的是「解码后」字节，
    // 不能当作线上传输字节。线上字节以 content-length 响应头 + 服务器访问日志为准。
    try {
      await req.response().buffer(); // 仅确保 body 已完整到达，长度不采信
      entry.bodyFullyReceived = true;
    } catch {
      entry.bodyFullyReceived = false;
    }
  });
  page.on('requestfailed', (req) => {
    const entry = requests.get(req.url());
    if (entry) entry.failed = req.failure()?.errorText || 'failed';
  });
  return requests;
}

async function readResourceTiming(page) {
  return page.evaluate(() =>
    performance.getEntriesByType('resource').map((e) => ({
      name: e.name,
      transferSize: e.transferSize,
      encodedBodySize: e.encodedBodySize,
      decodedBodySize: e.decodedBodySize,
      duration: Math.round(e.duration),
    }))
  );
}

async function readNavTiming(page) {
  return page.evaluate(() => {
    const n = performance.getEntriesByType('navigation')[0] || {};
    return {
      domContentLoadedMs: Math.round(n.domContentLoadedEventEnd || 0),
      loadMs: Math.round(n.loadEventEnd || 0),
      transferSize: n.transferSize || 0,
    };
  });
}

async function explainContentCheck(page, expectedId) {
  return page.evaluate(
    (id) => {
      const detail = document.querySelector(`article.detail[data-symbol-id="${id}"]`);
      const sections = document.querySelectorAll('.explain-section');
      const heading = document.querySelector('.detail-head h1')?.textContent?.trim() || '';
      const summary = document.querySelector('.explain-summary')?.textContent?.trim() || '';
      return {
        detailMounted: Boolean(detail),
        sectionCount: sections.length,
        heading,
        summaryHead: summary.slice(0, 24),
      };
    },
    expectedId
  );
}

async function visitColdEntry(browser, baseUrl, screenshotDir, label) {
  const page = await browser.newPage();
  const cdp = await page.target().createCDPSession();
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', SLOW_3G);
  const tracker = attachNetworkTracker(page);

  const t0 = Date.now();
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle0' });
  await page.screenshot({ path: path.join(screenshotDir, `${label}-1-home.png`) });

  await page.type('#search-input', '颜料');
  await page.click('#search-form button[type="submit"]');
  await page.waitForFunction(
    () => document.querySelector('#result-count')?.textContent?.includes('命中 1 /'),
    { timeout: 5000 }
  );
  await page.click('.card-link');
  await page.waitForSelector('article.detail');
  await page.screenshot({ path: path.join(screenshotDir, `${label}-2-detail.png`) });

  await page.click('[data-action="open-explain"]');
  await page.waitForSelector('.explain-section', { timeout: 15000 });
  await page.screenshot({ path: path.join(screenshotDir, `${label}-3-explain.png`) });

  const content = await explainContentCheck(page, SYMBOL_ID);
  const timing = await readNavTiming(page);
  const perf = await readResourceTiming(page);
  await page.close();
  return {
    label,
    elapsedWallMs: Date.now() - t0,
    timing,
    content,
    requests: [...tracker.values()],
    performance: perf,
  };
}

async function visitColdDeep(browser, baseUrl, screenshotDir, label, mode) {
  const page = await browser.newPage();
  const cdp = await page.target().createCDPSession();
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', SLOW_3G);
  const tracker = attachNetworkTracker(page);

  const deepUrl =
    mode === 'hash'
      ? `${baseUrl}/#/symbol/${SYMBOL_ID}?explain=1`
      : `${baseUrl}/symbol/${SYMBOL_ID}?explain=1`;
  const t0 = Date.now();
  await page.goto(deepUrl, { waitUntil: 'networkidle0' });
  await page.waitForSelector('.explain-section', { timeout: 15000 });
  await page.screenshot({ path: path.join(screenshotDir, `${label}-deeplink-${mode}.png`) });

  const content = await explainContentCheck(page, SYMBOL_ID);
  const timing = await readNavTiming(page);
  const perf = await readResourceTiming(page);
  await page.close();
  return {
    label,
    deepMode: mode,
    elapsedWallMs: Date.now() - t0,
    timing,
    content,
    requests: [...tracker.values()],
    performance: perf,
  };
}

async function visitWarm(browser, baseUrl, screenshotDir, label) {
  const page = await browser.newPage();
  const cdp = await page.target().createCDPSession();
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', SLOW_3G);
  const tracker = attachNetworkTracker(page);

  const t0 = Date.now();
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle0' });
  // 与冷访问一致：先过滤到目标符号再进入，保证复访的是同一详情
  await page.type('#search-input', '颜料');
  await page.waitForFunction(
    () => document.querySelector('#result-count')?.textContent?.includes('命中 1 /'),
    { timeout: 5000 }
  );
  await page.click('.card-link');
  await page.waitForSelector('article.detail');
  await page.waitForSelector('[data-action="open-explain"]');
  await page.click('[data-action="open-explain"]');
  // 复访时解释应来自缓存：等待解释小节真正挂载（缓存命中也会渲染完整内容）
  await page.waitForSelector('.explain-section', { timeout: 15000 });
  await page.waitForSelector(`article.detail[data-symbol-id="${SYMBOL_ID}"]`, { timeout: 5000 });
  await page.screenshot({ path: path.join(screenshotDir, `${label}-warm.png`) });

  const content = await explainContentCheck(page, SYMBOL_ID);
  const timing = await readNavTiming(page);
  const perf = await readResourceTiming(page);
  await page.close();
  return {
    label,
    elapsedWallMs: Date.now() - t0,
    timing,
    content,
    requests: [...tracker.values()],
    performance: perf,
  };
}

async function launchBrowser(profileDir) {
  return puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    userDataDir: profileDir,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=MediaRouter,OptimizationHints',
      `--disk-cache-dir=${path.join(profileDir, 'cache')}`,
    ],
  });
}

/** 把一次访问里的浏览器数据、Resource Timing、构建记录、服务器日志合并成逐资源行 */
function reconcile(visit, baseUrl, buildRecord, serverHits) {
  const perfByName = new Map();
  for (const p of visit.performance) perfByName.set(p.name, p);
  const buildByPath = new Map(buildRecord.files.map((f) => [f.resource, f]));

  return visit.requests
    .filter((r) => r.url.startsWith(baseUrl))
    .map((r) => {
      const pathname = new URL(r.url).pathname;
      const perf = perfByName.get(r.url) || {};
      const build = buildByPath.get(pathname) || null;
      const serverList = serverHits.get(pathname) || [];
      const isCacheHit = r.status === 304 || (perf.transferSize === 0 && (perf.encodedBodySize || 0) > 0);
      // 线上传输字节（压缩后）：
      //  缓存命中 -> 0；网络 200 -> 优先 content-length 响应头，回退 Resource Timing transferSize
      //  服务器访问日志的 bytes 是同一口径的权威值，在 judge() 里做一致性校验
      const headerWire = r.contentLengthHeader;
      const transfer = isCacheHit ? 0 : (headerWire ?? perf.transferSize ?? null);
      const decoded = perf.decodedBodySize || build?.bytesRaw || null;
      return {
        resource: pathname,
        type: r.resourceType,
        status: r.status,
        cacheHit: isCacheHit,
        encoding: r.contentEncoding || (isCacheHit ? '(cache)' : 'identity'),
        browserTransferBytes: transfer,
        browserDecodedBytes: decoded,
        perfTransferSize: perf.transferSize ?? null,
        perfEncodedBodySize: perf.encodedBodySize ?? null,
        perfDecodedBodySize: perf.decodedBodySize ?? null,
        resourceDurationMs: perf.duration ?? null,
        buildRawBytes: build?.bytesRaw ?? null,
        buildGzipBytes: build?.bytesGzip ?? null,
        buildBrotliBytes: build?.bytesBrotli ?? null,
        buildRole: build?.role ?? 'not-in-build',
        buildSha: build?.sha256 ?? null,
        serverHits: serverList.map((s) => ({
          status: s.status,
          enc: s.enc,
          bytes: s.bytes,
          raw: s.raw,
          cached: s.cached,
        })),
        checks: [],
      };
    })
    .sort((a, b) => (b.browserDecodedBytes || 0) - (a.browserDecodedBytes || 0));
}

function judge(rows) {
  const findings = [];
  for (const row of rows) {
    // 构建记录对账
    if (row.buildRawBytes != null && row.browserDecodedBytes != null) {
      if (row.browserDecodedBytes !== row.buildRawBytes) {
        row.checks.push('DECODED_VS_BUILD_MISMATCH');
        findings.push({
          level: 'fail',
          resource: row.resource,
          code: 'DECODED_VS_BUILD_MISMATCH',
          detail: `浏览器解码 ${row.browserDecodedBytes} ≠ 构建记录 ${row.buildRawBytes}`,
        });
      } else {
        row.checks.push('DECODED_MATCHES_BUILD');
      }
    }
    // 服务器日志对账（仅 200 网络响应）
    const server200 = row.serverHits.filter((s) => s.status === 200);
    if (server200.length && !row.cacheHit) {
      const s = server200[server200.length - 1];
      if (row.browserTransferBytes != null && s.bytes !== row.browserTransferBytes) {
        row.checks.push('WIRE_VS_SERVER_MISMATCH');
        findings.push({
          level: 'fail',
          resource: row.resource,
          code: 'WIRE_VS_SERVER_MISMATCH',
          detail: `浏览器实收 ${row.browserTransferBytes} ≠ 服务器发送 ${s.bytes}`,
        });
      } else {
        row.checks.push('WIRE_MATCHES_SERVER');
      }
      // 真实未压缩判定：网络 200、非缓存、声明 identity 且传输字节等于原始字节
      const uncompressed =
        (s.enc === 'identity' || !row.encoding || row.encoding === 'identity') &&
        s.bytes === s.raw &&
        row.buildRawBytes != null &&
        s.bytes === row.buildRawBytes;
      if (uncompressed) {
        row.checks.push('UNCOMPRESSED_ON_WIRE');
        findings.push({
          level: s.raw > 10000 ? 'fail' : 'warn',
          resource: row.resource,
          code: 'UNCOMPRESSED_ON_WIRE',
          detail: `原始 ${s.raw} 字节按 identity 传输（缓存命中不计入此项）`,
        });
      }
    }
    if (row.cacheHit) row.checks.push('CACHE_HIT_EXCLUDED_FROM_COMPRESSION');
  }
  return findings;
}

function fmt(n) {
  return n == null ? '—' : n.toLocaleString('en-US');
}

function renderMarkdown(report) {
  const lines = [];
  lines.push(`# 发布审计报告 · ${report.scenario}`, '');
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 网络条件：Slow 3G（400 kbps / RTT 400ms），真实 Chrome headless`);
  lines.push(`- 服务器 NO_COMPRESS：${report.serverInfo.noCompress || '无'}`);
  lines.push('');
  lines.push('## 检查结论', '');
  for (const f of report.findings) {
    lines.push(`- **${f.level.toUpperCase()}** \`${f.resource}\` ${f.code} — ${f.detail}`);
  }
  if (!report.findings.length) lines.push('- 未发现未压缩或对账不一致问题；缓存命中已排除在压缩收益之外。');
  lines.push('');

  for (const visit of report.visits) {
    lines.push(`## 访问：${visit.label}`, '');
    lines.push(`- 墙钟耗时：${visit.elapsedWallMs} ms；DOMContentLoaded：${visit.timing.domContentLoadedMs} ms；load：${visit.timing.loadMs} ms`);
    lines.push(
      `- 内容校验：detailMounted=${visit.content.detailMounted}，解释小节=${visit.content.sectionCount}，标题="${visit.content.heading}"`
    );
    if (visit.deepMode) lines.push(`- 深链接模式：${visit.deepMode}`);
    lines.push('');
    lines.push('| 资源 | 角色 | 状态 | 编码/缓存 | 浏览器实收 | 解码后 | 构建原始 | 构建 gzip | 构建 br | 服务器发送 | 检查 |');
    lines.push('| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |');
    for (const r of visit.reconciled) {
      const server = r.serverHits.length
        ? r.serverHits.map((s) => `${s.status}/${s.enc}/${fmt(s.bytes)}`).join('；')
        : '—';
      lines.push(
        `| \`${r.resource}\` | ${r.buildRole} | ${r.status} | ${r.encoding}${r.cacheHit ? ' 🟦' : ''} | ${fmt(r.browserTransferBytes)} | ${fmt(r.browserDecodedBytes)} | ${fmt(r.buildRawBytes)} | ${fmt(r.buildGzipBytes)} | ${fmt(r.buildBrotliBytes)} | ${server} | ${r.checks.join(',') || '—'} |`
      );
    }
    lines.push('');
    const cacheRows = visit.reconciled.filter((r) => r.cacheHit);
    lines.push('### 复访缓存（单列，不计压缩收益）', '');
    if (!cacheRows.length) {
      lines.push('- 本次访问无缓存命中（冷画像）。');
    } else {
      lines.push('| 资源 | 状态 | 缓存依据 | 解码后字节 |');
      lines.push('| --- | ---: | --- | ---: |');
      for (const r of cacheRows) {
        lines.push(`| \`${r.resource}\` | ${r.status} | transferSize=0 或 304 | ${fmt(r.browserDecodedBytes)} |`);
      }
    }
    lines.push('');
  }

  lines.push('## 两路径内容一致性', '');
  const entry = report.visits.find((v) => v.label === 'cold-entry');
  const deep = report.visits.find((v) => v.label.startsWith('cold-deep'));
  if (entry && deep) {
    const same =
      entry.content.detailMounted === deep.content.detailMounted &&
      entry.content.sectionCount === deep.content.sectionCount &&
      entry.content.heading === deep.content.heading;
    lines.push(`- 交互路径与深链接路径渲染同一详情：${same ? '✅ 一致' : '❌ 不一致'}`);
    lines.push(`- 交互路径：小节 ${entry.content.sectionCount}，标题 "${entry.content.heading}"`);
    lines.push(`- 深链接路径：小节 ${deep.content.sectionCount}，标题 "${deep.content.heading}"`);
  }
  lines.push('');
  lines.push('## 证据文件', '');
  lines.push('- 截图与原始数据见本目录 `screenshots/` 与 `raw/`。');
  lines.push('- 服务器访问日志见 `server-access.log`（服务端字节口径）。');
  return lines.join('\n');
}

async function runScenario(scenario, index) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.join(reportsRoot, `${stamp}-${scenario}`);
  const screenshotDir = path.join(outDir, 'screenshots');
  const rawDir = path.join(outDir, 'raw');
  await fsp.mkdir(screenshotDir, { recursive: true });
  await fsp.mkdir(rawDir, { recursive: true });
  const logFile = path.join(outDir, 'server-access.log');

  const port = 4200 + index;
  const baseUrl = `http://127.0.0.1:${port}`;
  const server = await startServer(scenario, port, logFile);
  const buildRecord = JSON.parse(await fsp.readFile(buildRecordPath, 'utf8'));

  const profileBase = await fsp.mkdtemp(path.join(os.tmpdir(), 'chrome-audit-'));
  const profileEntry = path.join(profileBase, 'entry');
  const profileDeepPath = path.join(profileBase, 'deep-path');
  const profileDeepHash = path.join(profileBase, 'deep-hash'); // 独立画像，保证 hash 路径也是冷加载
  const findings = [];
  const visits = [];
  const logSize = () => (fs.existsSync(logFile) ? fs.statSync(logFile).size : 0);
  // 用访问前后的日志字节偏移切分服务器日志，保证每次访问只对自己的请求
  const runVisit = async (fn) => {
    const startOffset = logSize();
    const visit = await fn();
    visit.logRange = [startOffset, logSize()];
    return visit;
  };
  let browser;
  try {
    // 冷画像 1：入口交互路径
    browser = await launchBrowser(profileEntry);
    const coldEntry = await runVisit(() =>
      visitColdEntry(browser, baseUrl, screenshotDir, 'cold-entry')
    );
    await browser.close();

    // 复访：复用同一画像
    browser = await launchBrowser(profileEntry);
    const warm = await runVisit(() =>
      visitWarm(browser, baseUrl, screenshotDir, 'warm-revisit')
    );
    await browser.close();

    // 冷画像 2：path 深链接（独立冷画像）
    browser = await launchBrowser(profileDeepPath);
    const coldDeepPath = await runVisit(() =>
      visitColdDeep(browser, baseUrl, screenshotDir, 'cold-deep-path', 'path')
    );
    await browser.close();

    // 冷画像 3：hash 深链接（另一个独立冷画像，证明第二种加载路径同样冷加载且同内容）
    browser = await launchBrowser(profileDeepHash);
    const coldDeepHash = await runVisit(() =>
      visitColdDeep(browser, baseUrl, screenshotDir, 'cold-deep-hash', 'hash')
    );
    await browser.close();

    for (const visit of [coldEntry, warm, coldDeepPath, coldDeepHash]) {
      visit.reconciled = reconcile(
        visit,
        baseUrl,
        buildRecord,
        parseServerLogs(logFile, visit.logRange[0], visit.logRange[1])
      );
      findings.push(...judge(visit.reconciled));
      visits.push(visit);
    }

    // 内容一致性硬性校验
    const sameContent =
      coldEntry.content.heading === coldDeepPath.content.heading &&
      coldEntry.content.heading === coldDeepHash.content.heading &&
      coldEntry.content.sectionCount === coldDeepPath.content.sectionCount &&
      coldEntry.content.sectionCount === coldDeepHash.content.sectionCount &&
      coldEntry.content.sectionCount > 0;
    if (!sameContent) {
      findings.push({ level: 'fail', resource: '(content)', code: 'PATH_CONTENT_MISMATCH', detail: '两种加载路径渲染内容不一致' });
    }
  } finally {
    await browser?.close().catch(() => {});
    await stopServer(server);
    await fsp.rm(profileBase, { recursive: true, force: true }).catch(() => {});
  }

  const report = {
    schema: 'release-audit/v1',
    scenario,
    generatedAt: new Date().toISOString(),
    serverInfo: server.info,
    network: SLOW_3G,
    findings,
    visits,
  };
  await fsp.writeFile(path.join(rawDir, 'audit.json'), JSON.stringify(report, null, 2));
  await fsp.writeFile(path.join(outDir, 'REPORT.md'), renderMarkdown(report));
  return report;
}

const all = [];
for (let i = 0; i < scenarios.length; i++) {
  const report = await runScenario(scenarios[i], i);
  all.push(report);
}

// 控制台摘要 + 发布门禁退出码
let hasFail = false;
for (const report of all) {
  const uncompressed = report.findings.filter((f) => f.code === 'UNCOMPRESSED_ON_WIRE');
  // 任何 fail 级问题（含大资源未压缩）都让门禁失败；warn 级仅提示
  const failFindings = report.findings.filter((f) => f.level === 'fail');
  hasFail = hasFail || failFindings.length > 0;
  const cold = report.visits.find((v) => v.label === 'cold-entry');
  const warm = report.visits.find((v) => v.label === 'warm-revisit');
  const explain = (v) =>
    v.reconciled.find((r) => /explanations-.*\.json$/.test(r.resource));
  console.log(`\n[${report.scenario}] NO_COMPRESS=${report.serverInfo.noCompress || '无'}`);
  console.log(
    `  冷访问解释资源：实收 ${fmt(explain(cold)?.browserTransferBytes)}B / 解码 ${fmt(explain(cold)?.browserDecodedBytes)}B / 编码 ${explain(cold)?.encoding}`
  );
  console.log(
    `  复访解释资源：cacheHit=${explain(warm)?.cacheHit}，实收 ${fmt(explain(warm)?.browserTransferBytes)}B（缓存单列，不计压缩收益）`
  );
  console.log(`  冷访问墙钟 ${cold.elapsedWallMs}ms，复访墙钟 ${warm.elapsedWallMs}ms`);
  if (uncompressed.length) console.log(`  ⚠ 未压缩资源：${uncompressed.map((f) => f.resource).join(', ')}`);
  const mismatches = failFindings.filter((f) => f.code !== 'UNCOMPRESSED_ON_WIRE');
  if (mismatches.length) console.log(`  ✗ 对账失败：${mismatches.map((f) => `${f.resource}:${f.code}`).join(', ')}`);
}
console.log(`\n报告目录：reports/audit/`);
console.log(hasFail ? '发布门禁：未通过（存在 fail 级问题）' : '发布门禁：通过');
process.exit(hasFail ? 1 : 0);
