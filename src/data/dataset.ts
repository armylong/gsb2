import type { Batch, CellPlacement, Dataset, RawReading, ReadingStatus } from '../types';

/**
 * 内置教学数据: 北区草坪 1 m × 1 m 小格样方,三次来访。
 *
 * - 批次一(4 月):6 列 × 4 行初测布置,含明确 0、当天未测、测了不能用三种特殊读数。
 * - 批次二(5 月):样方边界东移——西侧 4 格移除、20 格整体东移 1 米(编号不变)、
 *   东侧新增 4 格。用来演示“编号跟格走、不按位置邻近自动配对”。
 * - 批次三(6 月):布置与批次二相同,但校园封闭管理,全部小格当天未测。
 */

const CELL = 1; // 每格 1m × 1m

function ok(cellId: string, value: number): RawReading {
  return { cellId, status: 'ok', value, reason: null };
}

function special(cellId: string, status: Exclude<ReadingStatus, 'ok'>, reason: string): RawReading {
  return { cellId, status, value: null, reason };
}

/** 批次一布置:6×4,编号 Q-A01..Q-A24 行优先 */
function buildLayout1(): CellPlacement[] {
  const cells: CellPlacement[] = [];
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 6; col++) {
      const n = row * 6 + col + 1;
      const cellId = `Q-A${String(n).padStart(2, '0')}`;
      cells.push({ cellId, col, row, x: col, y: row, w: CELL, h: CELL, isNew: false, movedFrom: null });
    }
  }
  return cells;
}

/** 批次二/三布置:去西侧首列、其余东移 1 米、东侧新增 B01..B04 */
function buildLayout2(markNew: boolean): { cells: CellPlacement[]; removed: Batch['removed'] } {
  const cells: CellPlacement[] = [];
  const removed: Batch['removed'] = {};

  for (let row = 0; row < 4; row++) {
    // 被移除的西列格
    const removedId = `Q-A${String(row * 6 + 1).padStart(2, '0')}`;
    removed[removedId] = { x: 0, y: row, w: CELL, h: CELL };

    // 东移的 5 格(原 col 1..5 → 新 col 2..6,x 从 c 变为 c+1)
    for (let oldCol = 1; oldCol < 6; oldCol++) {
      const n = row * 6 + oldCol + 1;
      const cellId = `Q-A${String(n).padStart(2, '0')}`;
      cells.push({
        cellId,
        col: oldCol + 1,
        row,
        x: oldCol + 1,
        y: row,
        w: CELL,
        h: CELL,
        isNew: false,
        movedFrom: { x: oldCol, y: row },
      });
    }
  }

  for (let row = 0; row < 4; row++) {
    cells.push({
      cellId: `Q-B${String(row + 1).padStart(2, '0')}`,
      col: 7,
      row,
      x: 7,
      y: row,
      w: CELL,
      h: CELL,
      isNew: markNew,
      movedFrom: null,
    });
  }

  return { cells, removed };
}

const layout1 = buildLayout1();
const layout2 = buildLayout2(true);
const layout3 = buildLayout2(false);

const readings1: RawReading[] = [
  ok('Q-A01', 12), ok('Q-A02', 9), ok('Q-A03', 0), ok('Q-A04', 7),
  special('Q-A05', 'unusable', '样方边缘被踩踏,植株受损无法辨认'),
  ok('Q-A06', 15),
  ok('Q-A07', 11), ok('Q-A08', 6),
  special('Q-A09', 'unmeasured', '当天时间不够,留待下次补测'),
  ok('Q-A10', 8), ok('Q-A11', 4), ok('Q-A12', 10),
  ok('Q-A13', 5), ok('Q-A14', 0), ok('Q-A15', 13), ok('Q-A16', 9),
  special('Q-A17', 'unusable', '记录单被雨淋湿,字迹缺失'),
  ok('Q-A18', 7),
  special('Q-A19', 'unmeasured', '计数设备故障,未能读数'),
  ok('Q-A20', 14), ok('Q-A21', 8), ok('Q-A22', 3), ok('Q-A23', 6), ok('Q-A24', 11),
];

const readings2: RawReading[] = [
  // 原第 0 行(移除 A01)
  ok('Q-A02', 14), ok('Q-A03', 2), ok('Q-A04', 9),
  special('Q-A05', 'unusable', '原址草坪刚修剪,残留不足无法复核'),
  ok('Q-A06', 18),
  // 原第 1 行(移除 A07;A09 本次测到了)
  ok('Q-A08', 8), ok('Q-A09', 7), ok('Q-A10', 10), ok('Q-A11', 3), ok('Q-A12', 12),
  // 原第 2 行(移除 A13;A17 本次恢复可用)
  ok('Q-A14', 0), ok('Q-A15', 16), ok('Q-A16', 11), ok('Q-A17', 9), ok('Q-A18', 6),
  // 原第 3 行(移除 A19)
  ok('Q-A20', 17), ok('Q-A21', 10), ok('Q-A22', 5), ok('Q-A23', 4), ok('Q-A24', 13),
  // 东侧新增列
  special('Q-B01', 'unmeasured', '新划入区域,首次未排入采样计划'),
  ok('Q-B02', 8), ok('Q-B03', 0),
  special('Q-B04', 'unusable', 'GPS 打点与纸质记录对不上,存疑待核'),
];

const readings3: RawReading[] = layout3.cells.map((c) =>
  special(c.cellId, 'unmeasured', '校园封闭管理,当天未能进场'),
);

export const dataset: Dataset = {
  id: 'north-lawn-quadrat',
  name: '北区草坪样方(教学内置数据)',
  version: 1,
  cellAreaM2: 1,
  unit: '株',
  batches: [
    {
      id: 'b1-spring',
      label: '批次一 · 春季初测',
      visitDate: '2026-04-12',
      layoutName: '布置 L1:6 列 × 4 行',
      removed: {},
      cells: layout1,
      readings: readings1,
      note: '初测 24 格:20 格有效(含 2 个明确 0)、2 格未测、2 格不能用。',
    },
    {
      id: 'b2-early-summer',
      label: '批次二 · 初夏复测',
      visitDate: '2026-05-17',
      layoutName: '布置 L2:边界东移,西列移除、东侧新增',
      removed: layout2.removed,
      cells: layout2.cells,
      readings: readings2,
      note: '边界变更:西列 4 格移除(虚影)、20 格东移 1 米(编号不变)、东侧新增 4 格(虚线描边)。',
    },
    {
      id: 'b3-closed',
      label: '批次三 · 封闭停测',
      visitDate: '2026-06-21',
      layoutName: '布置 L2(与批次二相同)',
      removed: {},
      cells: layout3.cells,
      readings: readings3,
      note: '全部 24 格当天未测。可在试算里补测几格,观察共同范围如何恢复。',
    },
  ],
};
