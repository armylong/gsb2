// 首屏预算检查入口：构建依赖图 + 真实 Chrome 双引擎，输出门槛结论与对账报告。
// 用法：node check/run-check.js --config check/budgets.json [--static-only] [--json <path>]
import { parseArgs } from 'node:util';
import { resolve, dirname, join } from 'node:path';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { buildSizeTable, fmt } from './lib/sizes.js';
import { analyzeStatic } from './lib/static-graph.js';
import { analyzeChrome, resolveChrome } from './lib/chrome-runner.js';
import { startServer } from './lib/static-server.js';
import { evaluate, renderResources } from './lib/evaluator.js';
import { diffEngines, explainDiff } from './lib/diff.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    config: { type: 'string' },
    'static-only': { type: 'boolean', default: false },
    json: { type: 'string' },
  },
});
if (!values.config) {
  console.error('缺少 --config，例如 --config check/budgets.json');
  process.exit(2);
}

const config = (await import(resolve(repoRoot, values.config), { with: { type: 'json' } })).default;
const distDir = resolve(repoRoot, config.distDir);
if (!existsSync(distDir)) {
  console.error(`产物目录不存在：${config.distDir}（绝对路径 ${distDir}）。请先运行 npm run build${config.distDir === 'dist-fail' ? ':fail' : ''}。`);
  process.exit(2);
}

console.log('═'.repeat(78));
console.log(`首屏包预算检查  产物目录: ${config.distDir}`);
console.log('═'.repeat(78));

// ---------- 引擎一：构建依赖图 ----------
console.time('静态依赖分析');
const sizeTable = buildSizeTable(distDir);
const staticResult = analyzeStatic(distDir, config.routes, config.interactions);
const staticEval = evaluate(config, staticResult, sizeTable);
console.timeEnd('静态依赖分析');

// ---------- 引擎二：真实 Chrome ----------
let chromeResult = null;
let chromeError = null;
let server = null;
if (!values['static-only']) {
  if (!resolveChrome()) {
    chromeError = '未找到系统 Chrome，跳过实测引擎（可设 CHROME_PATH 或加 --static-only）';
  } else {
    try {
      console.time('Chrome 实测');
      server = await startServer(distDir);
      chromeResult = await analyzeChrome(server.origin, config.routes, config.interactions);
      console.timeEnd('Chrome 实测');
    } catch (err) {
      chromeError = err.stack || String(err);
    } finally {
      server?.server.close();
    }
  }
}
const chromeEval = chromeResult ? evaluate(config, chromeResult, sizeTable) : null;
const diffReport = chromeResult ? diffEngines(staticResult, chromeResult, config, sizeTable) : null;

// ---------- 控制台报告 ----------
function printEval(label, evalResult) {
  console.log('\n' + '─'.repeat(78));
  console.log(`【${label}】门槛判定（压缩后传输大小，同一访问内共用资源只计一次）`);
  console.log('─'.repeat(78));
  for (const r of evalResult.routes) {
    const mark = (over) => (over ? '❌ 超限' : '✅ 通过');
    console.log(`\n▶ 路由 ${r.id} (${r.path})`);
    console.log(
      `  首屏      ${mark(r.firstScreen.over)}  ${fmt(r.firstScreen.total)} / 上限 ${fmt(r.firstScreen.limit)}`,
    );
    if (r.firstScreen.over) {
      console.log('  实际参与首屏的资源：');
      renderResources(r.firstScreen.resources).forEach((l) => console.log(l));
    }
    console.log(
      `  交互增量  ${mark(r.interaction.over)}  ${fmt(r.interaction.total)} / 上限 ${fmt(r.interaction.limit)}`,
    );
    if (r.interaction.over) {
      console.log('  交互新增资源：');
      renderResources(r.interaction.resources).forEach((l) => console.log(l));
    }
    for (const e of r.engineErrors) console.log(`  ⚠ 交互执行异常: ${e.error}`);
  }
  console.log(`\n未被任何访问命中的产物（不参与预算，变大也不拦）：`);
  for (const o of evalResult.orphanFiles) {
    console.log(`  - ${o.file}  ${fmt(o.transfer)}（原始 ${fmt(o.raw)}）`);
  }
}

printEval('引擎一 · 构建依赖图', staticEval);
if (chromeEval) printEval('引擎二 · 真实 Chrome', chromeEval);
if (chromeError) console.log(`\n⚠ Chrome 引擎未运行：${chromeError}`);

if (diffReport) {
  console.log('\n' + '─'.repeat(78));
  console.log('【双引擎对账】差异归属（有差异时说明是哪一边多算）');
  console.log('─'.repeat(78));
  let anyDiff = false;
  for (const d of diffReport) {
    if (d.consistent) {
      console.log(`▶ ${d.route} / ${d.phaseLabel}：两引擎资源集合与压缩大小一致 ✅`);
      continue;
    }
    anyDiff = true;
    console.log(`▶ ${d.route} / ${d.phaseLabel}：存在差异 ⚠`);
    explainDiff(d).forEach((l) => console.log(l));
  }
  if (!anyDiff) console.log('全部路由、全部阶段两引擎口径一致。');
}

// ---------- JSON 报告（本地重放/CI 归档用） ----------
const reportDir = join(repoRoot, 'check/reports');
mkdirSync(reportDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const reportPath = values.json
  ? resolve(repoRoot, values.json)
  : join(reportDir, `budget-${stamp}.json`);
writeFileSync(
  reportPath,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      config: values.config,
      distDir: config.distDir,
      static: staticEval,
      chrome: chromeEval,
      diff: diffReport,
      chromeSkippedReason: chromeError,
      failed: (chromeEval || staticEval).failed,
    },
    null,
    2,
  ),
);
writeFileSync(join(reportDir, 'latest.json'), JSON.stringify({ report: reportPath }, null, 2));
console.log(`\nJSON 报告已写入: ${reportPath}`);

const verdict = (chromeEval || staticEval).failed;
console.log('\n' + (verdict ? '❌ 预算检查失败' : '✅ 预算检查通过'));
process.exit(verdict ? 1 : 0);
