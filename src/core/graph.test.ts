import { describe, expect, it } from 'vitest';
import type { ChronicleEvent, ChronicleState, Relation } from './types';
import { analyzeRelations, cycleIntroducedBy, findCycles, previewTightening, wouldCreateCycle } from './graph';
import { civilToOrdinal } from './dates';
import { SEED_STATE } from './seed';

function ev(id: string, dating: ChronicleEvent['dating']): ChronicleEvent {
  return { id, title: id, people: [], confirmed: false, dating, sourceIds: [] };
}
function rel(id: string, before: string, after: string): Relation {
  return { id, before, after };
}
const ord = (y: number, m: number, d: number) => civilToOrdinal(y, m, d);

describe('范围收紧传播', () => {
  const events = [
    ev('a', { kind: 'range', start: { year: 1926 }, end: { year: 1929 } }),
    ev('b', { kind: 'order' }),
    ev('c', { kind: 'exact', date: { year: 1928, month: 12, day: 3 } }),
  ];
  const relations = [rel('r1', 'a', 'b'), rel('r2', 'b', 'c')];
  const analysis = analyzeRelations(events, relations);

  it('无锚点事件经链条获得两侧边界（精度感知步长）', () => {
    const b = analysis.byId['b'];
    // a 是年精度范围：b 最早只能到次年 1 月 1 日
    expect(b.derivedLow).toBe(ord(1927, 1, 1));
    // c 是日精度：b 最晚只能到 c 前一天
    expect(b.derivedHigh).toBe(ord(1928, 12, 2));
  });

  it('锚点事件的边界也被反向收紧，并记录收紧依据', () => {
    const a = analysis.byId['a'];
    // 链条 a(年精度) < b < c(日精度)：压上界时经 b 借用 c 的日精度，a 最晚为 c 前两天
    expect(a.derivedHigh).toBe(ord(1928, 12, 1));
    expect(a.highFromRelations).toContain('r1');
    const c = analysis.byId['c'];
    // c 本身是确知日，固有下界即 1928-12-03，传播候选（1928-01-01）更宽，不会被放宽
    expect(c.derivedLow).toBe(ord(1928, 12, 3));
    expect(c.derivedLow).toBe(c.intrinsicLow);
    expect(c.lowFromRelations).toHaveLength(0);
  });

  it('order-only 事件在没有任何锚点时两侧仍为 null', () => {
    const solo = analyzeRelations(
      [ev('x', { kind: 'order' }), ev('y', { kind: 'order' })],
      [rel('r', 'x', 'y')]
    );
    expect(solo.byId['x'].derivedLow).toBeNull();
    expect(solo.byId['y'].derivedHigh).toBeNull();
  });

  it('新增关系的收紧预览能列出受影响事件', () => {
    // 新锚点 d（1928-06 确知）晚于 a：加入 d 早于 a 后，a/b 的允许范围都会被压窄
    const extra = ev('d', { kind: 'exact', date: { year: 1928, month: 6, day: 15 } });
    const tightening = previewTightening([...events, extra], relations, 'd', 'a');
    const ids = tightening.map((t) => t.id);
    expect(ids).toContain('a');
    expect(ids).toContain('b');
    const aChange = tightening.find((t) => t.id === 'a')!;
    expect(aChange.toLow! > aChange.fromLow!).toBe(true);
  });
});

describe('循环矛盾', () => {
  const events = [
    ev('x', { kind: 'order' }),
    ev('y', { kind: 'order' }),
    ev('z', { kind: 'order' }),
  ];
  const relations = [rel('r1', 'x', 'y'), rel('r2', 'y', 'z')];

  it('无环时检测为空', () => {
    expect(findCycles(events, relations)).toHaveLength(0);
    expect(wouldCreateCycle(events, relations, 'z', 'x')).toBe(true);
    expect(wouldCreateCycle(events, relations, 'x', 'z')).toBe(false);
  });

  it('加入成环边后返回具体事件链', () => {
    const chain = cycleIntroducedBy(events, relations, 'z', 'x');
    expect(chain).not.toBeNull();
    expect(chain!.sort()).toEqual(['x', 'y', 'z']);
  });

  it('环上事件标记 inCycle 且不参与传播', () => {
    const cyclic: Relation[] = [...relations, rel('r3', 'z', 'x')];
    const analysis = analyzeRelations(events, cyclic);
    expect(analysis.cycles).toHaveLength(1);
    for (const id of ['x', 'y', 'z']) expect(analysis.byId[id].inCycle).toBe(true);
  });

  it('自环直接判为矛盾', () => {
    expect(wouldCreateCycle(events, relations, 'x', 'x')).toBe(true);
  });

  it('基线已含环时，在环内 SCC 上加边仍能检出（环数量不变的情况）', () => {
    const cyclic: Relation[] = [...relations, rel('r3', 'z', 'x')];
    // 此时已存在一个 SCC{x,y,z}；再补一条同向边 y->x 不会增加环的数量，但仍然成环
    expect(wouldCreateCycle(events, cyclic, 'y', 'x')).toBe(true);
    // 指向 SCC 外的边不构成环
    const extra = ev('w', { kind: 'order' });
    expect(wouldCreateCycle([...events, extra], cyclic, 'x', 'w')).toBe(false);
  });
});

describe('非环的不相容（下界晚于上界）', () => {
  it('收紧后上下界颠倒时标记 infeasible', () => {
    const events = [
      ev('early', { kind: 'exact', date: { year: 1930 } }),
      ev('late', { kind: 'exact', date: { year: 1920 } }),
    ];
    const analysis = analyzeRelations(events, [rel('r', 'early', 'late')]);
    expect(analysis.byId['late'].infeasible || analysis.byId['early'].infeasible).toBe(true);
  });
});

describe('内置演示资料', () => {
  it('码头行会三事件构成一个环', () => {
    const analysis = analyzeRelations(SEED_STATE.events, SEED_STATE.relations);
    const dock = ['e_worship', 'e_guild', 'e_fight'];
    expect(analysis.cycles).toHaveLength(1);
    expect([...analysis.cycles[0]].sort()).toEqual([...dock].sort());
    for (const id of dock) expect(analysis.byId[id].inCycle).toBe(true);
  });

  it('仅知先后的回信事件经前后参照推出 1928 年内的窗口', () => {
    const analysis = analyzeRelations(SEED_STATE.events, SEED_STATE.relations);
    const letter = analysis.byId['e_letter'];
    expect(letter.derivedLow).not.toBeNull();
    expect(letter.derivedHigh).not.toBeNull();
    // 下界：夜校 1928-09 整月之后
    expect(letter.derivedLow).toBeGreaterThan(ord(1928, 9, 30));
    // 上界：风潮 1928-12-03 之前
    expect(letter.derivedHigh).toBeLessThan(ord(1928, 12, 3));
  });

  it('入厂事件的固有范围被风潮关系收紧下界', () => {
    const analysis = analyzeRelations(SEED_STATE.events, SEED_STATE.relations);
    const factory = analysis.byId['e_factory'];
    expect(factory.derivedLow).toBeGreaterThan(factory.intrinsicLow!);
    expect(factory.lowFromRelations.length).toBeGreaterThan(0);
  });

  it('搬家事件的上界被链条收紧但仍保留为范围（不会变成一个点）', () => {
    const analysis = analyzeRelations(SEED_STATE.events, SEED_STATE.relations);
    const move = analysis.byId['e_move'];
    expect(move.derivedHigh).not.toBe(move.derivedLow);
    expect(move.highFromRelations.length).toBeGreaterThan(0);
  });

  it('多条入边精度不同步时取最细粒度，粗粒度锚点不会把确知事件推成矛盾', () => {
    // order 节点 X 同时有年精度锚点 A 和月精度锚点 M（都早于 X），X 早于日精度事件 C
    const events2 = [
      ev('a2', { kind: 'range', start: { year: 1926 }, end: { year: 1926 } }),
      ev('m2', { kind: 'exact', date: { year: 1928, month: 9 } }),
      ev('x2', { kind: 'order' }),
      ev('c2', { kind: 'exact', date: { year: 1928, month: 12, day: 3 } }),
    ];
    const rels2 = [
      rel('q1', 'a2', 'x2'),
      rel('q2', 'm2', 'x2'),
      rel('q3', 'x2', 'c2'),
    ];
    const a = analyzeRelations(events2, rels2);
    // x2 的下界由月精度锚点决定（10 月 1 日），而不是年精度锚点跨年
    expect(a.byId['x2'].derivedLow).toBe(ord(1928, 10, 1));
    // c2 是确知日，不被推成矛盾
    expect(a.byId['c2'].infeasible).toBe(false);
    expect(a.byId['c2'].derivedLow).toBe(ord(1928, 12, 3));
  });

  it('无锚点的循环事件落在 null/null，供"年份无考"专区展示', () => {
    const analysis = analyzeRelations(SEED_STATE.events, SEED_STATE.relations);
    for (const id of ['e_worship', 'e_guild', 'e_fight']) {
      expect(analysis.byId[id].derivedLow).toBeNull();
      expect(analysis.byId[id].derivedHigh).toBeNull();
    }
  });
});

export const _typeCheck: ChronicleState = SEED_STATE;
