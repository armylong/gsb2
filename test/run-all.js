'use strict';

/**
 * 端到端测试入口
 *   1. 启动本地静态服务器（API 带可复现延迟）
 *   2. 用真实 Chrome 依次跑 鼠标 / 键盘 / 触屏 / 竞态 四组用例
 *   3. 汇总：每路径首次正确显示耗时、请求清单、无意经过产生的额外下载
 *   结果写入 test-results/ 并在终端打印
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { closeBrowser, RESULTS_DIR, DELAY } = require('./helpers');

const mouseTests = require('./mouse.test');
const keyboardTests = require('./keyboard.test');
const touchTests = require('./touch.test');
const raceTests = require('./race.test');

const GROUPS = [
  { name: '鼠标指针', tests: mouseTests },
  { name: '键盘', tests: keyboardTests },
  { name: '触屏', tests: touchTests },
  { name: '竞态与去重', tests: raceTests },
];

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server.js')], {
      env: { ...process.env, PORT: '4173' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => {
      const line = chunk.toString().trim();
      if (line.includes('"listening"')) resolve(child);
      process.stdout.write('[server] ' + line + '\n');
    });
    child.stderr.on('data', (chunk) => process.stderr.write('[server-err] ' + chunk));
    child.on('exit', (code) => {
      if (code !== 0 && code !== null) reject(new Error('server exited ' + code));
    });
    setTimeout(() => reject(new Error('server start timeout')), 5000);
  });
}

async function main() {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const server = await startServer();
  const startedAt = new Date().toISOString();
  const report = { startedAt, simulatedApiDelayMs: DELAY, groups: [], totals: { pass: 0, fail: 0 } };

  try {
    for (const group of GROUPS) {
      const g = { name: group.name, cases: [] };
      for (const test of group.tests) {
        const t0 = Date.now();
        let result;
        try {
          result = await test();
        } catch (e) {
          result = { pass: false, error: e.message };
        }
        result.durationMs = Date.now() - t0;
        g.cases.push(result);
        report.totals[result.pass ? 'pass' : 'fail']++;
        const mark = result.pass ? 'PASS' : 'FAIL';
        console.log(`  [${mark}] ${result.id} ${result.name} (${result.durationMs}ms)` +
          (result.error ? `\n         └─ ${result.error}` : ''));
      }
      report.groups.push(g);
    }
  } finally {
    await closeBrowser();
    server.kill();
  }

  /* ---------------- 汇总指标 ---------------- */

  const timingRows = [];
  for (const g of report.groups) {
    for (const c of g.cases) {
      if (c.metrics && c.metrics.firstCorrectDisplayMs !== undefined) {
        timingRows.push({
          case: c.id,
          input: g.name,
          name: c.name,
          ...c.metrics,
          simulatedApiDelayMs: c.metrics.simulatedApiDelay ?? DELAY,
        });
      }
    }
  }

  // “无意经过的额外下载”：所有用例实际请求数中，超出预期最小集合的部分
  const extraDownloads = [];
  for (const g of report.groups) {
    for (const c of g.cases) {
      const reqs = Array.isArray(c.requests) ? c.requests : [];
      if (c.id === 'T2' || c.id === 'T3' || c.id === 'T5' || c.id === 'T8') {
        // 这四类用例的预期请求数为 0，任何请求都是无意下载
        if (reqs.length > 0) {
          extraDownloads.push({ case: c.id, name: c.name, unexpected: reqs });
        }
      }
    }
  }

  report.timing = timingRows;
  report.extraDownloads = extraDownloads;
  report.finishedAt = new Date().toISOString();

  const outFile = path.join(RESULTS_DIR, 'report.json');
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));

  console.log('\n================ 汇总 ================');
  console.log(`通过 ${report.totals.pass} / 失败 ${report.totals.fail}（模拟 API 延迟 ${DELAY}ms）`);
  console.log('\n首次正确显示说明耗时：');
  for (const r of timingRows) {
    console.log(`  ${r.case} [${r.input}] ${r.firstCorrectDisplayMs}ms  ${r.name}`);
  }
  console.log('\n无意经过产生的额外下载：');
  if (extraDownloads.length === 0) {
    console.log('  无 —— T2/T3/T5/T8 四类“经过/聚焦/滚动/取消”场景请求数均为 0');
  } else {
    for (const e of extraDownloads) console.log(`  ${e.case} ${e.name}: ${e.unexpected.join(',')}`);
  }
  console.log('\n完整报告: ' + outFile);

  process.exitCode = report.totals.fail === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
