#!/usr/bin/env node
/*
 * rebuild-report.mjs —— 不重跑 Chrome，直接用 run/lab 下已有的
 * cdp/<场景>.json 与 restore|reload/*.jsonl 重新生成 docs/bfcache-chrome-report.md
 * 和 run/lab/lab-summary.json。调整报告文案/归因逻辑后用它快速重建。
 *
 * 用法：node tools/rebuild-report.mjs
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReport } from './report.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');
const OUT = path.join(REPO, 'run', 'lab');
const DOC_REPORT = path.join(REPO, 'docs', 'bfcache-chrome-report.md');

function readJsonl(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

const cdpDir = path.join(OUT, 'cdp');
const files = existsSync(cdpDir)
  ? readdirSync(cdpDir).filter((f) => /^\d{2}-.*\.json$/.test(f)).sort()
  : [];
if (!files.length) {
  console.error('未找到 run/lab/cdp/<场景>.json，请先运行 node tools/run-chrome-lab.mjs');
  process.exit(1);
}
const results = files.map((f) => JSON.parse(readFileSync(path.join(cdpDir, f), 'utf8')));

const logs = {
  restore: {
    requests: readJsonl(path.join(OUT, 'restore', 'requests.jsonl')),
    events: readJsonl(path.join(OUT, 'restore', 'events.jsonl'))
  },
  reload: {
    requests: readJsonl(path.join(OUT, 'reload', 'requests.jsonl')),
    events: readJsonl(path.join(OUT, 'reload', 'events.jsonl'))
  }
};

const summaryPath = path.join(OUT, 'lab-summary.json');
let env = {};
if (existsSync(summaryPath)) {
  try { env = JSON.parse(readFileSync(summaryPath, 'utf8')).environment || {}; } catch {}
}
env = {
  generatedAt: new Date().toISOString(),
  rebuiltFrom: 'run/lab artifacts',
  chromePath: env.chromePath,
  headed: env.headed,
  node: env.node || process.version,
  platform: env.platform || (process.platform + ' ' + process.arch),
  portRestore: env.portRestore,
  portReload: env.portReload
};

const { summary, markdown } = buildReport({ results, logs, env, outDir: OUT, docReport: DOC_REPORT });
writeFileSync(DOC_REPORT, markdown);
writeFileSync(summaryPath, JSON.stringify(summary, null, 2));

console.log(`已重建报告：${path.relative(REPO, DOC_REPORT)}`);
for (const s of summary.scenarios) {
  const fails = s.assertions.filter((a) => !a.pass);
  console.log(`${s.name}  ${fails.length ? '❌ ' + fails.length + ' 项未通过' : '✅ 全部通过'}（${s.outcome || s.kind}）`);
}
