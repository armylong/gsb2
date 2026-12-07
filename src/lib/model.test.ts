import { describe, expect, it } from 'vitest';
import { createPresetRoutes, resetPreset } from './presets';
import { computeAdjustment, computeRoute } from './geometry';
import { buildAdjustmentCsv, parseCsvText, readAdjustmentCsv } from './csv';

const routes = Object.fromEntries(createPresetRoutes().map((r) => [r.id, r]));

function closeEnough(actual: number, expected: number, eps = 1e-6) {
  return Math.abs(actual - expected) <= eps;
}

describe('内置路线的闭合差', () => {
  it('路线一：原点绕圈，差值为 (-0.75, +0.75)，方位 315°，跨整圈累计 360', () => {
    const route = routes['loop-origin'];
    const m = computeRoute(route);
    expect(m.allComplete).toBe(true);
    expect(m.endpoint?.x).toBeCloseTo(0.75, 9);
    expect(m.endpoint?.y).toBeCloseTo(-0.75, 9);
    expect(m.residual?.dx).toBeCloseTo(-0.75, 9);
    expect(m.residual?.dy).toBeCloseTo(0.75, 9);
    expect(m.residualMagnitude).toBeCloseTo(Math.SQRT2 * 0.75, 9);
    expect(m.residualBearing).toBeCloseTo(315, 6);
    const a4 = m.resolved[3];
    expect(a4.cumulativeBearing).toBe(360);
    expect(a4.bearing).toBe(0);
    expect(a4.wrapTurns).toBe(1);
    const a5 = m.resolved[4];
    expect(a5.cumulativeBearing).toBe(360);
  });

  it('路线二：非零起点 (120,40) → 基点 (160,60)，差值约 (-0.6913, +0.9878)', () => {
    const route = routes['base-point'];
    const m = computeRoute(route);
    expect(m.allComplete).toBe(true);
    expect(m.endpoint?.x).toBeCloseTo(160.6913, 3);
    expect(m.endpoint?.y).toBeCloseTo(59.0122, 3);
    expect(m.residual?.dx).toBeCloseTo(-0.6913, 3);
    expect(m.residual?.dy).toBeCloseTo(0.9878, 3);
    const b5 = m.resolved[4];
    expect(b5.cumulativeBearing).toBe(360);
    expect(b5.bearing).toBe(0);
    expect(b5.wrapTurns).toBe(1);
    // 相对链：b2 = 60+40=100；b4 = 140-110=30
    expect(m.resolved[1].cumulativeBearing).toBe(100);
    expect(m.resolved[3].cumulativeBearing).toBe(30);
  });

  it('路线三：第 4 段步数缺失时只确定前 3 段，终点停在 (0.75,-48)', () => {
    const route = routes['missing-record'];
    const m = computeRoute(route);
    expect(m.allComplete).toBe(false);
    expect(m.firstIncompleteIndex).toBe(3);
    expect(m.knownPrefixCount).toBe(3);
    expect(m.endpoint?.x).toBeCloseTo(0.75, 9);
    expect(m.endpoint?.y).toBeCloseTo(-48, 9);
    expect(m.vertices[4]).toBeNull();
    // 缺录段本身朝向仍可解析（相对 +90 → 360），但位移不可定
    expect(m.resolved[3].bearing).toBe(0);
    expect(m.resolved[3].displacement).toBeNull();
    expect(m.resolved[3].missing).toContain('steps');
  });
});

describe('两种合拢分配', () => {
  for (const method of ['equal', 'length'] as const) {
    it(`${method} 法都能把路线一精确合拢到指定闭合点`, () => {
      const route = resetPreset('loop-origin');
      const m = computeRoute(route);
      const adj = computeAdjustment(m, route.segments, method);
      expect(adj.feasible).toBe(true);
      expect(adj.remainingMagnitude).toBeLessThan(1e-9);
      expect(adj.endpoint.x).toBeCloseTo(0, 9);
      expect(adj.endpoint.y).toBeCloseTo(0, 9);
      const corrSum = adj.segments.reduce(
        (s, x) => ({ dx: s.dx + x.correction.dx, dy: s.dy + x.correction.dy }),
        { dx: 0, dy: 0 },
      );
      expect(corrSum.dx).toBeCloseTo(-0.75, 9);
      expect(corrSum.dy).toBeCloseTo(0.75, 9);
    });

    it(`${method} 法对路线二同样合拢`, () => {
      const route = resetPreset('base-point');
      const m = computeRoute(route);
      const adj = computeAdjustment(m, route.segments, method);
      expect(adj.remainingMagnitude).toBeLessThan(1e-9);
      expect(adj.endpoint.x).toBeCloseTo(160, 9);
      expect(adj.endpoint.y).toBeCloseTo(60, 9);
    });
  }

  it('平均法每个可改段分到相同校正向量', () => {
    const route = resetPreset('loop-origin');
    const m = computeRoute(route);
    const adj = computeAdjustment(m, route.segments, 'equal');
    const c0 = adj.segments[0].correction;
    for (const s of adj.segments) {
      expect(s.correction.dx).toBeCloseTo(c0.dx, 12);
      expect(s.correction.dy).toBeCloseTo(c0.dy, 12);
    }
    expect(c0.dx).toBeCloseTo(-0.15, 12);
    expect(c0.dy).toBeCloseTo(0.15, 12);
  });

  it('比例法校正与段长成正比', () => {
    const route = resetPreset('loop-origin');
    const m = computeRoute(route);
    const adj = computeAdjustment(m, route.segments, 'length');
    const total = route.segments.reduce((s, x) => s + x.steps! * x.pace!, 0);
    adj.segments.forEach((s, i) => {
      const L = route.segments[i].steps! * route.segments[i].pace!;
      expect(s.correction.dx).toBeCloseTo((-0.75 * L) / total, 9);
      expect(s.correction.dy).toBeCloseTo((0.75 * L) / total, 9);
    });
  });

  it('锁定段位移不变；全部锁定时给出无法合拢原因', () => {
    const route = resetPreset('loop-origin');
    route.segments[2].locked = true; // 锁住西直道
    const m = computeRoute(route);
    const adj = computeAdjustment(m, route.segments, 'equal');
    expect(adj.feasible).toBe(true);
    expect(adj.segments[2].correction).toEqual({ dx: 0, dy: 0 });
    expect(adj.segments[2].adjusted).toEqual(adj.segments[2].original);
    expect(adj.remainingMagnitude).toBeLessThan(1e-9); // 其余 4 段消化全部差值

    for (const s of route.segments) s.locked = true;
    const adjAll = computeAdjustment(computeRoute(route), route.segments, 'equal');
    expect(adjAll.feasible).toBe(false);
    expect(adjAll.blockReason).toContain('全部 5 段都已锁定');
    expect(adjAll.remainingMagnitude).toBeCloseTo(Math.SQRT2 * 0.75, 9);
  });

  it('缺录路线不允许分配并说明原因', () => {
    const route = resetPreset('missing-record');
    const adj = computeAdjustment(computeRoute(route), route.segments, 'equal');
    expect(adj.feasible).toBe(false);
    expect(adj.blockReason).toContain('未录全');
  });
});

describe('CSV 导出 → 读回往返', () => {
  it('导出的修正位移读回后能重新加出修正终点（与基点重合）', () => {
    const route = resetPreset('loop-origin');
    const model = computeRoute(route);
    const adj = computeAdjustment(model, route.segments, 'length');
    const csv = buildAdjustmentCsv(route, model, adj);
    const imported = readAdjustmentCsv('adjust.csv', csv, route);
    expect(imported.rowCount).toBe(5);
    expect(imported.matchedCount).toBe(5);
    expect(imported.residualMagnitude).toBeLessThan(2e-5); // 6 位小数舍入
    expect(closeEnough(imported.rebuiltEndpoint.x, 0, 1e-4)).toBe(true);
    expect(closeEnough(imported.rebuiltEndpoint.y, 0, 1e-4)).toBe(true);
  });

  it('读回路线二表格同样回到基点', () => {
    const route = resetPreset('base-point');
    const model = computeRoute(route);
    const adj = computeAdjustment(model, route.segments, 'equal');
    const csv = buildAdjustmentCsv(route, model, adj);
    const imported = readAdjustmentCsv('b.csv', csv, route);
    expect(imported.rebuiltEndpoint.x).toBeCloseTo(160, 4);
    expect(imported.rebuiltEndpoint.y).toBeCloseTo(60, 4);
  });

  it('改过位移的表也能读回，并如实报告新的闭合差', () => {
    const route = resetPreset('loop-origin');
    const model = computeRoute(route);
    const adj = computeAdjustment(model, route.segments, 'equal');
    const csv = buildAdjustmentCsv(route, model, adj);
    const table = parseCsvText(csv);
    const headers = table[0];
    const dxCol = headers.indexOf('修正后dx(m)');
    // 第一条数据行（段号 1）的修正后 dx 再减 1 米
    table[1][dxCol] = String(Number(table[1][dxCol]) - 1);
    const editedCsv = table.map((r) => r.join(',')).join('\r\n');
    const parsed = readAdjustmentCsv('edited.csv', editedCsv, route);
    expect(parsed.rowCount).toBe(5);
    // 终点 x 从 0 变成 -1（起点 x=0，第一段位移少 1），闭合差 e = T - E = +1
    expect(parsed.rebuiltEndpoint.x).toBeCloseTo(-1, 5);
    expect(parsed.residual.dx).toBeCloseTo(1, 5);
    expect(parsed.residualMagnitude).toBeGreaterThan(1);
  });
});
