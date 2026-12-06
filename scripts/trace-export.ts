/**
 * 从导出的 SVG 图样反查一个街区：
 *   图样 → data-value/data-state → data-bin → 图例 data-lo/data-hi → 结论。
 *
 * 用法：npx tsx scripts/trace-export.ts <svg 路径> [月 mar|apr] [街区 id]
 * 只读图样属性，不依赖应用内部状态，可与页面上的「图样反查演示」互相印证。
 */

import { readFileSync } from 'node:fs';
import { traceFromSvg, parseExportSvg } from '../src/lib/traceSvg.ts';

const file = process.argv[2];
if (!file) {
  console.error('用法：npx tsx scripts/trace-export.ts <svg 路径> [mar|apr] [街区 id]');
  process.exit(2);
}
const month = (process.argv[3] ?? 'mar') as 'mar' | 'apr';
const blockId = process.argv[4] ?? 'wuqiao';

const svg = readFileSync(file, 'utf8');
const sample = parseExportSvg(svg);
const result = traceFromSvg(svg, month, blockId);

console.log(`图样：${file}`);
console.log(`口径：${sample.metric}（单位 ${sample.unit}）`);
console.log(
  '图例边界：' +
    Object.entries(sample.scales)
      .map(([m, s]) => `${m}: ${s.bins.map((b) => `[${b.lo}, ${b.hi}${b.hiInc ? ']' : ')'}`).join(' ')}`)
      .join('；'),
);
console.log('');
for (const step of result.steps) {
  console.log(`${step.title}`);
  console.log(`  ${step.body}\n`);
}
console.log(result.found ? `结论：${result.summary}` : `未找到：${result.summary}`);
process.exit(result.found ? 0 : 1);
