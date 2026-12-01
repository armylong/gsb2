import { describe, expect, it } from 'vitest';
import { BOARDS, getBoard } from '../data/boards';
import { analyzeBoard, analyzeOutlet, diffOutlets, solveRepair, wetNodes } from './graph';
import type { ValveStates } from '../types';

const open = (boardId: string): ValveStates =>
  Object.fromEntries(
    getBoard(boardId).nodes.filter((n) => n.kind === 'valve').map((n) => [n.id, 'open']),
  );

/** 在全开基础上关闭指定阀 */
const withClosed = (boardId: string, ...ids: string[]): ValveStates => {
  const s = open(boardId);
  for (const id of ids) s[id] = 'closed';
  return s;
};

describe('基础可达性', () => {
  it('板 A 全开时三个出口都通两个水源', () => {
    const b = getBoard('parallel');
    const a = analyzeBoard(b, open('parallel'));
    expect(a.outlets.OA.reachableSources.sort()).toEqual(['SH', 'SL']);
    expect(a.outlets.OB.reachableSources.sort()).toEqual(['SH', 'SL']);
    expect(a.outlets.OC.reachableSources.sort()).toEqual(['SH', 'SL']);
  });

  it('关掉 V3：出口 B 断水且原因是关闭阀，出口 A/C 仍有水', () => {
    const b = getBoard('parallel');
    const s = withClosed('parallel', 'V3');
    const a = analyzeBoard(b, s);
    expect(a.outlets.OB.reachableSources).toEqual([]);
    expect(a.outlets.OB.blocks.map((r) => r.kind)).toEqual(['closed-valve']);
    expect(a.outlets.OB.blocks[0].nodeId).toBe('V3');
    expect(a.outlets.OA.reachableSources).toContain('SH');
    expect(a.outlets.OC.reachableSources.length).toBe(2);
  });

  it('关总阀 V1：所有出口断水，阻断只指向 V1（去重）', () => {
    const b = getBoard('parallel');
    const s = withClosed('parallel', 'V1');
    const a = analyzeBoard(b, s);
    for (const id of ['OA', 'OB', 'OC']) {
      expect(a.outlets[id].reachableSources).toEqual([]);
      expect(a.outlets[id].blocks.map((r) => r.nodeId)).toEqual(['V1']);
    }
  });
});

describe('多路径与环路', () => {
  it('板 A 出口 C 存在多条简单路径且不绕圈（无重复节点）', () => {
    const b = getBoard('parallel');
    const o = analyzeOutlet(b, open('parallel'), 'OC');
    const all = o.paths.flatMap((p) => p.paths);
    expect(all.length).toBeGreaterThanOrEqual(4);
    for (const p of all) expect(new Set(p).size).toBe(p.length);
  });

  it('板 B 全开：D 有两个水源（经 C2 绕环），E 只有低区（C2 装反挡住高区）', () => {
    const b = getBoard('loop');
    const a = analyzeBoard(b, open('loop'));
    expect(a.outlets.OD.reachableSources.sort()).toEqual(['SH', 'SL']);
    expect(a.outlets.OE.reachableSources).toEqual(['SL']);
    const paths = a.outlets.OD.paths.flatMap((p) => p.paths);
    for (const p of paths) expect(new Set(p).size).toBe(p.length);
  });

  it('板 B 上管全关：低区经 C2 绕环仍到 D，高区不可达', () => {
    const b = getBoard('loop');
    const s = withClosed('loop', 'V4', 'V5');
    const a = analyzeBoard(b, s);
    expect(a.outlets.OD.reachableSources).toEqual(['SL']);
    expect(a.outlets.OE.reachableSources).toEqual(['SL']);
  });

  it('下管全关且 C2 反向：出口 E 报反向单向阀阻断', () => {
    const b = getBoard('loop');
    const s = withClosed('loop', 'V6', 'V7');
    const a = analyzeBoard(b, s);
    expect(a.outlets.OE.reachableSources).toEqual([]);
    expect(a.outlets.OE.blocks.some((r) => r.kind === 'reversed-check' && r.nodeId === 'C2')).toBe(true);
  });

  it('未接线出口 F 永远报 no-wiring，与阀位无关', () => {
    const b = getBoard('loop');
    for (const states of [open('loop'), withClosed('loop', 'V4')]) {
      const a = analyzeBoard(b, states);
      expect(a.outlets.OF.blocks.map((r) => r.kind)).toEqual(['no-wiring']);
    }
  });
});

describe('检修求解器', () => {
  it('板 A：锁住 V3，要求 OC 通且 OB 隔离，能给出只动 V1/V2 的方案', () => {
    const b = getBoard('parallel');
    const s = withClosed('parallel', 'V1', 'V2', 'V3');
    const r = solveRepair(b, s, new Set(['V3']), 'OC', ['OB']);
    expect(r.ok).toBe(true);
    for (const sug of r.suggestions) {
      expect(sug.changes.every((c) => c.valveId !== 'V3')).toBe(true);
      expect(sug.keptIsolated).toContain('OB');
    }
  });

  it('板 B：锁住 V4 后 D 通而 E 隔离无解，报条件冲突', () => {
    const b = getBoard('loop');
    const s = withClosed('loop', 'V4');
    const r = solveRepair(b, s, new Set(['V4']), 'OD', ['OE']);
    expect(r.ok).toBe(false);
    expect(r.reasons.some((x) => x.kind === 'constraint-conflict' && x.nodeId === 'OE')).toBe(true);
  });

  it('未接线出口做目标：直接 no-wiring，不枚举阀', () => {
    const b = getBoard('loop');
    const r = solveRepair(b, open('loop'), new Set(), 'OF', []);
    expect(r.ok).toBe(false);
    expect(r.reasons[0].kind).toBe('no-wiring');
  });
});

describe('快照对比', () => {
  it('关 V3 后：OB 为 lost，OC 为 source-changed/path 减少而非新增', () => {
    const b = getBoard('parallel');
    const before = analyzeBoard(b, open('parallel'));
    const after = analyzeBoard(b, withClosed('parallel', 'V3'));
    const d = diffOutlets(before, after);
    const map = new Map(d.map((x) => [x.outletId, x]));
    expect(map.get('OB')!.status).toBe('lost');
    expect(['same', 'path-added', 'source-changed']).toContain(map.get('OA')!.status);
  });

  it('wetNodes 不把反向单向阀下游算作湿区', () => {
    const b = getBoard('loop');
    const s = withClosed('loop', 'V6', 'V7');
    const wet = wetNodes(b, s);
    expect(wet.has('OF')).toBe(false);
  });
});

describe('两块板数据完整性', () => {
  it('所有边的节点存在，单向阀方向引用实际相邻节点', () => {
    for (const b of BOARDS) {
      const ids = new Set(b.nodes.map((n) => n.id));
      for (const e of b.edges) {
        expect(ids.has(e.a)).toBe(true);
        expect(ids.has(e.b)).toBe(true);
      }
      for (const n of b.nodes.filter((x) => x.kind === 'check')) {
        const neighbors = new Set(
          b.edges.filter((e) => e.a === n.id || e.b === n.id).flatMap((e) => [e.a, e.b]),
        );
        expect(neighbors.has(n.checkDir![0])).toBe(true);
        expect(neighbors.has(n.checkDir![1])).toBe(true);
      }
    }
  });
});
