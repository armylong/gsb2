/**
 * 生成一例「导出图样」，并打印反查指令。
 * 用法：npx tsx scripts/make-example.ts [输出路径]
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createInitialState, effectiveBuckets } from '../src/lib/state.ts';
import { buildExportSvg } from '../src/lib/export.ts';

const out = resolve(process.argv[2] ?? 'out/umbrella-sample.svg');
const state = createInitialState('light', 'count');
const eff = effectiveBuckets(state);
const svg = buildExportSvg({
  theme: state.theme,
  metric: state.metric,
  link: state.link,
  months: ['mar', 'apr'],
  buckets: eff,
  title: '虚构社区 · 借伞次数两期图样（示例）',
});
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, svg, 'utf8');
console.log(`已写出 ${out}`);
console.log(`反查示例：npx tsx scripts/trace-export.ts ${out} mar wuqiao`);
console.log('（或换 apr huaishu 看缺数、apr dukou 看普通读数）');
