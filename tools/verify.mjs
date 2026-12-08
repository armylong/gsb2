import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 校验报告的关键不变量。只读 reports/summary.json，不重新跑浏览器。
// 用法：npm run coverage && npm run report && npm test

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const summaryPath = path.join(root, 'reports', 'summary.json');
if (!fs.existsSync(summaryPath)) {
  console.error('缺少 reports/summary.json，请先运行 npm run coverage && npm run report');
  process.exit(1);
}
const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) {
    console.log(`✓ ${name}`);
  } else {
    failures += 1;
    console.error(`✗ ${name}${detail ? ' — ' + detail : ''}`);
  }
}

// 1. 普通录入行为在 ref / split 两版一致。
check('普通录入行为两版一致', summary.behaviorMatch === true, JSON.stringify(summary.recordStates).slice(0, 200));

// 2. 冷开时 ref 首屏载入全部功能（含二级页），split 只载入一级页。
const cold = summary.perPhase;
check(
  '冷开时两版执行覆盖相同（拆分不改变已执行代码）',
  cold.ref.cold.coveredLines === cold.split.cold.coveredLines,
  `ref=${cold.ref.cold.coveredLines} split=${cold.split.cold.coveredLines}`,
);

const loadCold = summary.loads;
check(
  '冷开时 split 首屏载入的字节少于 ref',
  sumBytes(loadCold.split.cold) < sumBytes(loadCold.ref.cold),
  `split=${sumBytes(loadCold.split.cold)} ref=${sumBytes(loadCold.ref.cold)}`,
);
check(
  'split 的二级页产物在冷开/填一条时未载入',
  !(loadCold.split.cold?.chunks ?? []).some((c) => c.fileName.includes('secondary'))
    && !(loadCold.split.record?.chunks ?? []).some((c) => c.fileName.includes('secondary')),
);

// 3. 分类：两版分类结果一致。
const cats = (v) => summary.classification[v].map((f) => `${f.file}|${f.tag}|${f.category}`).sort().join('\n');
check('ref 与 split 功能分类一致', cats('ref') === cats('split'));

// 4. 死代码类必须两版都判为「实现中已没走到」。
for (const tag of ['debounce', 'now-stamp', 'entry-dead-undo', 'entry-dead-export']) {
  for (const v of ['ref', 'split']) {
    const f = summary.classification[v].find((x) => x.tag === tag);
    check(`\`${tag}\`（${v}）判为实现中已没走到`, f && f.category === 'dead', f?.category);
  }
}

// 5. 二级页功能必须判为「应延后到第二入口」。
for (const tag of ['import-check-handler', 'review-load', 'review-submit-handler', 'secondary-mount']) {
  for (const v of ['ref', 'split']) {
    const f = summary.classification[v].find((x) => x.tag === tag);
    check(`\`${tag}\`（${v}）判为应延后到第二入口`, f && f.category === 'deferred', f?.category);
  }
}

// 6. 语句级复核：判为延后的功能在直接进入二级页时函数体确实执行。
const secondaryDive = new Map((summary.deepDive.secondary.split ?? []).map((f) => [`${f.file}|${f.tag}`, f]));
for (const tag of ['import-check-handler', 'review-load', 'review-submit-handler', 'secondary-mount']) {
  const f = summary.classification.split.find((x) => x.tag === tag);
  const d = f && secondaryDive.get(`${f.file}|${f.tag}`);
  check(`\`${tag}\` 直接进入二级页后函数体已执行`, !!d && d.functionBodyExecuted === true);
}

// 7. 语句级复核：判为死代码的功能在两种场景下函数体都不执行。
const primaryDive = new Map((summary.deepDive.primary.split ?? []).map((f) => [`${f.file}|${f.tag}`, f]));
for (const tag of ['debounce', 'now-stamp', 'entry-dead-undo', 'entry-dead-export']) {
  const f = summary.classification.split.find((x) => x.tag === tag);
  const d = f && primaryDive.get(`${f.file}|${f.tag}`);
  check(`\`${tag}\` 主路径函数体未执行`, !!d && d.functionBodyExecuted === false);
}

// 8. 页面运行无错误。
check('四轮场景均无页内错误', (summary.pageErrors ?? []).length === 0, JSON.stringify(summary.pageErrors ?? []).slice(0, 200));
check('两版产物均存在', !!summary.artifacts.ref && !!summary.artifacts.split);

function sumBytes(entry) {
  if (!entry) return 0;
  return entry.chunks.reduce((n, c) => n + c.bytes, 0);
}

console.log('');
if (failures) {
  console.error(`${failures} 项校验失败`);
  process.exit(1);
}
console.log('全部校验通过');
