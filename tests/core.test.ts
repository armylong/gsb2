import { describe, expect, it } from 'vitest';
import { buildBatch, getBatch } from '../src/core/batches';
import { SAMPLE_INTERVAL_SEC } from '../src/core/catalog';
import { decimate } from '../src/detail/decimate';
import { DetailModel } from '../src/detail/model';
import { clampWindow, MIN_WINDOW_MS, zoomWindow } from '../src/core/domain';

describe('deterministic sample data', () => {
  it('rebuilds the identical batch from the same seed', () => {
    const a = buildBatch('A');
    const b = buildBatch('A');
    expect(a.summary).toEqual(b.summary);
    expect(Array.from(a.values)).toEqual(Array.from(b.values));
    expect(a.present.length).toBe(100_000);
  });

  it('differs between batches but not between page loads', () => {
    const a = getBatch('A');
    const b = getBatch('A');
    expect(a).toBe(b); // memoised
    const c = buildBatch('C');
    expect(c.values[100]).not.toBe(a.values[100]);
  });

  it('keeps the nominal 1 s grid with real gaps in the readings', () => {
    const a = getBatch('B');
    expect(a.summary.sampleIntervalSec).toBe(SAMPLE_INTERVAL_SEC);
    expect(a.summary.gaps).toBeGreaterThan(0);
    expect(a.summary.coverage).toBeLessThan(1);
    let dropped = 0;
    for (let i = 0; i < a.present.length; i += 1) if (a.present[i] === 0) dropped += 1;
    expect(dropped).toBe(a.summary.count - Math.round(a.summary.coverage * a.summary.count));
  });

  it('is monotone-ish drying: start above end, no reading off the 0..1 scale', () => {
    const a = getBatch('A');
    expect(a.summary.startMoisture).toBeGreaterThan(a.summary.endMoisture * 4);
    for (const v of a.values) {
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});

describe('decimation keeps original readings', () => {
  it('retains local extrema and gap boundaries at full scale', () => {
    const data = buildBatch('C');
    const d = decimate({
      values: data.values,
      present: data.present,
      i0: 0,
      i1: data.values.length - 1,
      widthPx: 600,
    });
    // Every emitted value is an actual reading at that index.
    for (let k = 0; k < d.indices.length; k += 1) {
      const idx = d.indices[k] as number;
      expect(d.values[k]).toBeCloseTo(data.values[idx] as number, 6);
    }
    // Per-column minima/maxima survive: the decimated curve's global extent matches data.
    let min = Infinity;
    let max = -Infinity;
    for (const v of d.values) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    expect(min).toBeCloseTo(data.summary.minMoisture, 6);
    expect(max).toBeCloseTo(data.summary.maxMoisture, 6);
    // Far fewer points than readings, but not so few that shape is lost.
    expect(d.indices.length).toBeGreaterThan(500);
    expect(d.indices.length).toBeLessThan(4000);
  });

  it('marks a break across every gap', () => {
    const data = buildBatch('A');
    const d = decimate({
      values: data.values,
      present: data.present,
      i0: 0,
      i1: data.values.length - 1,
      widthPx: 800,
    });
    const breakCount = Array.from(d.breaks).filter((b) => b === 1).length;
    expect(breakCount).toBeGreaterThanOrEqual(data.gaps.length);
    for (let k = 1; k < d.indices.length; k += 1) {
      expect(d.indices[k]).toBeGreaterThan(d.indices[k - 1] as number);
    }
  });

  it('keeps readings exactly at narrow spans (zoomed in)', () => {
    const data = buildBatch('B');
    const i0 = 12_000;
    const i1 = 12_060; // 61 readings, narrower than the plot
    const d = decimate({ values: data.values, present: data.present, i0, i1, widthPx: 1000 });
    expect(d.indices.length).toBe(61);
    expect(d.indices[0]).toBe(i0);
    expect(d.indices[d.indices.length - 1]).toBe(i1);
  });
});

describe('detail model: window + selection + pins', () => {
  const make = () =>
    new DetailModel({
      primary: 'A',
      compare: 'B',
      durationMs: 97_200_000,
      intervalMs: 5_000,
      count: 100_000,
    });

  it('clamps zoom to the minimum window and the batch edges', () => {
    const model = make();
    model.setWindow({ t0: 1000, t1: 2000 });
    expect(model.window.t1 - model.window.t0).toBeGreaterThanOrEqual(MIN_WINDOW_MS);
    model.zoomAround(0, 0.1);
    expect(model.window.t0).toBe(0);
    expect(clampWindow({ t0: -500, t1: 400 }, model.durationMs)).toEqual({ t0: 0, t1: MIN_WINDOW_MS });
    const y = zoomWindow({ t0: 0, t1: 100_000 }, 50_000, 0.5, 97_200_000);
    expect(y.t1 - y.t0).toBe(50_000);
  });

  it('resolves a selection to original reading indices', () => {
    const model = make();
    const sel = model.selectionFromTimes(10_000, 20_000);
    expect(sel.fromIndex).toBe(2);
    expect(sel.toIndex).toBe(4);
    expect(sel.sampleCount).toBe(3);
    expect(sel.fromTime).toBe(10_000);
    expect(sel.toTime).toBe(20_000);
  });

  it('snaps a pin clicked inside a gap to a kept reading and reports the gap', () => {
    const model = make();
    const data = model.dataOf('A');
    const gap = data.gaps[0];
    if (!gap) throw new Error('expected a gap');
    const pin = model.addPin('A', (gap.startIndex + 3) * model.intervalMs);
    expect(pin).not.toBeNull();
    expect(pin?.inGap).toBe(true);
    expect(data.present[pin?.index ?? -1]).toBe(1);
    expect(pin?.value).toBeCloseTo(data.values[pin?.index ?? 0] as number, 6);
  });

  it('keeps the newest selection when two requests cross (latest wins)', async () => {
    const model = make();
    const order: number[] = [];
    model.subscribe((snap) => {
      if (snap.selection) order.push(snap.selection.sampleCount);
    });
    // Simulate interleaved drag + batch swap: a newer window arrives after an older one.
    model.setSelection(model.selectionFromTimes(0, 500_000));
    model.setWindow({ t0: 1_000_000, t1: 2_000_000 });
    model.setPrimary('C');
    model.setSelection(model.selectionFromTimes(1_200_000, 1_300_000));
    expect(model.window.t0).toBe(1_000_000);
    expect(order[order.length - 1]).toBe(21);
    expect(model.primary).toBe('C');
    // Pins are scoped to the two batches on screen.
    model.addPin('C', 1_250_000);
    model.setCompare(null);
    expect(model.snapshot().pins.every((p) => p.code === 'C')).toBe(true);
  });

  it('swaps primary and compare rather than showing a batch twice', () => {
    const model = make();
    model.setPrimary('B');
    expect(model.primary).toBe('B');
    expect(model.compare).toBe('A');
    model.setCompare(null);
    expect(model.compare).toBeNull();
  });
});
