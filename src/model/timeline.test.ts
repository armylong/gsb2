import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTimeline, eventEntryIndex, scanEntryIndex, microToEntryCell, totalMicroSteps } from './timeline.ts';
import { fullScan } from './matrix.ts';
import type { KeyEvent } from './types.ts';
import { keyId } from './types.ts';

const dims = { rows: 4, cols: 4 };
const noDiodes = { global: 'none', overrides: {} } as const;
const events: KeyEvent[] = [
  { seq: 0, keyId: keyId(0, 0), type: 'down' },
  { seq: 1, keyId: keyId(0, 1), type: 'down' },
  { seq: 2, keyId: keyId(1, 1), type: 'down' },
  { seq: 3, keyId: keyId(1, 1), type: 'up' },
];

test('时间轴结构：初始扫描 + 每事件后跟一遍扫描', () => {
  const tl = buildTimeline(dims, noDiodes, events);
  assert.equal(tl.entries.length, 1 + events.length * 2);
  assert.equal(tl.entries[0].kind, 'scan');
  assert.equal(tl.entries[eventEntryIndex(0)].kind, 'event');
  assert.equal(tl.entries[scanEntryIndex(1)].kind, 'scan');
});

test('任意扫描 entry 的读数 = 用当时按住集合直接 fullScan 的结果（单步与连跑一致）', () => {
  const tl = buildTimeline(dims, noDiodes, events);
  for (const entry of tl.entries) {
    if (entry.kind !== 'scan') continue;
    const direct = fullScan(dims, noDiodes, entry.pressed);
    assert.deepEqual([...entry.lastRead].sort(), [...direct.readSet].sort());
  }
});

test('ghost 只在三角按满后的扫描中出现，松开后消失', () => {
  const tl = buildTimeline(dims, noDiodes, events);
  const scan2 = tl.entries[scanEntryIndex(3)]; // 三颗都按下之后
  assert.ok(scan2.summary!.ghost.includes(keyId(1, 0)));
  const scan3 = tl.entries[scanEntryIndex(4)]; // r1c1 松开
  assert.equal(scan3.summary!.ghost.length, 0);
});

test('event entry 沿用上一遍扫描读数，pressed 已更新', () => {
  const tl = buildTimeline(dims, noDiodes, events);
  const ev0 = tl.entries[eventEntryIndex(0)];
  assert.deepEqual([...ev0.pressed], [keyId(0, 0)]);
  assert.deepEqual([...ev0.lastRead], []); // 上一遍是空闲初始扫描
});

test('微步骤往返换算不越界且覆盖全部停留点', () => {
  const tl = buildTimeline(dims, noDiodes, events);
  const total = totalMicroSteps(tl);
  const seen = new Set<string>();
  for (let micro = 0; micro < total; micro++) {
    const { entryIndex, cellCursor } = microToEntryCell(tl, micro);
    seen.add(`${entryIndex}:${cellCursor}`);
    assert.ok(entryIndex >= 0 && entryIndex < tl.entries.length);
  }
  assert.equal(seen.size, total);
  // 越界微步骤钳制到末尾
  const tail = microToEntryCell(tl, total + 999);
  assert.equal(tail.entryIndex, tl.entries.length - 1);
});
