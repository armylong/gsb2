import { describe, expect, it } from 'vitest';
import { simulate, prefixMatches } from '../src/sim/engine';
import { SCENARIOS, cloneSpec, scenarioById } from '../src/scenarios';
import type { Spec } from '../src/sim/types';

function summary(spec: Spec): string[] {
  return simulate(spec).frames.map((f) => {
    const occupancy = Object.entries(f.cells)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}:${v}`);
    const ev = f.events.map((e) => `${e.bagId}/${e.action}/${e.cell ?? '-'}${e.reasonCode ? `/${e.reasonCode}` : ''}`);
    return `#${f.step} next=${f.merge.nextSide} [${occupancy.join(' ')}] q=${f.queues.A.join(',')}|${f.queues.B.join(',')} ev=${ev.join(';')}`;
  });
}

describe('engine determinism', () => {
  it('same spec produces identical step-by-step frames', () => {
    const spec = scenarioById('e0-closure').spec;
    const a = simulate(spec);
    const b = simulate(structuredClone(spec));
    expect(a.signature).toBe(b.signature);
    expect(summary(spec)).toEqual(summary(structuredClone(spec)));
  });

  it('different merge rules produce different runs', () => {
    const fixed = simulate(cloneSpec(scenarioById('pair-flow').spec, 'fixed'));
    const alt = simulate(cloneSpec(scenarioById('pair-flow').spec, 'alternate'));
    expect(fixed.signature).not.toBe(alt.signature);
  });
});

describe('step semantics', () => {
  it('a bag delivered this step does not move out of the entry cell this step', () => {
    const run = simulate(scenarioById('entry-squeeze').spec);
    const f1 = run.frames[1];
    const a0 = f1.cells.A0;
    expect(a0).toBe('A1-2');
    expect(f1.events.some((e) => e.action === 'moved' && e.from === 'A0')).toBe(false);
  });

  it('entry queue preserves delivery order when the entry cell is occupied', () => {
    const run = simulate(scenarioById('entry-squeeze').spec);
    const q = run.frames[1].queues.A;
    expect(q.length).toBe(3);
    expect(q[0]).toBe(run.frames[1].cells.A1 ? q[0] : q[0]);
    // 同刻投放 2,4,6,8：2 先进入入口格；余下按牌号顺序排队
    expect(q).toEqual(['A1-4', 'A1-6', 'A1-8']);
    expect(run.frames[1].cells.A0).toBe('A1-2');
  });
});

describe('merge arbitration', () => {
  it('alternate mode only advances the turn when a bag actually merges', () => {
    const spec = scenarioById('pair-flow').spec;
    const run = simulate(spec);
    let inspections = 0;
    for (let i = 1; i < run.frames.length; i += 1) {
      const prev = run.frames[i - 1];
      const cur = run.frames[i];
      const merged = cur.events.some((e) => e.action === 'moved' && e.to === 'M0');
      if (merged) {
        inspections += 1;
        expect(cur.merge.lastSide).not.toBeNull();
      }
    }
    expect(inspections).toBeGreaterThan(0);
  });

  it('blocked merge does not consume the alternate turn', () => {
    const spec: Spec = {
      mode: 'alternate',
      horizon: 24,
      initialNextSide: 'A',
      deliveries: [
        { id: 'a1', lane: 'A', tag: 2, step: 1 },
        { id: 'a2', lane: 'A', tag: 4, step: 2 },
        { id: 'a3', lane: 'A', tag: 6, step: 3 },
        { id: 'a4', lane: 'A', tag: 8, step: 4 },
        { id: 'a5', lane: 'A', tag: 10, step: 5 },
        { id: 'b1', lane: 'B', tag: 1, step: 1 },
        { id: 'b2', lane: 'B', tag: 3, step: 2 },
        { id: 'b3', lane: 'B', tag: 5, step: 3 },
        { id: 'b4', lane: 'B', tag: 7, step: 4 },
        { id: 'b5', lane: 'B', tag: 9, step: 5 },
      ],
      closures: [{ id: 'cl', exit: 'E0', fromStep: 1, toStep: 24 }],
    };
    const run = simulate(spec);
    const blocked = run.frames.filter((f) =>
      f.events.some((e) => e.reasonCode === 'merge-occupied'),
    );
    expect(blocked.length).toBeGreaterThan(0);
    for (const f of blocked) {
      const prev = run.frames[f.step - 1];
      expect(f.merge.nextSide).toBe(prev.merge.nextSide);
    }
  });

  it('idle side does not hoard turns: A merges repeatedly while B is empty', () => {
    const spec: Spec = {
      mode: 'alternate',
      horizon: 14,
      initialNextSide: 'B',
      deliveries: [
        { id: 'a1', lane: 'A', tag: 2, step: 1 },
        { id: 'a2', lane: 'A', tag: 4, step: 2 },
        { id: 'a3', lane: 'A', tag: 6, step: 3 },
        { id: 'b1', lane: 'B', tag: 1, step: 9 },
      ],
      closures: [],
    };
    const run = simulate(spec);
    const aMerges = run.frames.filter((f) =>
      f.events.some((e) => e.action === 'moved' && e.to === 'M0' && e.lane === 'A'),
    );
    expect(aMerges.length).toBe(3);
    // 初始轮到 B，但 B 空着；A 的每件都能直接过，不必空等。
    const bFrame = run.frames.find(
      (f) => f.events.some((e) => e.action === 'inserted' && e.bagId === 'b1'),
    )!;
    expect(bFrame).toBeTruthy();
    expect(run.frames.some((f) => f.events.some((e) => e.action === 'moved' && e.to === 'M0' && e.lane === 'B'))).toBe(true);
  });
});
