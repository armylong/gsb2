/**
 * 核心规则冒烟测试: 翻面镜像、两面号码、锚点反推、撞格校验、盒型迁移。
 * 运行: npx esbuild test/logic.test.ts --bundle --platform=node --format=esm | node
 */
import assert from 'node:assert';
import {
  GRIDS,
  anchorFromView,
  canonicalCell,
  getGrid,
  occupiedCells,
  validatePlacement,
  viewCell,
  viewNumber,
  cellFromViewNumber,
  sameCell,
} from '../src/geometry';
import { reducer } from '../src/reducer';
import { createInitialState } from '../src/seed';
import type { Item } from '../src/types';

const g = getGrid('g6x4'); // 6 行 4 列
let pass = 0;
function check(name: string, fn: () => void) {
  fn();
  pass += 1;
  console.log(`  ✓ ${name}`);
}

// 1. 翻面是对称操作, 正反互逆
check('viewCell/canonicalCell 互为逆变换(四种铰链)', () => {
  for (const hinge of ['top', 'bottom', 'left', 'right'] as const) {
    for (const side of ['A', 'B'] as const) {
      const cell = { r: 2, c: 1 };
      const v = viewCell(g, hinge, side, cell);
      const back = canonicalCell(g, hinge, side, v);
      assert.ok(sameCell(back, cell), `${hinge}/${side} 镜像不可逆`);
    }
  }
});

// 2. 上开盖: B 面行序反转、列不变; 左开盖: 列序反转
check('上开盖 B 面行反转, 左开盖 B 面列反转', () => {
  assert.deepStrictEqual(viewCell(g, 'top', 'B', { r: 0, c: 0 }), { r: 5, c: 0 });
  assert.deepStrictEqual(viewCell(g, 'top', 'B', { r: 5, c: 3 }), { r: 0, c: 3 });
  assert.deepStrictEqual(viewCell(g, 'left', 'B', { r: 0, c: 0 }), { r: 0, c: 3 });
  assert.deepStrictEqual(viewCell(g, 'left', 'B', { r: 5, c: 3 }), { r: 5, c: 0 });
});

// 3. 同一物理格两面号码不同, 但都能反查回同一格
check('两面号码反查回同一物理格', () => {
  const cell = { r: 1, c: 2 };
  const nA = viewNumber(g, 'top', 'A', cell);
  const nB = viewNumber(g, 'top', 'B', cell);
  assert.notStrictEqual(nA, nB);
  assert.ok(sameCell(cellFromViewNumber(g, 'top', 'A', nA)!, cell));
  assert.ok(sameCell(cellFromViewNumber(g, 'top', 'B', nB)!, cell));
});

// 4. B 面点击跨格器材, 锚点归一到物理最上/最左格; 视角边缘的点击会得到越界锚点(交给校验拦截)
check('anchorFromView 在 B 面把锚点归一到物理最左/最上', () => {
  // 左开盖: B 面视角 (0,2) 横放 size2 -> 物理格 c=1,0, 锚点为物理最左 (0,0)
  const anchor = anchorFromView(g, 'left', 'B', { r: 0, c: 2 }, 2, 'h');
  assert.deepStrictEqual(anchor, { r: 0, c: 0 });
  // 左开盖: B 面视角 (0,3) 横放 size2 -> 物理 c=0,-1, 锚点越界, 由 validatePlacement 拦截
  const overflow = anchorFromView(g, 'left', 'B', { r: 0, c: 3 }, 2, 'h');
  assert.deepStrictEqual(overflow, { r: 0, c: -1 });
  // A 面视角点 (0,0) 横放 size2 -> 锚点即 (0,0)
  assert.deepStrictEqual(anchorFromView(g, 'left', 'A', { r: 0, c: 0 }, 2, 'h'), { r: 0, c: 0 });
  // 上开盖: B 面视角 (3,0) 竖放 size3 -> 物理 r=2,1,0, 锚点为物理最上 (0,0)
  assert.deepStrictEqual(anchorFromView(g, 'top', 'B', { r: 3, c: 0 }, 3, 'v'), { r: 0, c: 0 });
});

// 5. 同物理格上 A 面器材与 B 面器材不冲突; 同面撞格冲突; 压封格冲突
check('校验: 异面共存 / 同面撞格 / 压封格', () => {
  const items: Item[] = [
    { id: 'x', code: 'X', name: 'a面', size: 1, side: 'A', color: '#000', anchor: { r: 0, c: 0 }, orientation: 'h', draft: false },
  ];
  const bSide: Item = { id: 'y', code: 'Y', name: 'b面', size: 1, side: 'B', color: '#111', anchor: { r: 0, c: 0 }, orientation: 'h', draft: false };
  assert.equal(validatePlacement(g, 'top', items, { A: [], B: [] }, bSide).ok, true);

  const aCollision: Item = { id: 'z', code: 'Z', name: '撞', size: 2, side: 'A', color: '#222', anchor: { r: 0, c: 0 }, orientation: 'h', draft: false };
  const v1 = validatePlacement(g, 'top', items, { A: [], B: [] }, aCollision);
  assert.equal(v1.ok, false);
  assert.match(v1.reason, /撞格/);

  const blocked: Item = { id: 'w', code: 'W', name: '压封', size: 1, side: 'A', color: '#333', anchor: { r: 2, c: 2 }, orientation: 'h', draft: false };
  const v2 = validatePlacement(g, 'top', [], { A: [{ r: 2, c: 2 }], B: [] }, blocked);
  assert.equal(v2.ok, false);
  assert.match(v2.reason, /封格/);

  // 越界
  const overflow: Item = { id: 'o', code: 'O', name: '越界', size: 3, side: 'A', color: '#444', anchor: { r: 0, c: 2 }, orientation: 'h', draft: false };
  assert.equal(validatePlacement(g, 'top', [], { A: [], B: [] }, overflow).ok, false);
});

// 6. 草案不占用格子: 草案存在时, 新器材可落在同格
check('草案不占位, 不阻塞后续摆放', () => {
  const draft: Item = { id: 'd', code: 'D', name: '草案', size: 1, side: 'A', color: '#555', anchor: { r: 0, c: 0 }, orientation: 'h', draft: true, reason: 'x' };
  const fresh: Item = { id: 'f', code: 'F', name: '正式', size: 1, side: 'A', color: '#666', anchor: { r: 0, c: 0 }, orientation: 'h', draft: false };
  assert.equal(validatePlacement(g, 'top', [draft], { A: [], B: [] }, fresh).ok, true);
});

// 7. 盒型迁移: 越界器材摘为待处理并给原因, 能对上的保留同坐标
check('迁移到 5x3: 越界的摘出, 可对上的套用', () => {
  const state = createInitialState();
  const next = reducer(state, { type: 'TRANSFER', targetGridId: 'g5x3' });
  assert.equal(next.currentGridId, 'g5x3');
  const box = next.boxes['g5x3'];
  assert.ok(box.transfer, '应有迁移报告');
  // i7 锚点 (5,1) 在 5 行盒里越界 -> 未摆放且报告里 applied=false
  const i7 = box.items.find((i) => i.id === 'i7')!;
  assert.equal(i7.anchor, null);
  const entry = box.transfer!.entries.find((e) => e.itemId === 'i7')!;
  assert.equal(entry.applied, false);
  assert.match(entry.reason, /越界/);
  // i1 锚点 (0,0) 在新盒内 -> 套用
  const i1 = box.items.find((i) => i.id === 'i1')!;
  assert.deepStrictEqual(i1.anchor, { r: 0, c: 0 });
  assert.equal(i1.draft, false);
  // 原盒状态保持不变
  assert.ok(state.boxes['g6x4'].items.find((i) => i.id === 'i7')!.anchor);
});

// 8. 迁移到更大盒型再迁回: 原盒标记原封不动
check('原盒状态在迁移后完全保留', () => {
  const state = createInitialState();
  const before = JSON.stringify(state.boxes['g6x4'].items);
  reducer(state, { type: 'TRANSFER', targetGridId: 'g4x8' });
  assert.equal(JSON.stringify(state.boxes['g6x4'].items), before);
});

// 9. 跨格器材占格计算
check('occupiedCells 横/竖方向正确', () => {
  const h: Item = { id: 'h', code: 'H', name: '', size: 3, side: 'A', color: '', anchor: { r: 1, c: 1 }, orientation: 'h', draft: false };
  assert.deepStrictEqual(occupiedCells(h), [{ r: 1, c: 1 }, { r: 1, c: 2 }, { r: 1, c: 3 }]);
  const v: Item = { ...h, orientation: 'v' };
  assert.deepStrictEqual(occupiedCells(v), [{ r: 1, c: 1 }, { r: 2, c: 1 }, { r: 3, c: 1 }]);
});

// 10. 所有预设盒型都是非正方形
check('内置盒型均为非正方形', () => {
  for (const def of GRIDS) assert.notStrictEqual(def.rows, def.cols, def.id);
});

console.log(`\n${pass} 组检查全部通过`);
