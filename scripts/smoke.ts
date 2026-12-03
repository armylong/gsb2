/* 纯逻辑冒烟验证：node --import tsx scripts/smoke.ts */
import { samples } from '../src/model/samples';
import {
  compareCallNumber,
  parseCallNumber,
  parsePartial,
  partialMatches,
} from '../src/model/callNumber';
import { locateFull, locatePartial, canonicalLayers } from '../src/model/locate';
import { runCheck } from '../src/model/checker';
import { evaluateDraft } from '../src/model/boundary';

let failures = 0;
function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    console.log(`PASS  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name} ${detail}`);
  }
}

// 1) 数值比较，而不是按位数
const a = parseCallNumber('F 27 .2')!;
const b = parseCallNumber('F 27 .19')!;
check('.2 < .19（数值比较）', compareCallNumber(a, b) < 0);
const c = parseCallNumber('F 99')!;
const d = parseCallNumber('F 100 .1')!;
check('F99 < F100.1', compareCallNumber(c, d) < 0);
const h2 = parseCallNumber('H 31 .2')!;
const h20 = parseCallNumber('H 31 .20')!;
check('H31.2 < H31.20', compareCallNumber(h2, h20) < 0);

// 2) 缺册号排在 /1 前面，且二者不同
const noVol = parseCallNumber('F 27 .19 .3')!;
const vol1 = parseCallNumber('F 27 .19 .3 /1')!;
check('缺册号 < /1', compareCallNumber(noVol, vol1) < 0);
check('缺册号与 /1 不相等', compareCallNumber(noVol, vol1) !== 0);

// 3) 部分匹配
const p2star = parsePartial('H 31 .2*')!;
check('.2* 命中 .2', partialMatches(p2star, h2));
check('.2* 命中 .20', partialMatches(p2star, h20));
check('.2* 不命中 .4', !partialMatches(p2star, parseCallNumber('H 12 .4')!));
const pF2 = parsePartial('F 2*')!;
check('F 2* 命中 F27 系', partialMatches(pF2, parseCallNumber('F 27 .19')!));
check('F 2* 不命中 F99', !partialMatches(pF2, parseCallNumber('F 99')!));
const pK = parsePartial('K * .7')!;
check('K * .7 命中 K5.7', partialMatches(pK, parseCallNumber('K 5 .7')!));
check('K * .7 不命中 K42', !partialMatches(pK, parseCallNumber('K 42')!));

const correct = samples[0];
const wrong = samples[1];

// 4) 正确样例每层基准顺序与摆放一致（无错位）
check('正确样例走查零问题', runCheck(correct).length === 0);

// 5) 错误样例：2 个跨层 + 5 对层内倒置
const issues = runCheck(wrong);
const cross = issues.filter((i) => i.type === 'cross-layer');
const inLayer = issues.filter((i) => i.type === 'in-layer');
check('错误样例有 2 个跨层', cross.length === 2, `实际 ${cross.length}`);
check('错误样例有 4 对层内倒置', inLayer.length === 4, `实际 ${inLayer.length}`);
check(
  '跨层包含 b15 与 b09',
  cross.every((i) => i.type === 'cross-layer') &&
    cross.map((i) => (i.type === 'cross-layer' ? i.book.id : '')).sort().join(',') === 'b09,b15',
);

// 6) 完整定位：层、夹口、首先区分段
const loc1 = locateFull(correct, parseCallNumber('F 27 .19 .3 /1')!);
check('F27.19.3/1 定位在 L1', loc1.layerId === 'L1');
check('其左邻是同前缀的 /1 前一本 b06', loc1.gap.leftBook?.id === 'b06');
check('其右邻是 F99 b07', loc1.gap.rightBook?.id === 'b07');
check('与右邻首先区分段为整数区', loc1.firstSegmentRight?.kind === 'area');
check('左邻与标签完整号码相同（同号副本，无差异段）', loc1.firstSegmentLeft === null);
check('同号副本只有 b06 一本', loc1.exactCopies.map((x) => x.id).join(',') === 'b06');
check('同前缀共 3 本（b04,b05,b06）', loc1.samePrefixCopies.length === 3);

const loc2 = locateFull(correct, parseCallNumber('F 27 .19 .3')!);
check('缺册号标签有 2 本同号副本', loc2.exactCopies.length === 2);
check(
  '缺册号标签夹在同号副本 b05 与 /1 本 b06 之间',
  loc2.gap.leftBook?.id === 'b05' && loc2.gap.rightBook?.id === 'b06',
);
check('与右邻（/1）首先区分段为册号', loc2.firstSegmentRight?.kind === 'volume');

// 7) 部分定位：给候选范围而非单点
const partial = locatePartial(correct, parsePartial('H 31 .2*')!);
check('H31.2* 有两个候选组', partial.groups.length === 2);
check('候选范围从 .2 到 .20', partial.rangeFrom?.call.subs[0] === 2 && partial.rangeTo?.call.subs[0] === 20);
const partialF = locatePartial(correct, parsePartial('F 2*')!);
check('F2* 命中 5 本（F27 一组）', partialF.matchedBooks.length === 5, `实际 ${partialF.matchedBooks.length}`);

// 8) 分界草稿：重复 / 反序冲突
const layerIds = correct.layers.map((l) => l.id);
const dup = evaluateDraft(
  correct.splits,
  's1',
  'H 120', // 与 s2 重复
  correct.books,
  layerIds,
  correct.placement,
);
check('重复分界被识别', dup.conflicts.some((c) => c.kind === 'duplicate-boundary'));
const reversed = evaluateDraft(
  correct.splits,
  's1',
  'K 5', // 大于 s2 的 H120，反序
  correct.books,
  layerIds,
  correct.placement,
);
check('两头放反被识别', reversed.conflicts.some((c) => c.kind === 'order-reversed'));
const badParse = evaluateDraft(
  correct.splits,
  's1',
  'abc',
  correct.books,
  layerIds,
  correct.placement,
);
check('非法编号被识别', badParse.conflicts.some((c) => c.kind === 'parse-error'));

// 9) 分界预览：F50 把 F99/F100 从 L1 挪到 L2
const move = evaluateDraft(
  correct.splits,
  's1',
  'F 50',
  correct.books,
  layerIds,
  correct.placement,
);
check('F50 预览无冲突', move.conflicts.length === 0);
check(
  'F50 预览下移 b07,b08',
  move.moveDown.map((x) => x.id).join(',') === 'b07,b08',
  move.moveDown.map((x) => x.id).join(','),
);
check('F50 预览无上移书', move.moveUp.length === 0);

// 10) 基准层顺序完整性
const canon = canonicalLayers(correct);
const sorted = [...canon[0]].sort((x, y) => compareCallNumber(x.call, y.call));
check('L1 基准层已按规则排序', JSON.stringify(canon[0].map((b) => b.id)) === JSON.stringify(sorted.map((b) => b.id)));

if (failures > 0) {
  console.error(`\n${failures} 项失败`);
  process.exit(1);
}
console.log('\n全部冒烟检查通过');
