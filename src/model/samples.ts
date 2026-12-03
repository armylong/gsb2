import type { Book, CallNumber, PendingLabel, ShelfSample } from './types';
import { parseCallNumber, parsePartial } from './callNumber';

function cn(raw: string): CallNumber {
  const c = parseCallNumber(raw);
  if (!c) throw new Error(`内置编号写错了: ${raw}`);
  return c;
}

function book(id: string, title: string, raw: string): Book {
  return { id, title, call: cn(raw) };
}

function pending(
  id: string,
  label: string,
  raw: string,
  partial: boolean,
  note?: string,
): PendingLabel {
  if (partial) {
    const p = parsePartial(raw);
    if (!p) throw new Error(`内置部分编号写错了: ${raw}`);
    return { id, label, partial: p, full: null, note };
  }
  const full = cn(raw);
  return { id, label, partial: null, full, note };
}

const layers = [
  { id: 'L1', name: '第一层（上层）' },
  { id: 'L2', name: '第二层（中层）' },
  { id: 'L3', name: '第三层（下层）' },
];

const books: Book[] = [
  book('b01', '河口观测手记', 'F 9'),
  book('b02', '风的编年', 'F 27 .2'),
  book('b03', '风的编年（续）', 'F 27 .19'),
  book('b04', '丘陵植物志', 'F 27 .19 .3'),
  book('b05', '丘陵植物志·副本甲', 'F 27 .19 .3'),
  book('b06', '丘陵植物志·副本乙', 'F 27 .19 .3 /1'),
  book('b07', '北方灯塔', 'F 99'),
  book('b08', '北方灯塔·修订', 'F 100 .1'),
  book('b09', '雾港档案', 'H 12 .4'),
  book('b10', '雾港档案·补编', 'H 12 .4 /1'),
  book('b11', '盐田笔记', 'H 31 .2'),
  book('b12', '盐田笔记·校注', 'H 31 .20'),
  book('b13', '潮汐表汇编', 'H 88'),
  book('b14', '群岛测绘', 'H 120'),
  book('b15', '星图入门', 'K 5 .7'),
  book('b16', '星图入门·副本', 'K 5 .7'),
  book('b17', '夜航术', 'K 42'),
  book('b18', '南天观测法', 'K 76 .3 .1'),
  book('b19', '历法源流', 'K 100'),
];

const splits = [
  { id: 's1', upperLayerId: 'L1', lowerLayerId: 'L2', at: cn('F 100 .1') },
  { id: 's2', upperLayerId: 'L2', lowerLayerId: 'L3', at: cn('H 120') },
];

// 正确样例：每层按基准顺序排好
const correctPlacement: Record<string, string[]> = {
  L1: ['b01', 'b02', 'b03', 'b04', 'b05', 'b06', 'b07', 'b08'],
  L2: ['b09', 'b10', 'b11', 'b12', 'b13', 'b14'],
  L3: ['b15', 'b16', 'b17', 'b18', 'b19'],
};

// 错误样例：跨层 + 层内倒置都有（物理摆放，不按基准顺序）
const wrongPlacement: Record<string, string[]> = {
  // b15 本该在 L3，被放到 L1 最左（跨层）
  // b03/b02 放反（.19 应在 .2 之后）；b07/b08 放反（F99 应在 F100.1 之前）
  L1: ['b15', 'b01', 'b03', 'b02', 'b04', 'b05', 'b06', 'b08', 'b07'],
  // b09 本该在 L2，被放到 L3（跨层）；b12/b11 放反（.20 应在 .2 之后）
  L2: ['b10', 'b12', 'b11', 'b13', 'b14'],
  // b19/b18 放反（K76 应在 K100 之前）；b16/b15 同号副本顺序在 b15 归位后再看
  L3: ['b16', 'b17', 'b19', 'b18', 'b09'],
};

const pendingLabels: PendingLabel[] = [
  pending('p1', 'F 27 .19 .3 /1', 'F 27 .19 .3 /1', false, '完整编号，且书架上已有同前缀的缺册号本'),
  pending('p2', 'F 27 .19 .3', 'F 27 .19 .3', false, '完整编号但缺册号，注意和 /1 不是同一个位置'),
  pending('p3', 'H 31 .2?（细分第二位看不清）', 'H 31 .2', false, '标签干净时的完整读法'),
  pending('p4', 'H 31 .2*（细分只看清 2 开头）', 'H 31 .2*', true, '部分编号：.2 与 .20 都说得通，要给候选范围'),
  pending('p5', 'F 2*（整数区只看清 2 开头）', 'F 2*', true, '部分编号：F27 一组都可能'),
  pending('p6', 'K ? .7（类目后整数区看不清）', 'K * .7', true, '部分编号：整段任意'),
];

export const samples: ShelfSample[] = [
  {
    id: 'sample-correct',
    name: '样例 A · 已按规则摆好',
    description: '三层书架，分界 F 100 .1 / H 120。所有书都在基准位置，可用来练习定位与键盘走查。',
    layers,
    splits,
    books,
    placement: correctPlacement,
    pending: pendingLabels,
  },
  {
    id: 'sample-wrong',
    name: '样例 B · 故意放错几本',
    description: '同样的书与分界，但混入跨层错放和层内倒置，用于走查、修正和批量撤回。',
    layers,
    splits,
    books,
    placement: wrongPlacement,
    pending: pendingLabels,
  },
];
