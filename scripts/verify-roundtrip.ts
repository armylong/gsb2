/**
 * 样稿管线验证（不依赖浏览器）：
 * 读取 samples/ 下两份真实样稿 → 猜测/指定分隔符 → 解析结构断言 → 默认列对应 + 读法分类
 * → 合并冲突 → 裁决 → 导出 CSV → 重新解析导出物并逐条回对原稿。
 * 运行：npm run verify（由 esbuild 打包后用 node 执行）
 */
import { readFileSync } from 'node:fs';
import { parseCSV, guessDelimiter, stringifyCSV } from '../src/lib/csv';
import {
  buildAcceptedCsv,
  buildExcludedCsv,
  buildMerge,
  assessSource,
  createSource,
  headerFields,
  suggestMapping,
  selfCheckExport,
  buildAcceptedRows,
  type SourceConfig,
  type SourceBundle,
} from '../src/lib/model';

let failures = 0;
let checks = 0;

function check(name: string, cond: boolean, detail = ''): void {
  checks += 1;
  if (cond) {
    console.log(`  ✓ ${name}`);
  } else {
    failures += 1;
    console.error(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`);
  }
}

function readSample(file: string): string {
  return readFileSync(new URL(`../samples/${file}`, import.meta.url), 'utf8');
}

const textA = readSample('measured-a.csv');
const textB = readSample('measured-b.csv');

console.log('\n[1] 分隔符猜测与结构解析');
const guessA = guessDelimiter(textA);
const guessB = guessDelimiter(textB);
check('甲稿猜测为逗号', guessA.delimiter === ',', `got ${JSON.stringify(guessA.delimiter)}`);
check('乙稿猜测为分号', guessB.delimiter === ';', `got ${JSON.stringify(guessB.delimiter)}`);

const pa = parseCSV(textA, guessA.delimiter);
const pb = parseCSV(textB, guessB.delimiter);
check('甲稿物理行 15', pa.physicalLines.length === 15, `got ${pa.physicalLines.length}`);
check('甲稿逻辑记录 12（含表头+10 数据+1 空白）', pa.records.length === 12, `got ${pa.records.length}`);
check('甲稿空白行在第 13 行', pa.blankLineNumbers.join(',') === '13', `got [${pa.blankLineNumbers.join(',')}]`);
check('甲稿多行引号记录为记录 #6（物理 6–9 行）',
  pa.multilineRecordIndexes.join(',') === '5' && pa.records[5]!.startLine === 6 && pa.records[5]!.endLine === 9,
  `idx=${pa.multilineRecordIndexes} range=${pa.records[5]?.startLine}-${pa.records[5]?.endLine}`);
check('甲稿引号内空行同时被标记为物理空白行与引号续行',
  pa.physicalLines[6]!.isBlank === true && pa.physicalLines[6]!.insideQuotedRecord === true,
  `line7 blank=${pa.physicalLines[6]?.isBlank} cont=${pa.physicalLines[6]?.insideQuotedRecord}`);
check('甲稿第 8/9 行为引号续行', pa.physicalLines[7]!.insideQuotedRecord && pa.physicalLines[8]!.insideQuotedRecord);
const s007 = pa.records.find((r) => r.fields[1] === 'S-007');
check('甲稿 S-007 含逗号与转义引号的字段正确解码',
  s007?.fields[4] === '备注里带,逗号和"引号"', `got ${JSON.stringify(s007?.fields[4])}`);
check('甲稿重复表头被保留为两个「读数」',
  pa.records[0]!.fields.filter((f) => f === '读数').length === 2,
  `header=${JSON.stringify(pa.records[0]?.fields)}`);

check('乙稿物理行 13', pb.physicalLines.length === 13, `got ${pb.physicalLines.length}`);
check('乙稿逻辑记录 11（含表头+9 数据+1 空白）', pb.records.length === 11, `got ${pb.records.length}`);
check('乙稿空白行在第 10 行', pb.blankLineNumbers.join(',') === '10', `got [${pb.blankLineNumbers.join(',')}]`);
check('乙稿多行引号记录为记录 #5（物理 5–7 行）',
  pb.multilineRecordIndexes.join(',') === '4' && pb.records[4]!.endLine === 7,
  `got idx=${pb.multilineRecordIndexes}`);
const bS005 = pb.records.find((r) => r.fields[2] === 'S-005');
check('乙稿多行备注解码含换行', bS005?.fields[5] === '多行备注：\n现场刮风\n读数有波动',
  `got ${JSON.stringify(bS005?.fields[5])}`);

check('BOM 会被剥离且不污染表头', (() => {
  const p = parseCSV('﻿' + textA, ',');
  return p.hadBom && p.records[0]!.fields[0] === '日期';
})());
check('手动用错分隔符时得到单列（证明覆盖有意义、原稿不变）', parseCSV(textA, ';').records[1]!.fields.length === 1);

console.log('\n[2] 默认列对应 + 读法分类');
const srcA: SourceConfig = { ...createSource('A'), rawText: textA, fileName: 'measured-a.csv', mapping: suggestMapping(headerFields(pa)) };
const srcB: SourceConfig = { ...createSource('B'), rawText: textB, fileName: 'measured-b.csv', mapping: suggestMapping(headerFields(pb)) };
check('甲稿自动对应 日期=1列 样品=2列 读数=第1个读数(第3列)',
  JSON.stringify(srcA.mapping) === JSON.stringify({ date: 0, sample: 1, reading: 2 }),
  JSON.stringify(srcA.mapping));
check('乙稿因前置记录人列，自动对应 日期=第2列 样品=第3列 读数=第4列',
  JSON.stringify(srcB.mapping) === JSON.stringify({ date: 1, sample: 2, reading: 3 }),
  JSON.stringify(srcB.mapping));

const bundleA: SourceBundle = { source: srcA, parsed: pa, guessedDelimiter: ',' };
const bundleB: SourceBundle = { source: srcB, parsed: pb, guessedDelimiter: ';' };
const assA = assessSource(bundleA);
const assB = assessSource(bundleB);

const catA = (sample: string) => assA.find((a) => a.sampleRaw.includes(sample))?.category;
check('甲 S-003（默认选第 3 列读数为空）判为读数为空', catA('S-003') === 'empty-reading', `got ${catA('S-003')}`);
check('甲 S-004 的 0 判为真零且可收入', (() => {
  const a = assA.find((x) => x.sampleRaw.includes('S-004'))!;
  return a.category === 'zero' && a.incomeable && a.reading.value === 0;
})());
check('甲 S-005 的 15.2 有效（十五点二在未选的重复列）', catA('S-005') === 'valid', `got ${catA('S-005')}`);
check('甲 S-006「未测」判为看不懂', catA('S-006') === 'bad-reading', `got ${catA('S-006')}`);
check('甲 S-008 日期为空判为日期异常', catA('S-008') === 'bad-date', `got ${catA('S-008')}`);
check('甲 S-010「abc」判为看不懂', catA('S-010') === 'bad-reading', `got ${catA('S-010')}`);
check('甲稿空白行单独成类', assA.filter((a) => a.category === 'blank-line').length === 1);
check('甲稿可收入 6 行（5 有效 + 1 真零）', assA.filter((a) => a.incomeable).length === 6,
  `got ${assA.filter((a) => a.incomeable).length}`);
check('乙 S-012「空?」判为看不懂', catB(assB, 'S-012') === 'bad-reading');
check('乙 S-013 空读数判为空值', catB(assB, 'S-013') === 'empty-reading');
check('乙稿可收入 7 行', assB.filter((a) => a.incomeable).length === 7, `got ${assB.filter((a) => a.incomeable).length}`);

function catB(list: typeof assB, sample: string) {
  return list.find((a) => a.sampleRaw.includes(sample))?.category;
}

console.log('\n[3] 切换列位/读法会重算影响项');
const srcA2: SourceConfig = { ...srcA, mapping: { ...srcA.mapping, reading: 3 } }; // 改选第二个「读数」列
const assA2 = assessSource({ ...bundleA, source: srcA2 });
const a2 = (s: string) => assA2.find((x) => x.sampleRaw.includes(s));
check('改选第 4 列后 S-003 的 14.0 变为有效可收入', a2('S-003')?.category === 'valid' && a2('S-003')!.incomeable,
  `got ${a2('S-003')?.category}`);
check('改选第 4 列后 S-005 的「十五点二」变为看不懂', a2('S-005')?.category === 'bad-reading', `got ${a2('S-005')?.category}`);
check('改选第 4 列后 S-010 的 19.0 变为有效', a2('S-010')?.incomeable === true);
const srcAInt: SourceConfig = { ...srcA, readingMode: 'integer' };
const assAInt = assessSource({ ...bundleA, source: srcAInt });
const s001Int = assAInt.find((x) => x.sampleRaw.includes('S-001'))!;
check('读数读法切到「仅整数」后 12.4 被判看不懂（影响项重算）', s001Int.category === 'bad-reading', `got ${s001Int.category}`);

console.log('\n[4] 合并预览与冲突裁决');
const assessments = { A: assA, B: assB };
let merge = buildMerge([bundleA, bundleB], assessments, {});
check('候选条目共 13（A6+B7）', merge.entries.length === 13, `got ${merge.entries.length}`);
check('冲突组为 3（S-001 / S-005 / S-007）', merge.conflicts.length === 3,
  `got ${merge.conflicts.map((g) => g.sampleDisplay).join(',')}`);
check('冲突键覆盖不同日期写法归一', merge.conflicts.some((g) => g.sampleDisplay === 'S-001' && g.dateDisplay === '2026-05-08'));
check('同键同值重复组 3 个（S-002/S-004/S-009）', merge.duplicateConsistentGroups === 3, `got ${merge.duplicateConsistentGroups}`);
check('未裁决时 accepted=7（仅非冲突组）', merge.accepted.length === 7, `got ${merge.accepted.length}`);
check('未裁决时未收入清单=14（8 解析问题 + 6 冲突待决）', merge.excluded.length === 14, `got ${merge.excluded.length}`);

const decisions: Record<string, string> = {};
for (const g of merge.conflicts) {
  const aEntry = g.entries.find((e) => e.sourceId === 'A')!;
  decisions[g.groupId] = aEntry.id; // 逐组保留稿 A
}
merge = buildMerge([bundleA, bundleB], assessments, decisions);
check('全部保留 A 后 accepted=10（7 + 3 胜出）', merge.accepted.length === 10, `got ${merge.accepted.length}`);
check('裁决后未收入清单=11（8 解析问题 + 3 冲突落败）', merge.excluded.length === 11, `got ${merge.excluded.length}`);
check('3 个冲突落败行均带原因与原稿位置',
  merge.excluded.filter((x) => x.kind === 'conflict-loser').length === 3 &&
  merge.excluded.filter((x) => x.kind === 'conflict-loser').every((x) => x.startLine !== null && x.rawRecord.length > 0));
check('裁决可撤销：清空决定后回到待决状态', buildMerge([bundleA, bundleB], assessments, {}).resolvedCount === 0);

console.log('\n[5] 导出 CSV 与回对自检');
const acceptedCsv = buildAcceptedCsv(merge);
const excludedCsv = buildExcludedCsv(merge);
const self = selfCheckExport(acceptedCsv, [bundleA, bundleB]);
check('回对自检全部通过', self.ok && self.checked === 10, `${self.checked} checked; ${self.problems.join(' | ')}`);

const reAccepted = parseCSV(acceptedCsv, ',');
check('导出有效行可被重新解析为 1 表头 + 10 数据行', reAccepted.records.length === 11, `got ${reAccepted.records.length}`);
const headerOut = reAccepted.records[0]!.fields;
const rawColIdx = headerOut.indexOf('原始记录文本');
const anchorColIdx = headerOut.indexOf('回溯锚点');
const sourceColIdx = headerOut.indexOf('来源稿');
const exportedS007 = reAccepted.records.slice(1).find((r) => r.fields[1]?.includes('S-007') || r.fields[headerOut.indexOf('样品号')] === 'S-007');
check('导出条目含回溯锚点（稿 A！第 11 行）', exportedS007?.fields[anchorColIdx] === '稿 A（样稿甲）！第 11 行',
  `got ${exportedS007?.fields[anchorColIdx]}`);
check('导出的 S-007 原始记录文本完整还原逗号与引号',
  exportedS007?.fields[rawColIdx] === s007?.raw,
  `exported=${JSON.stringify(exportedS007?.fields[rawColIdx])} origin=${JSON.stringify(s007?.raw)}`);
const exportedS005multi = reAccepted.records.slice(1).find((r) => r.fields[headerOut.indexOf('样品号')] === 'S-005' && r.fields[sourceColIdx]?.startsWith('稿 A'));
check('多行引号记录导出后再解析仍为 4 物理行原文',
  exportedS005multi?.fields[rawColIdx] === pa.records[5]!.raw && exportedS005multi?.fields[rawColIdx].includes('\n'),
  'multiline raw mismatch');
check('导出 CSV 文本本身对引号做了双重转义', acceptedCsv.includes('""') && acceptedCsv.includes('\n'));
const excludedReparse = parseCSV(excludedCsv, ',');
check('未收入清单可解析且含 11 条', excludedReparse.records.length - 1 === 11, `got ${excludedReparse.records.length - 1}`);
check('未收入清单包含空白行原因', excludedCsv.includes('空白行（物理第 13 行）') || excludedCsv.includes('空白行'));

// 序列化器自身的边界用例
const round = stringifyCSV([{ a: 'x', b: '含,逗号', c: '含"引号', d: '多行\n字段' }], [
  { key: 'a', header: 'A' }, { key: 'b', header: 'B' }, { key: 'c', header: 'C' }, { key: 'd', header: 'D' },
]);
const roundParsed = parseCSV(round, ',');
check('stringifyCSV 往返保留逗号/引号/换行',
  roundParsed.records[1]!.fields[1] === '含,逗号' &&
  roundParsed.records[1]!.fields[2] === '含"引号' &&
  roundParsed.records[1]!.fields[3] === '多行\n字段');

// buildAcceptedRows 列完整性（供 UI 导出使用）
const rows = buildAcceptedRows(merge);
check('buildAcceptedRows 每行含 12 个导出字段', rows.every((r) => Object.keys(r).length === 12), `keys=${Object.keys(rows[0] ?? {}).length}`);

console.log(`\n========================================`);
console.log(`验证完成：${checks - failures}/${checks} 项通过，失败 ${failures} 项`);
if (failures > 0) {
  console.error('VERIFY FAILED');
  process.exit(1);
}
console.log('VERIFY OK');
