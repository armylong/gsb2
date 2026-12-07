import { test } from "node:test";
import assert from "node:assert/strict";
import {
  coveredFraction,
  evaluateSampling,
  fluxAt,
  getGeometry,
  overlapArea,
  sampleScene,
  type SceneParams,
} from "./transit.ts";

const base: SceneParams = { r: 0.3, b: 0.5, v: 1, t0: 0 };

test("重叠面积在外切之外为 0，完全进入时为整个行星面积", () => {
  assert.equal(overlapArea(1.31, 0.3), 0);
  assert.equal(overlapArea(2, 0.3), 0);
  assert.ok(Math.abs(overlapArea(0.6, 0.3) - Math.PI * 0.09) < 1e-12);
  assert.ok(Math.abs(overlapArea(0, 0.3) - Math.PI * 0.09) < 1e-12);
});

test("相切处遮挡比例连续且为 0", () => {
  const r = 0.3;
  const d = 1 + r;
  const eps = 1e-7;
  assert.equal(coveredFraction(d, r), 0);
  assert.equal(coveredFraction(d + eps, r), 0);
  assert.ok(coveredFraction(d - eps, r) > 0);
  assert.ok(coveredFraction(d - eps, r) < 1e-6);
});

test("内切处整个行星刚好遮满，不产生跳变", () => {
  const r = 0.3;
  const d = 1 - r;
  const eps = 1e-7;
  const full = Math.PI * r * r / Math.PI;
  assert.ok(Math.abs(coveredFraction(d, r) - full) < 1e-12);
  assert.ok(Math.abs(coveredFraction(d - eps, r) - full) < 1e-12);
  assert.ok(coveredFraction(d + eps, r) < full);
});

test("均匀星面下的亮度始终在 [0,1]，且接触时刻为 1", () => {
  const g = getGeometry(base);
  for (const p of sampleScene(base, 200)) {
    assert.ok(p.flux >= 0 && p.flux <= 1);
  }
  assert.equal(fluxAt(base, g.firstContact as number), 1);
  assert.equal(fluxAt(base, g.lastContact as number), 1);
});

test("擦过：圆心在星面外仍会被遮住一部分", () => {
  const grazing: SceneParams = { r: 0.4, b: 1.15, v: 0.9, t0: 0 };
  const g = getGeometry(grazing);
  assert.equal(g.status, "grazing");
  assert.equal(g.centerOutside, true);
  assert.ok(g.maxCovered > 0);
  assert.ok(g.maxCovered < Math.PI * 0.16 / Math.PI + 1e-9);
  assert.equal(fluxAt(grazing, g.firstContact as number), 1);
  const mid = fluxAt(grazing, 0);
  assert.ok(mid < 1 && mid > 0.9);
});

test("恰好外切：初触与末触合并，无全入/始出，最大遮挡为零", () => {
  const tangent: SceneParams = { r: 0.3, b: 1.3, v: 1, t0: 0 };
  const g = getGeometry(tangent);
  assert.equal(g.status, "grazing");
  assert.equal(g.tangency, "external");
  assert.equal(g.maxCovered, 0);
  assert.equal(g.contacts[0].time, 0);
  assert.equal(g.contacts[3].time, 0);
  assert.equal(g.contacts[1].exists, false);
  assert.equal(g.contacts[2].exists, false);
  assert.equal(fluxAt(tangent, 0), 1);
});

test("恰好内切：全入与始出合并到最近时刻", () => {
  const tangent: SceneParams = { r: 0.3, b: 0.7, v: 1, t0: 0 };
  const g = getGeometry(tangent);
  assert.equal(g.status, "full");
  assert.equal(g.tangency, "internal");
  assert.equal(g.contacts[1].time, 0);
  assert.equal(g.contacts[2].exists, false);
  assert.ok(Math.abs(g.maxCovered - 0.09) < 1e-12);
});

test("未接触：没有初触标记", () => {
  const miss: SceneParams = { r: 0.2, b: 1.45, v: 1.2, t0: 0 };
  const g = getGeometry(miss);
  assert.equal(g.status, "miss");
  assert.equal(g.maxCovered, 0);
  assert.equal(g.contacts[0].exists, false);
  assert.equal(g.contacts[3].exists, false);
  for (const p of sampleScene(miss, 50)) assert.equal(p.flux, 1);
});

test("采样越密，漏掉的最深越小", () => {
  const params: SceneParams = { r: 0.5, b: 0.03, v: 1.2, t0: 0 };
  const sparse = evaluateSampling(params, 6);
  const dense = evaluateSampling(params, 240);
  assert.ok(sparse.missedDepthPp > 1);
  assert.ok(dense.missedDepthPp < sparse.missedDepthPp);
  assert.ok(dense.missedDepthPp < 0.1);
  assert.ok(Math.abs(dense.deepestGeometric.flux - (1 - coveredFraction(params.b, params.r))) < 1e-12);
});

test("判定在相切边界附近一致", () => {
  const r = 0.3;
  const below = getGeometry({ ...base, r, b: 1.3 - 1e-6 });
  const above = getGeometry({ ...base, r, b: 1.3 + 1e-6 });
  const at = getGeometry({ ...base, r, b: 1.3 });
  assert.equal(at.status, "grazing");
  assert.equal(below.status, "grazing");
  assert.equal(above.status, "miss");
  assert.ok(below.maxCovered < 1e-5);
  assert.equal(above.maxCovered, 0);
});
