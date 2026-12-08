// tools/run-all.mjs —— 一键可重放流水线：
//   build → 起本地慢资源服务器 → 真实 Chrome 采集 3构建×2视口 → 分析/像素比对/判定 → 生成报告
// 用法：node tools/run-all.mjs [--keep-server]（默认采集完关闭服务器）

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAll, ROOT } from './build.mjs';
import { startServer } from './server.mjs';
import { launchBrowser, runScenario, VARIANTS, VIEWPORTS } from './capture.mjs';
import { analyzeRun } from './analyze.mjs';
import { writeReport, REPORT_DIR } from './report.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const args = process.argv.slice(2);
  const slowMs = Number(process.env.SLOW_MS || 1600);
  const runId = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outRoot = path.join(ROOT, 'artifacts', 'runs', runId);
  await mkdir(outRoot, { recursive: true });

  console.log('== [1/5] 构建三个变体 ==');
  await buildAll({ clean: true });

  console.log('== [2/5] 启动本地服务器（parts-diagram.js 延迟 ' + slowMs + 'ms） ==');
  const server = await startServer({ root: path.join(ROOT, 'dist'), port: 0, slowMs, quiet: false });
  console.log('    base = ' + server.baseUrl);

  console.log('== [3/5] 真实 Chrome 采集 ==');
  const browser = await launchBrowser();
  try {
    for (const variant of VARIANTS) {
      for (const vp of VIEWPORTS) {
        console.log(`  -- ${variant} @ ${vp.key} (${vp.width}×${vp.height})`);
        const r = await runScenario(browser, {
          baseUrl: server.baseUrl, variant, viewport: vp, outRoot, runId,
        });
        const shiftCount = r.manifest.events.filter((e) => e.type === 'layout-shift').length;
        console.log(`     shots=${r.manifest.shots.length} shifts=${shiftCount} mountT=${r.manifest.mountT}ms errors=${r.manifest.pageErrors.length}`);
      }
    }
  } finally {
    await browser.close();
    await server.close();
  }

  console.log('== [4/5] 分析、几何/CLS 计算与像素比对 ==');
  const analysis = await analyzeRun(outRoot);
  for (const c of analysis.checks) console.log(`    ${c.pass ? 'PASS' : 'FAIL'}  ${c.label} — ${c.detail}`);

  console.log('== [5/5] 生成报告 ==');
  await writeReport(analysis, REPORT_DIR);
  await writeFile(path.join(ROOT, 'artifacts', 'latest.json'), JSON.stringify({ runId, report: 'artifacts/report/index.html' }, null, 2));

  console.log('');
  console.log('============================================================');
  console.log(' 运行目录 : ' + path.relative(ROOT, outRoot));
  console.log(' 报告     : artifacts/report/index.html （浏览器直接打开）');
  console.log(' 摘要     : artifacts/report/SUMMARY.md');
  console.log(' 总体判定 : ' + (analysis.pass ? 'PASS ✅' : 'FAIL ❌'));
  console.log('============================================================');

  if (!analysis.pass) process.exitCode = 1;
}

main().catch((err) => {
  console.error('[run-all] 流水线失败：', err);
  process.exit(1);
});
