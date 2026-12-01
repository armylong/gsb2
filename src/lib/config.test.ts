import { describe, expect, it } from 'vitest';
import { reconcileConfig, defaultConfig, writeLegacyV2ForDemo } from './config';
import type { ColumnDef } from './types';

const COLS: ColumnDef[] = [
  { id: 'a', groupId: 'g', label: 'A', shortLabel: 'A', defaultWidth: 100, minWidth: 50 },
  { id: 'b', groupId: 'g', label: 'B', shortLabel: 'B', defaultWidth: 120, minWidth: 50 },
  { id: 'c', groupId: 'g', label: 'C', shortLabel: 'C', defaultWidth: 140, minWidth: 50 },
];

describe('reconcileConfig', () => {
  it('返回 null 给垃圾输入', () => {
    expect(reconcileConfig(null, COLS)).toBeNull();
    expect(reconcileConfig('x', COLS)).toBeNull();
    expect(reconcileConfig({}, COLS)).toBeNull();
  });

  it('保留 v3 的次序/宽度/隐藏/冻结数', () => {
    const cfg = {
      schemaVersion: 3,
      order: ['c', 'a', 'b'],
      hidden: ['b'],
      widths: { a: 222, c: 180 },
      frozenCount: 2,
    };
    const out = reconcileConfig(cfg, COLS)!;
    expect(out.order).toEqual(['c', 'a', 'b']);
    expect(out.hidden).toEqual(['b']);
    expect(out.widths).toEqual({ a: 222, c: 180 });
    expect(out.frozenCount).toBe(2);
  });

  it('样例新增一列: 旧配置仍可读, 新列按默认次序追加', () => {
    const oldCfg = {
      schemaVersion: 3,
      order: ['a', 'b'],
      hidden: [],
      widths: { a: 111 },
      frozenCount: 2,
    };
    const out = reconcileConfig(oldCfg, COLS)!;
    expect(out.order).toEqual(['a', 'b', 'c']);
    expect(out.widths).toEqual({ a: 111 });
    expect(out.frozenCount).toBe(2);
  });

  it('样例删掉一列: 旧 id 与宽度被丢弃不报错, 现存列补齐', () => {
    const oldCfg = {
      schemaVersion: 3,
      order: ['a', 'b', 'ghost'],
      hidden: ['ghost'],
      widths: { a: 111, ghost: 999 },
      frozenCount: 5,
    };
    const out = reconcileConfig(oldCfg, COLS)!;
    // ghost 丢弃; 现存但缺失的 c 按默认次序追加
    expect(out.order).toEqual(['a', 'b', 'c']);
    expect(out.hidden).toEqual([]);
    expect(out.widths).toEqual({ a: 111 });
    expect(out.frozenCount).toBe(3);
  });

  it('冻结数钳制到可见列范围, 至少为 1', () => {
    const out = reconcileConfig(
      { schemaVersion: 3, order: ['a', 'b', 'c'], hidden: [], widths: {}, frozenCount: 99 },
      COLS,
    )!;
    expect(out.frozenCount).toBe(3);
    const out2 = reconcileConfig(
      { schemaVersion: 3, order: ['a', 'b'], hidden: ['b'], widths: {}, frozenCount: 0 },
      COLS,
    )!;
    expect(out2.frozenCount).toBe(1);
  });

  it('迁移 v2 历史格式(pin 为出处冻结数, 词条另算 +1)', () => {
    const legacy = {
      version: 2,
      columns: [
        { id: 'a', w: 101 },
        { id: 'b', w: 102, hide: true },
        { id: 'c', w: 103 },
      ],
      pin: 1,
    };
    const out = reconcileConfig(legacy, COLS)!;
    expect(out.schemaVersion).toBe(3);
    expect(out.order).toEqual(['a', 'b', 'c']);
    expect(out.hidden).toEqual(['b']);
    expect(out.widths).toEqual({ a: 101, b: 102, c: 103 });
    expect(out.frozenCount).toBe(2);
  });

  it('defaultConfig 包含全部列且默认冻结词条+首出处', () => {
    const d = defaultConfig(COLS);
    expect(d.order).toEqual(['a', 'b', 'c']);
    expect(d.frozenCount).toBe(2);
  });
});

// 保证 demo 辅助函数类型自洽
void writeLegacyV2ForDemo;
