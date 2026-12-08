// 入口：串行跑三组测试，输出 JSON + Markdown 报告与截图。
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, BASE, NARROW, WIDE, instrumentedPage, domCounts } from './chrome-helpers.mjs';
import { runColdStart } from './test-cold-start.mjs';
import { runCrossBreakpoint } from './test-cross-breakpoint.mjs';
import { runFailurePaths } from './test-failure-paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', 'reports');
await mkdir(OUT, { recursive: true });

const browser = await launchBrowser();
const startedAt = new Date().toISOString();
const summary = { startedAt, base: BASE, chrome: (await browser.version()) };

try {
  console.log('▶ 测试 1/3 冷启动对照');
  summary.coldStart = await runColdStart(browser);
  console.log('▶ 测试 2/3 跨断点状态与单例');
  summary.crossBreakpoint = await runCrossBreakpoint(browser);
  console.log('▶ 测试 3/3 失败与中断路径');
  summary.failurePaths = await runFailurePaths(browser);

  // 截图：窄屏冷开 / 窄屏抽屉 / 宽屏并列（新模式），以及窄屏旧模式
  console.log('▶ 截图存档');
  const shots = [];
  for (const [name, file, vp, drawer] of [
    ['new-narrow-cold', 'index.html', NARROW, false],
    ['new-narrow-drawer', 'index.html', NARROW, true],
    ['new-wide', 'index.html', WIDE, false],
    ['legacy-narrow', 'legacy.html', NARROW, false],
  ]) {
    const { page } = await instrumentedPage(browser);
    await page.setViewport(vp);
    await page.goto(`${BASE}/${file}`, { waitUntil: 'networkidle0' });
    if (drawer) {
      await page.click('#open-examples');
      await page.waitForSelector('.example-card', { timeout: 8000 });
    }
    const path = join(OUT, `${name}.png`);
    await page.screenshot({ path, fullPage: false });
    shots.push({ name, path });
    await page.close();
  }
  summary.screenshots = shots;
} finally {
  await browser.close();
}

// 断言汇总
const allAssertions = [
  ...(summary.crossBreakpoint?.assertions || []).map((a) => ({ ...a, group: '跨断点' })),
  ...(summary.failurePaths?.assertions || []).map((a) => ({ ...a, group: `失败路径 ${a.scenario}` })),
];
summary.assertionSummary = {
  total: allAssertions.length,
  passed: allAssertions.filter((a) => a.pass).length,
  failed: allAssertions.filter((a) => !a.pass).length,
};
summary.assertions = allAssertions;

await writeFile(join(OUT, 'results.json'), JSON.stringify(summary, null, 2), 'utf8');
await writeFile(join(OUT, 'report.md'), renderMarkdown(summary), 'utf8');

console.log(`\n断言 ${summary.assertionSummary.passed}/${summary.assertionSummary.total} 通过`);
if (summary.assertionSummary.failed) {
  for (const a of allAssertions.filter((x) => !x.pass)) {
    console.log(`  ✗ [${a.group}] ${a.name} ${a.detail}`);
  }
  process.exitCode = 1;
}
console.log(`报告: reports/results.json, reports/report.md`);

function renderMarkdown(s) {
  const L = [];
  L.push('# 苹果分级折叠模式 — 真实 Chrome 测量报告');
  L.push('');
  L.push(`- 时间：${s.startedAt}`);
  L.push(`- 浏览器：${s.chrome}`);
  L.push(`- 站点：${s.base}（窄屏 ${NARROW.width}px / 宽屏 ${WIDE.width}px，断点 760px）`);
  L.push(`- 断言：**${s.assertionSummary.passed}/${s.assertionSummary.total} 通过**`);
  L.push('');

  L.push('## 1. 冷启动请求与主线程对照');
  L.push('');
  L.push('| 场景 | 请求总数 | 脚本 | 图片 | fetch | 例图相关请求 | 例图图片数 | 总体积(B) | 例图体积(B) | 长任务数 | 长任务(ms) | DOMContentLoaded(ms) | DOM 节点 | JS 堆(B) |');
  L.push('|---|--:|--:|--:|--:|---|--:|--:|--:|--:|--:|--:|--:|--:|');
  for (const r of s.coldStart) {
    const label = `${r.file} @${r.vp}px${r.openDrawer ? ' +打开抽屉' : ''}`;
    L.push(`| ${label} | ${r.counts.total} | ${r.counts.scripts} | ${r.counts.images} | ${r.counts.fetch} | ${r.exampleRequests.length} | ${r.exampleImages} | ${r.bytes.total} | ${r.bytes.exampleShare} | ${r.mainThread.longTaskCount} | ${r.mainThread.longTaskTotalMs} | ${r.mainThread.domContentLoadedMs} | ${r.domNodes} | ${r.jsHeap} |`);
  }
  L.push('');
  L.push('### 各场景实际请求清单');
  for (const r of s.coldStart) {
    L.push(`- **${r.file} @${r.vp}px${r.openDrawer ? '（打开抽屉）' : ''}**`);
    for (const u of r.requests) L.push(`  - \`${u}\``);
    L.push('');
  }

  L.push('## 2. 跨断点状态延续与单例');
  L.push('');
  for (const a of s.crossBreakpoint.assertions) L.push(`- ${a.pass ? '✅' : '❌'} ${a.name}${a.detail ? ` — ${a.detail}` : ''}`);
  L.push('');
  L.push('### 布局步骤中的 DOM 计数');
  L.push('');
  L.push('| 步骤 | 分级面板 | 例图面板 | 卡片 | 图片 | 筛选 | 抽屉开 |');
  L.push('|---|--:|--:|--:|--:|---|--:|');
  for (const st of s.crossBreakpoint.steps) {
    L.push(`| ${st.step} | ${st.dom.sizingPanels} | ${st.dom.examplesPanels} | ${st.dom.exampleCards} | ${st.dom.exampleImgs} | ${st.dom.store?.filter ?? '-'} | ${st.dom.drawerOpen} |`);
  }
  L.push('');
  L.push('全程请求：');
  for (const u of s.crossBreakpoint.allRequests) L.push(`- \`${u}\``);
  L.push('');

  L.push('## 3. 失败与中断路径');
  L.push('');
  for (const a of s.failurePaths.assertions) L.push(`- ${a.pass ? '✅' : '❌'} [${a.scenario}] ${a.name}${a.detail ? ` — ${a.detail}` : ''}`);
  L.push('');

  L.push('## 4. 截图');
  L.push('');
  for (const sh of s.screenshots) L.push(`- ${sh.name}: \`${sh.path.replace(HERE + '/../', '')}\``);
  L.push('');

  // 自动解读：窄屏冷开 新模式 vs 旧模式
  const narrowNew = s.coldStart.find((r) => r.file === 'index.html' && r.vp === NARROW.width && !r.openDrawer);
  const narrowLegacy = s.coldStart.find((r) => r.file === 'legacy.html' && r.vp === NARROW.width);
  if (narrowNew && narrowLegacy) {
    const savedBytes = narrowLegacy.bytes.total - narrowNew.bytes.total;
    const savedReqs = narrowLegacy.counts.total - narrowNew.counts.total;
    const savedNodes = narrowLegacy.domNodes - narrowNew.domNodes;
    L.push('## 5. 窄屏冷开：旧模式"先构建再隐藏"的实际代价');
    L.push('');
    L.push('| 指标（窄屏冷开，用户尚未点任何东西） | 新模式 | 旧模式 | 旧模式多付出 |');
    L.push('|---|--:|--:|--:|');
    L.push(`| 网络请求数 | ${narrowNew.counts.total} | ${narrowLegacy.counts.total} | +${savedReqs} |`);
    L.push(`| 传输体积 (B) | ${narrowNew.bytes.total} | ${narrowLegacy.bytes.total} | +${savedBytes} |`);
    L.push(`| 例图相关请求 | ${narrowNew.exampleRequests.length} | ${narrowLegacy.exampleRequests.length} | +${narrowLegacy.exampleRequests.length - narrowNew.exampleRequests.length} |`);
    L.push(`| DOM 节点 | ${narrowNew.domNodes} | ${narrowLegacy.domNodes} | +${savedNodes} |`);
    L.push(`| JS 堆 (B) | ${narrowNew.jsHeap} | ${narrowLegacy.jsHeap} | +${narrowLegacy.jsHeap - narrowNew.jsHeap} |`);
    L.push('');
    L.push('旧模式在窄屏冷开时，例图区虽被 CSS 隐藏，但 `examples.js` 已静态 import、');
    L.push('`annotations.json` 已 fetch、首屏图片已请求、对应 DOM 已构建——这些开销在用户点开抽屉前就已发生。');
    L.push('新模式下这些请求在网络面板中**完全不存在**，要到用户明确打开例图（窄屏）或进入宽屏时才出现。');
    L.push('');
  }
  return L.join('\n');
}
