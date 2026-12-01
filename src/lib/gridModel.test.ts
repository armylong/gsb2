import { describe, expect, it } from 'vitest';
import {
  applyView,
  buildHeaderSegments,
  buildVisibleColumns,
  normalizeRect,
  rectToTsv,
  scrollToColumn,
} from './gridModel';
import type { ColumnDef, RowRecord, StoredColumnConfigV3 } from './types';

const COLS: ColumnDef[] = [
  { id: 'a', groupId: 'g1', label: 'A', shortLabel: 'A', defaultWidth: 100, minWidth: 50 },
  { id: 'b', groupId: 'g1', label: 'B', shortLabel: 'B', defaultWidth: 100, minWidth: 50 },
  { id: 'c', groupId: 'g2', label: 'C', shortLabel: 'C', defaultWidth: 100, minWidth: 50 },
  { id: 'd', groupId: 'g2', label: 'D', shortLabel: 'D', defaultWidth: 100, minWidth: 50 },
];

const ACCENT = new Map([
  ['g1', { label: '组一', accent: '#f00' }],
  ['g2', { label: '组二', accent: '#0a0' }],
]);

function cfg(partial: Partial<StoredColumnConfigV3> = {}): StoredColumnConfigV3 {
  return {
    schemaVersion: 3,
    order: ['a', 'b', 'c', 'd'],
    hidden: [],
    widths: {},
    frozenCount: 2,
    ...partial,
  };
}

function rows(): RowRecord[] {
  return [
    { id: 'r1', seq: 1, headword: '云考', category: '释诂', cells: { a: '甲', b: '乙', c: '丙', d: '丁' } },
    { id: 'r2', seq: 2, headword: '雨辨', category: '释言', cells: { a: '子', b: '丑', c: '寅', d: '卯' } },
    { id: 'r3', seq: 3, headword: '风释', category: '释诂', cells: { a: '长\t文', b: '换\n行', c: '带"引\n号', d: '平' } },
  ];
}

describe('buildVisibleColumns', () => {
  it('词条列恒在最左且冻结标记正确', () => {
    const vis = buildVisibleColumns(COLS, cfg());
    expect(vis[0].def.id).toBe('headword');
    expect(vis.map((v) => v.frozen)).toEqual([true, true, false, false, false]);
  });

  it('隐藏列不出现, 自定义宽度生效, offset 连续', () => {
    const vis = buildVisibleColumns(COLS, cfg({ hidden: ['b'], widths: { a: 250 } }));
    expect(vis.map((v) => v.def.id)).toEqual(['headword', 'a', 'c', 'd']);
    expect(vis[1].width).toBe(250);
    expect(vis[2].offset).toBe(vis[0].width + 250);
  });

  it('重排次序生效', () => {
    const vis = buildVisibleColumns(COLS, cfg({ order: ['d', 'c', 'b', 'a'] }));
    expect(vis.slice(1).map((v) => v.def.id)).toEqual(['d', 'c', 'b', 'a']);
  });
});

describe('buildHeaderSegments', () => {
  it('同组连续列合并, 跨冻结边界拆成两段并标 split', () => {
    // frozenCount=2 => 词条 + a 冻结; 组一(a,b) 被切开
    const vis = buildVisibleColumns(COLS, cfg({ frozenCount: 2 }));
    const segs = buildHeaderSegments(vis, ACCENT, 2);
    const g1 = segs.filter((s) => s.groupId === 'g1');
    expect(g1).toHaveLength(2);
    expect(g1[0].split).toBe('frozen-part');
    expect(g1[1].split).toBe('scroll-part');
    expect(g1[0].accent).toBe('#f00');
    // 组二整体在滚动区, 不拆
    const g2 = segs.filter((s) => s.groupId === 'g2');
    expect(g2).toHaveLength(1);
    expect(g2[0].split).toBe('none');
  });

  it('整组都在冻结区时不拆', () => {
    const vis = buildVisibleColumns(COLS, cfg({ frozenCount: 3 })); // 词条+a+b
    const g1 = buildHeaderSegments(vis, ACCENT, 3).filter((s) => s.groupId === 'g1');
    expect(g1).toHaveLength(1);
    expect(g1[0].split).toBe('none');
  });
});

describe('applyView', () => {
  it('按类别筛选', () => {
    expect(applyView(rows(), '释诂', null)).toHaveLength(2);
    expect(applyView(rows(), '全部', null)).toHaveLength(3);
  });

  it('按出处列排序且不修改原数组', () => {
    const sorted = applyView(rows(), '全部', { columnId: 'a', direction: 'asc' });
    expect(sorted.map((r) => r.id)).toEqual(['r1', 'r3', 'r2']); // 甲, 长文, 子
    expect(rows()[0].id).toBe('r1');
  });
});

describe('矩形选择与 TSV 复制', () => {
  it('normalizeRect 规整任意两角', () => {
    expect(normalizeRect({ rowIndex: 3, colIndex: 4 }, { rowIndex: 1, colIndex: 2 })).toEqual({
      r0: 1,
      r1: 3,
      c0: 2,
      c1: 4,
    });
  });

  it('复制内容不含隐藏列且 TSV 特殊字符转义', () => {
    const vis = buildVisibleColumns(COLS, cfg({ hidden: ['b'] })); // headword,a,c,d
    const rect = normalizeRect({ rowIndex: 0, colIndex: 0 }, { rowIndex: 2, colIndex: 3 });
    const tsv = rectToTsv(rows(), vis, rect);
    // 每行 4 个字段(词条 + 3 个可见出处列), b 列内容完全不出现
    expect(tsv.split('\n')[0].split('\t')).toHaveLength(4);
    expect(tsv).not.toContain('乙');
    expect(tsv).not.toContain('丑');
    expect(tsv).not.toContain('换\n行');
    // 制表符/换行/引号都被引号包裹并把内部引号翻倍
    expect(tsv).toContain('"长\t文"');
    expect(tsv).toContain('"带""引\n号"');
  });
});

describe('scrollToColumn', () => {
  const vis = buildVisibleColumns(COLS, cfg());
  // headword(150) a(100) b(100) c(100) d(100); frozen=2 => frozenWidth=250
  const frozenWidth = 250;
  const vw = 400; // 可滚区宽 150

  it('目标在冻结区时不改变 scrollLeft', () => {
    expect(scrollToColumn(vis, 1, 99, vw, frozenWidth)).toBe(99);
  });

  it('目标在视口右侧之外时向右滚到露出(c 相对区间 [100,200])', () => {
    const s = scrollToColumn(vis, 3, 0, vw, frozenWidth);
    expect(s).toBe(200 - (vw - frozenWidth) + 4);
    expect(s).toBeGreaterThan(0);
  });

  it('目标左侧被冻结列遮住时向左滚回(b 相对 [0,100])', () => {
    expect(scrollToColumn(vis, 2, 80, vw, frozenWidth)).toBe(0);
  });

  it('已完整可见时维持原位(c 在 [100,200], 视口 [100,250])', () => {
    expect(scrollToColumn(vis, 3, 100, vw, frozenWidth)).toBe(100);
  });
});
