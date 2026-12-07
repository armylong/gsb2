import { describe, expect, it } from 'vitest';
import { prefixMatches, prefixSignature, simulate } from '../src/sim/engine';
import { SCENARIOS, cloneSpec, scenarioById } from '../src/scenarios';
import type { Spec } from '../src/sim/types';

function bagsOf(spec: Spec) {
  return simulate(spec).bags;
}

describe('requirements: step semantics and reporting', () => {
  it('step 1 deliveries sit in the entry cell and nothing moves from it that same step', () => {
    const run = simulate(scenarioById('entry-squeeze').spec);
    const f1 = run.frames[1];
    expect(f1.events.some((e) => e.action === 'moved' && e.from === 'A0')).toBe(false);
    expect(f1.cells.A0).toBe('A1-2');
    expect(f1.queues.A).toEqual(['A1-4', 'A1-6', 'A1-8']);
  });

  it('every event carries a human-readable reason or is an unambiguous move', () => {
    for (const sc of SCENARIOS) {
      const run = simulate(cloneSpec(sc.spec));
      for (const f of run.frames) {
        for (const e of f.events) {
          if (e.action === 'stopped' || e.action === 'waiting' || e.action === 'inserted') {
            expect(e.reason, `${sc.id} step ${f.step} ${e.bagId}`).toBeTruthy();
          }
        }
      }
    }
  });

  it('waiting buckets are counted separately and add up to belt occupancy time', () => {
    const run = simulate(scenarioById('e0-closure').spec);
    for (const b of run.bags) {
      expect(b.entryQueueSteps).toBeGreaterThanOrEqual(0);
      expect(b.beltStopSteps).toBeGreaterThanOrEqual(0);
      expect(b.exitWaitSteps).toBeGreaterThanOrEqual(0);
      if (b.finished && b.insertedStep !== null) {
        const span = (b.departedStep ?? 0) - b.insertedStep;
        expect(b.beltMoveSteps + b.beltStopSteps + b.exitWaitSteps).toBeLessThanOrEqual(span + 1);
      }
    }
  });
});

describe('requirements: jam propagation', () => {
  it('E0 closure jam reaches the branches and names them', () => {
    const run = simulate(cloneSpec(scenarioById('e0-closure').spec));
    const jamFrame = run.frames.find((f) => f.jams.length > 0);
    expect(jamFrame).toBeTruthy();
    expect(jamFrame!.jams[0].path.length).toBeGreaterThan(1);
    expect(jamFrame!.jams[0].rootText).toContain('E0');
    expect(jamFrame!.jams[0].path.some((p) => p.cell.startsWith('A') || p.cell.startsWith('B'))).toBe(true);
  });

  it('single-branch jam example: E1 keeps flowing while the E0 branch backs up', () => {
    const run = simulate(cloneSpec(scenarioById('e1-still-flowing').spec));
    const e1DeparturesDuringClosure: number[] = [];
    const jamSteps: number[] = [];
    for (const f of run.frames) {
      if (!f.doors.E0.open) {
        for (const e of f.events) {
          if (e.action === 'departed' && e.cell === 'E1') e1DeparturesDuringClosure.push(e.tag);
        }
      }
      if (f.jams.length > 0) jamSteps.push(f.step);
    }
    expect(e1DeparturesDuringClosure.length).toBeGreaterThan(0);
    expect(jamSteps.length).toBeGreaterThan(0);
    const lastJam = run.frames.filter((f) => f.jams.length > 0).pop()!;
    expect(lastJam.jams[0].path.some((p) => p.cell.startsWith('A'))).toBe(true);
  });
});

describe('requirements: rewind, edit future closures, keep past', () => {
  it('changing a future closure keeps the prefix identical up to the anchor', () => {
    const spec = cloneSpec(scenarioById('pair-flow').spec);
    const before = simulate(spec);
    const anchor = 9;
    const edited: Spec = {
      ...spec,
      closures: [{ id: 'C9', exit: 'E0', fromStep: 10, toStep: 12 }],
    };
    const after = simulate(edited);
    expect(prefixMatches(before, after, anchor)).toBe(true);
    expect(prefixSignature(before, anchor)).toBe(prefixSignature(after, anchor));
    expect(before.signature).not.toBe(after.signature);
  });

  it('rewinding then editing a closure that starts before the anchor changes the prefix (guard would catch it)', () => {
    const spec = cloneSpec(scenarioById('pair-flow').spec);
    const before = simulate(spec);
    const edited: Spec = {
      ...spec,
      closures: [{ id: 'Cbad', exit: 'E0', fromStep: 4, toStep: 6 }],
    };
    const after = simulate(edited);
    expect(prefixMatches(before, after, 9)).toBe(false);
  });

  it('same spec re-simulated from scratch gives identical frames', () => {
    const spec = cloneSpec(scenarioById('e0-closure').spec);
    const a = simulate(spec);
    const b = simulate(JSON.parse(JSON.stringify(spec)) as Spec);
    expect(a.signature).toBe(b.signature);
    expect(a.frames.length).toBe(b.frames.length);
    for (let i = 0; i < a.frames.length; i += 1) {
      expect(a.frames[i].events.map((e) => `${e.bagId}:${e.action}:${e.cell}`)).toEqual(
        b.frames[i].events.map((e) => `${e.bagId}:${e.action}:${e.cell}`),
      );
    }
  });
});

describe('requirements: merge modes', () => {
  it('fixed mode always prefers A when both sides are waiting', () => {
    const spec: Spec = {
      mode: 'fixed',
      horizon: 18,
      initialNextSide: 'A',
      closures: [],
      deliveries: [
        { id: 'a1', lane: 'A', tag: 2, step: 1 },
        { id: 'b1', lane: 'B', tag: 1, step: 1 },
        { id: 'a2', lane: 'A', tag: 4, step: 2 },
        { id: 'b2', lane: 'B', tag: 3, step: 2 },
      ],
    };
    const run = simulate(spec);
    const mergeEvents = run.frames
      .flatMap((f) => f.events)
      .filter((e) => e.action === 'moved' && e.to === 'M0');
    // 第一次汇合：A 侧先过；随后 B 侧才有机会（A 侧此时已无货等待）
    expect(mergeEvents.length).toBe(4);
    const first = mergeEvents[0];
    expect(first.lane).toBe('A');
  });

  it('duplicate waits across the two modes are reported for the closure scenario', () => {
    const fixed = bagsOf(cloneSpec(scenarioById('e0-closure').spec, 'fixed'));
    const alt = bagsOf(cloneSpec(scenarioById('e0-closure').spec, 'alternate'));
    const f = fixed.reduce((s, b) => s + b.entryQueueSteps + b.beltStopSteps + b.exitWaitSteps, 0);
    const a = alt.reduce((s, b) => s + b.entryQueueSteps + b.beltStopSteps + b.exitWaitSteps, 0);
    expect(f).not.toBe(a);
  });
});

describe('requirements: exit closure forward propagation', () => {
  it('closure blocks departures then recovery clears the trunk', () => {
    const run = simulate(cloneSpec(scenarioById('e0-closure').spec));
    const closed = run.frames.filter((f) => !f.doors.E0.open);
    expect(closed.length).toBeGreaterThan(0);
    // 封闭期间没有偶数牌离场
    for (const f of closed) {
      const evenDeps = f.events.filter(
        (e) => e.action === 'departed' && e.tag % 2 === 0,
      );
      expect(evenDeps).toHaveLength(0);
    }
    // 封闭结束后全部行李能离场
    expect(run.bags.every((b) => b.finished)).toBe(true);
  });
});
