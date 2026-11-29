import type { BoxState, Item, PersistedState } from './types';
import { GRIDS } from './geometry';

/** 一组器材, 会随盒型迁移一起带走(全局目录); 每个盒型持有独立深拷贝, 避免共享引用互相污染 */
function seedItems(): Item[] {
  return [
    { id: 'i1', code: 'A-01', name: '万用表', size: 2, side: 'A', color: '#6c8ebf', anchor: { r: 0, c: 0 }, orientation: 'h', draft: false },
    { id: 'i2', code: 'A-02', name: '信号发生器', size: 3, side: 'A', color: '#82b366', anchor: { r: 1, c: 0 }, orientation: 'h', draft: false },
    { id: 'i3', code: 'A-03', name: '示波器探头', size: 2, side: 'A', color: '#d79b00', anchor: { r: 2, c: 1 }, orientation: 'v', draft: false },
    { id: 'i4', code: 'B-01', name: '电源模块', size: 2, side: 'B', color: '#9673a6', anchor: { r: 0, c: 2 }, orientation: 'v', draft: false },
    { id: 'i5', code: 'B-02', name: '电阻盒', size: 1, side: 'B', color: '#ea6b66', anchor: { r: 3, c: 3 }, orientation: 'h', draft: false },
    { id: 'i6', code: 'C-01', name: '共用转接板', size: 2, side: 'AB', color: '#3a91a7', anchor: { r: 4, c: 0 }, orientation: 'h', draft: false },
    { id: 'i7', code: 'C-02', name: '贯穿连接条', size: 3, side: 'AB', color: '#b85c5c', anchor: { r: 5, c: 1 }, orientation: 'h', draft: false },
    // 故意与 A-02 在 A 面撞格, 作为"有问题的草案"示例
    { id: 'i8', code: 'A-04', name: '备用导线排', size: 2, side: 'A', color: '#c0504d', anchor: { r: 1, c: 1 }, orientation: 'h', draft: true, reason: '与 A-02 在 A 面撞格' },
  ];
}

function emptyBox(gridId: string): BoxState {
  return {
    gridId,
    hinge: 'top',
    // 结构化克隆保证每个盒型的器材/封格数组彼此独立
    items: structuredClone(seedItems()),
    blocked: { A: [{ r: 3, c: 0 }], B: [{ r: 2, c: 2 }] },
    transfer: null,
  };
}

export function createInitialState(): PersistedState {
  const boxes: Record<string, BoxState> = {};
  for (const grid of GRIDS) {
    boxes[grid.id] = emptyBox(grid.id);
  }
  return {
    version: 1,
    currentGridId: GRIDS[0].id,
    boxes,
    selected: null,
    narrowSide: 'A',
    listOrder: 'code',
  };
}

export const STORAGE_KEY = 'flipbox-checker-v1';
