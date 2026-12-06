import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAdjacency, findPath, fullScan, reachable, summarize, colNode, rowNode } from './matrix.ts';
import { keyId } from './types.ts';

const dims = { rows: 4, cols: 4 };
const noDiodes = { global: 'none', overrides: {} } as const;
const allR2C = { global: 'diode-r2c', overrides: {} } as const;

test('空矩阵扫描结果为空', () => {
  const scan = fullScan(dims, noDiodes, new Set());
  assert.equal(scan.readSet.size, 0);
  assert.ok(scan.cells.every((cell) => cell.read === false));
});

test('单键按下：只读到它自己，无 ghost 无漏读', () => {
  const pressed = new Set([keyId(0, 0)]);
  const scan = fullScan(dims, noDiodes, pressed);
  assert.deepEqual([...scan.readSet], [keyId(0, 0)]);
  const s = summarize(pressed, scan.readSet);
  assert.deepEqual(s.normal, [keyId(0, 0)]);
  assert.deepEqual(s.ghost, []);
  assert.deepEqual(s.missed, []);
});

test('矩形三角按键 + 无元件：第四个角被 ghost 多读', () => {
  const pressed = new Set([keyId(0, 0), keyId(0, 1), keyId(1, 1)]);
  const scan = fullScan(dims, noDiodes, pressed);
  assert.ok(scan.readSet.has(keyId(1, 0)), 'r1c0 应被凭空读成按下');
  const s = summarize(pressed, scan.readSet);
  assert.deepEqual([...s.ghost].sort(), [keyId(1, 0)]);
  assert.deepEqual(s.missed, []);
  assert.deepEqual([...s.normal].sort(), [...pressed].sort());
});

test('同一组三角按键 + 全部行→列二极管：ghost 消失且无漏读', () => {
  const pressed = new Set([keyId(0, 0), keyId(0, 1), keyId(1, 1)]);
  const scan = fullScan(dims, allR2C, pressed);
  assert.equal(scan.readSet.has(keyId(1, 0)), false);
  const s = summarize(pressed, scan.readSet);
  assert.deepEqual(s.ghost, []);
  assert.deepEqual(s.missed, []);
  assert.equal(s.normal.length, 3);
});

test('装反的二极管：该键漏读', () => {
  const components = {
    global: 'diode-r2c',
    overrides: { [keyId(1, 1)]: 'diode-c2r' },
  } as const;
  const pressed = new Set([keyId(1, 1)]);
  const scan = fullScan(dims, components, pressed);
  assert.equal(scan.readSet.has(keyId(1, 1)), false, '反向截止，扫描 R1 读不到 C1');
  const s = summarize(pressed, scan.readSet);
  assert.deepEqual(s.missed, [keyId(1, 1)]);
});

test('邻接表方向：r2c 二极管只放行 行→列', () => {
  const pressed = new Set([keyId(2, 3)]);
  const adj = buildAdjacency(dims, allR2C, pressed);
  assert.deepEqual(adj.get(rowNode(2)), [colNode(3)]);
  assert.equal(adj.has(colNode(3)), false);
  const reachFromRow = reachable(adj, rowNode(2));
  assert.ok(reachFromRow.has(colNode(3)));
});

test('findPath 追出 ghost 的绕路：C0 -> R0 -> C1 -> R1', () => {
  const pressed = new Set([keyId(0, 0), keyId(0, 1), keyId(1, 1)]);
  const path = findPath(dims, noDiodes, pressed, 1, 0);
  assert.ok(path.nodes);
  assert.deepEqual(path.nodes, [colNode(0), rowNode(0), colNode(1), rowNode(1)]);
  assert.deepEqual(path.crossedKeys, [keyId(0, 0), keyId(0, 1), keyId(1, 1)]);
});

test('findPath 在二极管阻断时返回 null', () => {
  const pressed = new Set([keyId(0, 0), keyId(0, 1), keyId(1, 1)]);
  const path = findPath(dims, allR2C, pressed, 1, 0);
  assert.equal(path.nodes, null);
});

test('真实按下的键：findPath 长度为 1（自己这颗开关）', () => {
  const pressed = new Set([keyId(1, 1)]);
  const path = findPath(dims, noDiodes, pressed, 1, 1);
  assert.deepEqual(path.nodes, [colNode(1), rowNode(1)]);
  assert.deepEqual(path.crossedKeys, [keyId(1, 1)]);
});
