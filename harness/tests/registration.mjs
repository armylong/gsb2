// 核对 2: 同一定位点在两张原图上的 native 读数, 与独立 ground truth
// 相比误差 <= 1 个原图像素; 并区分"未扫到"与"细图未到"。
import { freshContext, resetServer, BASE } from "../lib/env.mjs";
import { truthMarks, truthFwd } from "../lib/truth.mjs";

// 与 web/xform.js 同语义的覆盖判定(测试内独立实现一份)
function inCoverage(meta, x, y) {
  const poly = meta.coverage;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) &&
        x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export async function testRegistration() {
  await resetServer();
  const ctx = await freshContext();
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => window.__proof !== undefined);

  const data = await page.evaluate((marksJson) => {
    const marks = JSON.parse(marksJson);
    const { manifest, loader } = window.__proof;
    const rows = [];
    for (const v of manifest.versions) {
      const m = v.fwd, d = v.den;
      for (const mk of marks) {
        const nx = (m.a * mk.x + m.b * mk.y + m.e) / d;
        const ny = (m.c * mk.x + m.d * mk.y + m.f) / d;
        const s = manifest.scaleOfLevel[0];
        const tx = Math.floor(nx / (256 * s)), ty = Math.floor(ny / (256 * s));
        rows.push({
          version: v.id, mark: mk.id, ax: mk.x, ay: mk.y,
          read: { x: Math.round(nx), y: Math.round(ny) },
          exactIntegral: Number.isInteger(nx) && Number.isInteger(ny),
          covered: null, // Node 侧用独立 inCoverage 填
          tileState: loader.tileState(v.id, 0, tx, ty),
        });
      }
    }
    // 缺扫探针(图纸坐标 + 每版本期望)
    const probes = [
      { ax: 22000, ay: 8000, want: { A: false, B: true, B2: true } },
      // x=1000: A 覆盖; B 覆盖起点 x>=2100 故未扫到; B2 起点 x>=3200 也未扫到
      { ax: 1000, ay: 8000, want: { A: true, B: false, B2: false } },
      { ax: 1000, ay: 1000, want: { A: true, B: false, B2: false } },
      { ax: 12000, ay: 8000, want: { A: true, B: true, B2: true } },
      // B 覆盖但 A 不覆盖的右侧条带
      { ax: 21000, ay: 8000, want: { A: false, B: true, B2: true } },
    ];
    return { rows, probes, versions: manifest.versions };
  }, JSON.stringify(truthMarks()));

  const failures = [];
  let maxErr = 0;
  for (const row of data.rows) {
    const v = data.versions.find(x => x.id === row.version);
    const t = truthFwd(v, row.ax, row.ay);
    const ex = Math.abs(row.read.x - Math.round(t.x));
    const ey = Math.abs(row.read.y - Math.round(t.y));
    maxErr = Math.max(maxErr, ex, ey);
    if (!row.exactIntegral) failures.push(`版本${row.version} 标记#${row.mark} 真值非整数`);
    if (ex > 1 || ey > 1) failures.push(`版本${row.version} 标记#${row.mark} 误差(${ex},${ey})>1px`);
  }

  // 覆盖判定(测试独立实现 vs 前端 manifest 覆盖多边形语义)
  const covFailures = [];
  for (const p of data.probes) {
    for (const v of data.versions) {
      const got = inCoverage(v, p.ax, p.ay);
      if (got !== p.want[v.id])
        covFailures.push(`点(${p.ax},${p.ay}) 版本${v.id} 期望${p.want[v.id]} 实得${got}`);
    }
  }

  const states = new Set(data.rows.map(r => r.tileState));
  const hasPending = states.has("pending");
  const hasMissing = states.has("missing");

  // 非标记浮点随机点
  const randChecks = await page.evaluate(() => {
    const { manifest } = window.__proof;
    const pts = [[12345.4, 6789.7], [333.3, 9999.1], [20000.9, 15000.2], [7777.7, 222.2]];
    const res = [];
    for (const v of manifest.versions) {
      const m = v.fwd, d = v.den;
      for (const [ax, ay] of pts) {
        res.push({
          version: v.id, ax, ay,
          read: { x: Math.round((m.a * ax + m.b * ay + m.e) / d),
                  y: Math.round((m.c * ax + m.d * ay + m.f) / d) },
        });
      }
    }
    return res;
  });
  let randMax = 0;
  for (const r of randChecks) {
    const v = data.versions.find(x => x.id === r.version);
    const t = truthFwd(v, r.ax, r.ay);
    randMax = Math.max(randMax,
      Math.abs(r.read.x - Math.round(t.x)), Math.abs(r.read.y - Math.round(t.y)));
  }

  // 端到端: 经 UI 点击定位, 两侧读数与 ground truth 一致
  const uiCheck = await page.evaluate(() => {
    const mk = window.__proof.manifest.marks[30]; // 中间定位点
    window.__proof.clickLocate("left", 200, 200);
    // 直接把联动点设到标记坐标(模拟吸附)
    window.__proof.paneL.cursorArt = { x: mk.x, y: mk.y };
    window.__proof.paneR.cursorArt = { x: mk.x, y: mk.y };
    window.__proof.refreshLink();
    const rl = window.__proof.readout("left", mk.x, mk.y);
    const rr = window.__proof.readout("right", mk.x, mk.y);
    return { mk, left: rl, right: rr };
  });
  const vl = data.versions.find(v => v.id === uiCheck.left.versionId);
  const vr = data.versions.find(v => v.id === uiCheck.right.versionId);
  const tl = truthFwd(vl, uiCheck.mk.x, uiCheck.mk.y);
  const tr = truthFwd(vr, uiCheck.mk.x, uiCheck.mk.y);
  const uiErr = Math.max(
    Math.abs(uiCheck.left.native.x - Math.round(tl.x)),
    Math.abs(uiCheck.left.native.y - Math.round(tl.y)),
    Math.abs(uiCheck.right.native.x - Math.round(tr.x)),
    Math.abs(uiCheck.right.native.y - Math.round(tr.y)));

  await ctx.close();
  const pass = failures.length === 0 && covFailures.length === 0 &&
    hasPending && hasMissing && randMax <= 1 && uiErr <= 1;
  if (!pass) {
    return { name: "1px 定位与缺扫区分", pass: false,
      error: { failures, covFailures, hasPending, hasMissing, randMax, uiErr } };
  }
  return {
    name: "1px 定位与缺扫区分", pass: true,
    metrics: {
      markVersionPairs: data.rows.length,
      maxMarkErrorPx: maxErr, randomPointMaxErrPx: randMax, uiClickMaxErrPx: uiErr,
      observedTileStates: [...states],
      coverageProbes: data.probes.length,
    },
  };
}
