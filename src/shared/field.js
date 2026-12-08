// 固定种子的潮位场：甲、乙两版共用，保证“同一份网格”。
// 网格不在磁盘上存数据文件，而是由种子确定性地生成 —— 同样的 (x, y, t) 永远得到同样的水深。

export const GRID = { nx: 1920, ny: 1080, slices: 48 }; // 1920×1080 个采样点，48 个时间片（每片 1 小时）

export const STATIONS = [
  { id: 'A1', name: '本船测点', x: 0.32, y: 0.58 },
  { id: 'B2', name: '北汊灯船', x: 0.68, y: 0.30 },
  { id: 'C3', name: '南槽口',   x: 0.55, y: 0.78 },
  { id: 'D4', name: '锚地东',   x: 0.82, y: 0.62 },
];
export const CURRENT_STATION = 0;

function hash2(ix, iy, s) {
  let h = (ix * 374761393 + iy * 668265263 + s * 2246822519) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const fade = (t) => t * t * (3 - 2 * t);

function valueNoise(x, y, s) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = fade(x - x0), fy = fade(y - y0);
  const a = hash2(x0, y0, s), b = hash2(x0 + 1, y0, s);
  const c = hash2(x0, y0 + 1, s), d = hash2(x0 + 1, y0 + 1, s);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

// 水深（米）。x, y ∈ [0,1]，t 为时间片序号（0 .. GRID.slices-1）。
// 多倍频程噪声叠加潮周期 —— 既像真实潮场的不规则起伏，也是每片计算量的来源。
export function tideHeight(x, y, t) {
  const phase = (t / GRID.slices) * Math.PI * 4; // 48 片 ≈ 两个潮周期
  return 2.3
    + 1.3 * Math.sin(phase + x * 3.1 + y * 1.7)
    + 0.3 * Math.sin(phase * 2 + y * 5.0)
    + 0.90 * valueNoise(x * 6, y * 6, 11)
    + 0.50 * valueNoise(x * 14 + t * 0.15, y * 14, 29)
    + 0.25 * valueNoise(x * 30, y * 30 + t * 0.1, 47)
    + 0.12 * valueNoise(x * 62 + t * 0.05, y * 62, 83);
}

// 某测点全部时间片的潮位序列（轻量，预览页用）。
export function stationSeries(s) {
  const out = new Float32Array(GRID.slices);
  for (let t = 0; t < GRID.slices; t++) out[t] = tideHeight(s.x, s.y, t);
  return out;
}
