// 用本机真实 Chrome（Playwright channel: 'chrome'）跑两套构建的对照记录。
//
// 每个场景都新建一个 BrowserContext（全新缓存），页面内按需触发功能。
// 证据两处：
//   1) 服务器日志：每个请求是否真的到达、返回多少字节（权威）
//   2) PerformanceResourceTiming：浏览器自己报告的 transferSize / encodedBodySize / startTime
//
// 输出：measurements/chrome/records.json + measurements/chrome/records.md + 导出样例
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, existsSync, readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { repoRoot } from '../vite.config.base.js';
import { startServer } from './lib/static-server.mjs';

const builds = ['before', 'after'];
const outDir = path.join(repoRoot, 'measurements/chrome');
const exportDir = path.join(repoRoot, 'measurements/exports');
mkdirSync(outDir, { recursive: true });
mkdirSync(exportDir, { recursive: true });
// 清掉上一次的记录文件，保证内容是本次运行的真实产物。
for (const name of readdirSync(exportDir)) {
  if (name.endsWith('.png') || name.endsWith('.jpg')) unlinkSync(path.join(exportDir, name));
}

const SCENARIOS = [
  { id: 'cold', label: '冷开：只打开页面，不点任何入口', actions: [] },
  { id: 'zoom-only', label: '冷开 + 只点附图放大', actions: ['zoom'] },
  { id: 'export-only', label: '冷开 + 只点导出', actions: ['export'] },
  { id: 'both-zoom-export', label: '冷开 + 先放大后导出（连续点开）', actions: ['zoom', 'export'] },
  { id: 'both-export-zoom', label: '冷开 + 先导出后放大（反向顺序）', actions: ['export', 'zoom'] },
];

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const chromeVersion = browser.version();

const all = [];

for (const build of builds) {
  const server = await startServer(path.join(repoRoot, 'measurements/builds', build), { label: build });
  for (const scenario of SCENARIOS) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    // 记录脚本自己的行为：每个场景都需要点按钮，但“是否加载功能代码”由页面决定。
    await context.addInitScript(() => {
      window.__perfMarks = [];
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));
    page.on('console', (message) => {
      if (message.type() === 'error') pageErrors.push(message.text());
    });

    server.clearLog();
    const t0 = Date.now();
    await page.goto(server.baseUrl + '/', { waitUntil: 'networkidle' });
    const coldMs = Date.now() - t0;

    for (const action of scenario.actions) {
      await page.evaluate((feature) => window.__specimenDemo.open(feature), action);
      if (action === 'zoom') {
        await page.waitForFunction(
          () => document.querySelector('canvas[data-role="zoom-canvas"]')?.dataset.width,
          null,
          { timeout: 30000 },
        );
      }
    }

    // 导出场景里点“生成”，并取回实际产物字节（用于跨构建比对）
    let exported = null;
    const needsExport = scenario.actions.includes('export');
    if (needsExport) {
      await page.waitForFunction(
        () => document.querySelector('.panel[data-feature="export"]')?.dataset.status === 'ready',
        null,
        { timeout: 30000 },
      );
      await page.click('[data-role="export-run"]');
      await page.waitForFunction(
        () => document.querySelector('[data-role="export-preview"] img')?.dataset.width,
        null,
        { timeout: 30000 },
      );
      const payload = await page.evaluate(async () => {
        const img = document.querySelector('[data-role="export-preview"] img');
        const link = document.querySelector('.download-link');
        const blob = await (await fetch(link.href)).blob();
        const bytes = new Uint8Array(await blob.arrayBuffer());
        // 分块转 base64，避免 btoa 参数过长
        let binary = '';
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
          binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        return {
          width: Number(img.dataset.width),
          height: Number(img.dataset.height),
          bytes: blob.size,
          type: blob.type,
          filename: link.download,
          base64: btoa(binary),
        };
      });
      const raw = Buffer.from(payload.base64, 'base64');
      delete payload.base64;
      payload.sha256 = crypto.createHash('sha256').update(raw).digest('hex');
      // 只保留“内容唯一”的导出文件：两套构建若逐字节相同，就只落一份。
      const fileName = `${payload.sha256.slice(0, 12)}-${payload.filename}`;
      const target = path.join(exportDir, fileName);
      if (!existsSync(target)) writeFileSync(target, raw);
      payload.savedAs = existsSync(target) ? path.join('measurements/exports', fileName) : null;
      payload.dedupedAs = path.join('measurements/exports', fileName);
      exported = payload;
    }

    // 放大结果（若已打开）
    const zoom = await page.evaluate(() => {
      const canvas = document.querySelector('canvas[data-role="zoom-canvas"]');
      if (!canvas || !canvas.dataset.width) return null;
      const ctx = canvas.getContext('2d');
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      // 采样 64 个点做像素指纹，避免整图哈希开销
      let acc = 0;
      const step = Math.max(1, Math.floor(data.length / 64 / 4)) * 4;
      for (let i = 0; i < data.length; i += step) acc = (acc * 31 + data[i] + data[i + 1] * 3 + data[i + 2] * 7) >>> 0;
      return {
        width: canvas.width,
        height: canvas.height,
        elapsedMs: Number(canvas.dataset.elapsed),
        pixelFingerprint: acc.toString(16),
      };
    });

    const snapshot = await page.evaluate(() => window.__specimenSnapshot());

    // 浏览器侧资源计时（只统计本页实际发出的请求）
    const resources = await page.evaluate(() => {
      return performance.getEntriesByType('resource').map((entry) => ({
        name: new URL(entry.name).pathname,
        initiatorType: entry.initiatorType,
        startTime: Math.round(entry.startTime),
        duration: Math.round(entry.duration * 10) / 10,
        transferSize: entry.transferSize,
        encodedBodySize: entry.encodedBodySize,
        decodedBodySize: entry.decodedBodySize,
      }));
    });

    const nav = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      return nav
        ? {
            duration: Math.round(nav.duration),
            transferSize: nav.transferSize,
            encodedBodySize: nav.encodedBodySize,
            domContentLoaded: Math.round(nav.domContentLoadedEventEnd),
            load: Math.round(nav.loadEventEnd),
          }
        : null;
    });

    const serverLog = server.takeLog();

    all.push({
      build,
      scenario: scenario.id,
      label: scenario.label,
      actions: scenario.actions,
      chromeVersion,
      coldNavigationMs: coldMs,
      pageErrors,
      exported,
      zoom,
      snapshot,
      navigation: nav,
      resources,
      serverRequests: serverLog,
      serverTotals: {
        requests: serverLog.length,
        bytes: serverLog.reduce((sum, r) => sum + r.bytes, 0),
        statuses: serverLog.reduce((acc, r) => {
          acc[String(r.status)] = (acc[String(r.status)] || 0) + 1;
          return acc;
        }, {}),
      },
      resourceTotals: {
        requests: resources.length,
        encodedBodySize: resources.reduce((sum, r) => sum + r.encodedBodySize, 0),
        transferSize: resources.reduce((sum, r) => sum + r.transferSize, 0),
      },
    });

    await context.close();
  }
  await server.close();
}

await browser.close();

writeFileSync(path.join(outDir, 'records.json'), JSON.stringify({ chromeVersion, generatedAt: new Date().toISOString(), runs: all }, null, 2));

// markdown 摘要：构建字节 + 请求证据并排
const md = [];
md.push('# 真实 Chrome 记录', '');
md.push(`Chrome 版本：\`${chromeVersion}\`（Playwright \`channel: 'chrome'\`，全新 BrowserContext / 冷缓存）`, '');
md.push('字节口径：构建产物为磁盘未压缩大小；服务器不压缩；浏览器侧 `encodedBodySize` 为响应体字节。', '');

for (const build of builds) {
  md.push(`## 构建 ${build}`, '');
  md.push('| 场景 | 服务端请求数 | 服务端字节 | 浏览器 encodedBodySize | 加载的功能 | 打开两功能后的 pica 命名空间 |');
  md.push('| --- | ---: | ---: | ---: | --- | --- |');
  for (const run of all.filter((r) => r.build === build)) {
    const pica = run.snapshot.pica;
    const picaText = pica
      ? `distinct=${pica.distinctNamespaces}, sameObject=${pica.sameNamespaceObject}`
      : '未加载';
    md.push(
      `| ${run.label} | ${run.serverTotals.requests} | ${run.serverTotals.bytes} | ${run.resourceTotals.encodedBodySize} | ${run.snapshot.loadedFeatures.join(', ') || '无'} | ${picaText} |`,
    );
  }
  md.push('');
  md.push('各场景请求的脚本（服务端日志，按到达顺序）：', '');
  for (const run of all.filter((r) => r.build === build)) {
    const scripts = run.serverRequests.filter((r) => r.path.endsWith('.js')).map((r) => `${r.path}(${r.bytes}B)`);
    md.push(`- **${run.scenario}**：${scripts.length ? scripts.join(' → ') : '无 JS 请求（仅 HTML/图片）'}`);
  }
  md.push('');
}

writeFileSync(path.join(outDir, 'records.md'), md.join('\n'));
console.log(md.join('\n'));
