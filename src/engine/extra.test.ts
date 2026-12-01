import { test, expect } from 'vitest';
import { getBoard } from '../data/boards';
import { analyzeBoard, diffOutlets, solveRepair } from './graph';
import type { ValveStates } from '../types';

const open = (id: string): ValveStates =>
  Object.fromEntries(getBoard(id).nodes.filter((n) => n.kind === 'valve').map((n) => [n.id, 'open']));

test('板A 有解求解：全关状态下要求 OC 通、OB 隔离', () => {
  const b = getBoard('parallel');
  const s: ValveStates = { V1: 'closed', V2: 'closed', V3: 'closed' };
  const r = solveRepair(b, s, new Set(), 'OC', ['OB']);
  expect(r.ok).toBe(true);
  // 任何方案都必须打开 V1、V2；V3 维持关闭（与当前相同，故不出现在改动里），OB 保持隔离
  for (const sug of r.suggestions) {
    const m = Object.fromEntries(sug.changes.map((c) => [c.valveId, c.to]));
    expect(m.V1).toBe('open');
    expect(m.V2).toBe('open');
    expect(sug.changes.every((c) => !(c.valveId === 'V3' && c.to === 'open'))).toBe(true);
    expect(sug.keptIsolated).toContain('OB');
  }
});

test('快照对比 path-added：板A 从只走上支路变成两路并联', () => {
  const b = getBoard('parallel');
  const before = analyzeBoard(b, { ...open('parallel'), V3: 'closed' });
  const after = analyzeBoard(b, open('parallel'));
  const d = new Map(diffOutlets(before, after).map((x) => [x.outletId, x]));
  // OC 水源集合不变（都是两个），但路径变多
  expect(d.get('OC')!.status).toBe('path-added');
  expect(d.get('OC')!.addedPathCount).toBeGreaterThan(0);
  expect(d.get('OB')!.status).toBe('gained');
});
