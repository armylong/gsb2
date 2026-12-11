/**
 * 生成可复查的新旧两份报告（各 50,000 条，自包含限值快照）。
 * 运行：npm run reports  （Node 22 原生 strip-types，无需额外构建）
 *
 * 场景：
 * - old-report.json：按 v1（后被作废）公差判定后确认，保留「整批看着通过」的历史口径；
 * - new-report.json：同一工单按 v2 现行公差重新判定；其中一个测点先更正读数再判定，
 *   证明新结论与更正后的读数一致，且晚回来的旧批次无法覆盖它（由单测与 E2E 共同验证）。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateJob } from '../src/core/synthetic.ts';
import { ReviewStore } from '../src/core/store.ts';
import { judgeBatch } from '../src/core/engine.ts';
import type { ConfirmedReport } from '../src/core/types.ts';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '..', 'public', 'reports');
mkdirSync(outDir, { recursive: true });

function confirm(store: ReviewStore, toleranceId: string): ConfirmedReport {
  const tol = store.getTolerance(toleranceId)!;
  const readings = new Map(store.states.map((s) => [s.pointId, s.readingUm]));
  const results = judgeBatch(store.job.points, readings, tol);
  const run = store.startBatchRun(toleranceId);
  store.applyBatchResults(run.runId, Array.from(results.values()), 1);
  store.finishBatchRun(run.runId);
  return store.confirmReport(toleranceId);
}

const now = Date.parse('2026-12-12T08:00:00+08:00');
const data = generateJob(20261212, now);

// ---- 旧报告：v1 公差（当时仍有效），确认后再作废 ----
const storeOld = new ReviewStore(structuredClone(data));
const oldReport = confirm(storeOld, 'tol-v1');
oldReport.reportId = 'RPT-V1-20261212-OLD';
oldReport.confirmedAt = now - 7_200_000;
oldReport.superseded = true; // 交付时 v1 已作废

// ---- 新报告：v2 公差；演示中途更正一个测点 ----
const storeNew = new ReviewStore(structuredClone(data));
const correctedPoint = storeNew.states.find(
  (s) => s.previousReadingUm !== null
)!;
const beforeCorrection = correctedPoint.readingUm;
// 模拟旧批次晚回来：先发起 v1 批次（不应用），期间更正读数
const staleRun = storeNew.startBatchRun('tol-v1');
storeNew.updateReading(correctedPoint.pointId, (beforeCorrection ?? 0) - 30);
// 旧批次带着旧快照回来 —— 该条必须被跳过
const staleItems = storeNew.states.map((s) => ({
  pointId: s.pointId,
  verdict: 'pass' as const,
  readingSnapshot:
    s.pointId === correctedPoint.pointId ? beforeCorrection : s.readingUm
}));
const guard = storeNew.applyBatchResults(staleRun.runId, staleItems);
const newReport = confirm(storeNew, 'tol-v2');
newReport.reportId = 'RPT-V2-20261212-NEW';
newReport.confirmedAt = now;
newReport.superseded = false;

// 在新报告里带上演示元信息（额外字段，不影响核对视图解析）
const meta = {
  generatedAt: new Date().toISOString(),
  scenario: {
    correctedPointId: correctedPoint.pointId,
    readingBeforeUm: beforeCorrection,
    readingAfterUm: correctedPoint.readingUm,
    staleBatchSkipped: guard.skipped,
    staleBatchApplied: guard.applied,
    note: '旧批次结果晚于读数更正回来，该测点被过期防护跳过；新报告仅含 v2 口径判定'
  }
};

writeFileSync(
  join(outDir, 'old-report.json'),
  JSON.stringify(oldReport, null, 0)
);
writeFileSync(
  join(outDir, 'new-report.json'),
  JSON.stringify({ ...newReport, ...meta }, null, 0)
);

// 人类可读摘要
const summary = [
  '# 交付报告摘要（由 scripts/gen-reports.ts 生成）',
  '',
  `生成时间：${meta.generatedAt}`,
  '',
  '## 旧报告 RPT-V1-20261212-OLD（v1 公差，确认后该公差已作废）',
  `- 条目：${oldReport.summary.total}，正常 ${oldReport.summary.pass}，超差 ${oldReport.summary.fail}，缺测 ${oldReport.summary.missing}`,
  '- 报告内嵌 v1 限值快照，作废后仍可逐条打开核对（报告核对页可载入）。',
  '',
  '## 新报告 RPT-V2-20261212-NEW（v2 现行公差）',
  `- 条目：${newReport.summary.total}，正常 ${newReport.summary.pass}，超差 ${newReport.summary.fail}，缺测 ${newReport.summary.missing}`,
  `- 演示更正测点：${meta.scenario.correctedPointId}，读数 ${meta.scenario.readingBeforeUm}µm → ${meta.scenario.readingAfterUm}µm`,
  `- 过期防护：旧批次晚回来时跳过 ${guard.skipped} 条、应用 ${guard.applied} 条；被更正测点未被覆盖`,
  '',
  '## 判定口径',
  '- 所有读数与限值均为整数微米；上下限含端点；页面 mm/inch 舍入显示不参与判定。',
  '- 每个报告的全部条目同属一套公差，确认时逐条校验判定快照与读数一致。'
].join('\n');
writeFileSync(join(outDir, 'README.md'), summary + '\n');

console.log(summary);
console.log(`\n报告已写入 ${outDir}`);
