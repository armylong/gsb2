/**
 * 追迹核心不变量测试(不依赖 WebGL):
 *   npx esbuild test/sanity.ts --bundle --format=esm --outfile=/tmp/sanity.mjs && node /tmp/sanity.mjs
 */
import * as THREE from 'three';
import { WaterField } from '../src/water';
import { traceCaustics } from '../src/tracer';

let failures = 0;
function check(name: string, cond: boolean, detail = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
  if (!cond) failures++;
}

const DOWN = new THREE.Vector3(0, -1, 0);
const base = { width: 2, height: 2, raysPerSide: 128 };

// 1. 全平水面 + 垂直入射 → 均匀照明,处处 ≈ 1,无出界
{
  const f = new WaterField();
  f.amplitude = 0;
  const r = traceCaustics(f, { ...base, time: 1.234, lightDir: DOWN, depth: 0.6 });
  check('平面: 均匀照明 max≈1', Math.abs(r.maxE - 1) < 1e-9, `max=${r.maxE}`);
  check('平面: 平均照度≈1', Math.abs(r.meanE - 1) < 1e-9, `mean=${r.meanE}`);
  check('平面: 无出界光线', r.outCount === 0);
}

// 2. 全平水面 + 斜照 → 盘内仍是均匀照明,边缘光线出界被标记
{
  const f = new WaterField();
  f.amplitude = 0;
  const dir = new THREE.Vector3(Math.sin(Math.PI / 4), -Math.cos(Math.PI / 4), 0).normalize();
  const r = traceCaustics(f, { ...base, time: 0, lightDir: dir, depth: 0.6 });
  check('斜照: 有出界光线且被计数', r.outCount > 0, `out=${r.outCount}`);
  check('斜照: 盘内最大照度≈1(均匀)', Math.abs(r.maxE - 1) < 1e-9, `max=${r.maxE}`);
  check('斜照: 平均照度<1(能量出界)', r.meanE < 1, `mean=${r.meanE.toFixed(3)}`);
}

// 3. 固定时刻:加深再撤回 → 光纹逐位复原
{
  const f = new WaterField();
  f.amplitude = 0.025;
  const t = 2.4;
  const a = traceCaustics(f, { ...base, time: t, lightDir: DOWN, depth: 0.6 });
  traceCaustics(f, { ...base, time: t, lightDir: DOWN, depth: 1.2 }); // 加深
  const c = traceCaustics(f, { ...base, time: t, lightDir: DOWN, depth: 0.6 }); // 撤回
  let same = a.hist.length === c.hist.length;
  for (let i = 0; i < a.hist.length && same; i++) same = a.hist[i] === c.hist[i];
  check('固定时刻: 深度撤回后光纹精确复原', same);
}

// 4. 加密取样:平均照度不变(不变亮),纹更细(峰值不降)
{
  const f = new WaterField();
  f.amplitude = 0.03;
  const coarse = traceCaustics(f, { ...base, time: 1.0, lightDir: DOWN, depth: 0.8, raysPerSide: 64 });
  const fine = traceCaustics(f, { ...base, time: 1.0, lightDir: DOWN, depth: 0.8, raysPerSide: 256 });
  check(
    '取样密度: 平均照度基本一致',
    Math.abs(coarse.meanE - fine.meanE) < 0.02,
    `64→${coarse.meanE.toFixed(3)}  256→${fine.meanE.toFixed(3)}`,
  );
  check(
    '取样密度: 峰值不下降(纹更细更亮)',
    fine.maxE >= coarse.maxE * 0.9,
    `64→${coarse.maxE.toFixed(2)}  256→${fine.maxE.toFixed(2)}`,
  );
}

// 5. 波幅为 0 时法线恒为 +y
{
  const f = new WaterField();
  f.amplitude = 0;
  const n = f.normal(0.37, -0.42, 5.5);
  check('平面: 法线恒为 +y', n.x === 0 && n.y === 1 && n.z === 0);
}

process.exit(failures === 0 ? 0 : 1);
