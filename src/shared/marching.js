// 等深线的计算与绘图：采样 → marching squares 提取等值线段 → 水深底色 + 线段绘制。
// 这是“重”的那部分代码：640×400 网格每片约 25 万次采样 + 25 万个格子的等值线提取。

import { tideHeight } from './field.js';

// 对时间片 t 在 nx×ny 规则格网上采样水深。
export function sampleGrid(nx, ny, t) {
  const g = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    const y = j / (ny - 1);
    for (let i = 0; i < nx; i++) {
      g[j * nx + i] = tideHeight(i / (nx - 1), y, t);
    }
  }
  return g;
}

// marching squares：提取水深 == level 的等值线段，返回 [x1,y1,x2,y2, ...]（格子坐标）。
export function contourSegments(g, nx, ny, level) {
  const out = [];
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = g[j * nx + i], b = g[j * nx + i + 1];
      const c = g[(j + 1) * nx + i + 1], d = g[(j + 1) * nx + i];
      let idx = 0;
      if (a > level) idx |= 8;
      if (b > level) idx |= 4;
      if (c > level) idx |= 2;
      if (d > level) idx |= 1;
      if (idx === 0 || idx === 15) continue;
      const top = lerp(i, j, i + 1, j, a, b, level);
      const right = lerp(i + 1, j, i + 1, j + 1, b, c, level);
      const bottom = lerp(i, j + 1, i + 1, j + 1, d, c, level);
      const left = lerp(i, j, i, j + 1, a, d, level);
      switch (idx) {
        case 1: case 14: seg(out, left, bottom); break;
        case 2: case 13: seg(out, bottom, right); break;
        case 3: case 12: seg(out, left, right); break;
        case 4: case 11: seg(out, top, right); break;
        case 6: case 9: seg(out, top, bottom); break;
        case 7: case 8: seg(out, left, top); break;
        case 5: seg(out, left, top); seg(out, bottom, right); break;
        case 10: seg(out, top, right); seg(out, left, bottom); break;
      }
    }
  }
  return Float32Array.from(out);
}

function lerp(x1, y1, x2, y2, v1, v2, level) {
  const k = (level - v1) / (v2 - v1 || 1e-9);
  return [x1 + (x2 - x1) * k, y1 + (y2 - y1) * k];
}
function seg(out, p, q) { out.push(p[0], p[1], q[0], q[1]); }

// 水深底色（深蓝=深，沙色=浅），返回 ImageData（主线程和 Worker 里都可用）。
export function depthImage(g, nx, ny) {
  const img = new ImageData(nx, ny);
  let mn = Infinity, mx = -Infinity;
  for (const v of g) { if (v < mn) mn = v; if (v > mx) mx = v; }
  const span = mx - mn || 1;
  const d = img.data;
  for (let i = 0; i < g.length; i++) {
    const u = (g[i] - mn) / span;
    const [r, gg, b] = ramp(u);
    d[i * 4] = r; d[i * 4 + 1] = gg; d[i * 4 + 2] = b; d[i * 4 + 3] = 255;
  }
  return img;
}

function ramp(u) {
  const deep = [8, 48, 107], mid = [107, 174, 214], shal = [240, 230, 180];
  const mix = (p, q, k) => [0, 1, 2].map(c => Math.round(p[c] + (q[c] - p[c]) * k));
  return u < 0.5 ? mix(deep, mid, u * 2) : mix(mid, shal, (u - 0.5) * 2);
}

// 把等值线段画到 canvas（坐标即像素，调用方保证 canvas 尺寸 == 网格尺寸）。
export function strokeSegments(ctx, segs) {
  ctx.strokeStyle = 'rgba(200, 30, 30, 0.95)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  for (let k = 0; k < segs.length; k += 4) {
    ctx.moveTo(segs[k], segs[k + 1]);
    ctx.lineTo(segs[k + 2], segs[k + 3]);
  }
  ctx.stroke();
}
