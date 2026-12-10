// 生成信号 + 光谱瀑布图的数据模型与色带。
// 优化版与基线版共用这一份模块：相同种子、相同列索引 -> 完全相同的列像素，
// 这是“同尺寸同数据对齐验证”能逐字节比对画布的前提。

export const SEED = 49445;

// 画布 / 网格的固定几何（设备像素）。两个版本、两次采集都使用同一套常量。
export const CANVAS_W = 960;
export const CANVAS_H = 384;
export const COL_W = 4; // 每个时间列占 4px
export const ROW_H = 2; // 每个频率 bin 占 2px
export const GRID_COLS = CANVAS_W / COL_W; // 240 个时间列 = 一屏窗口
export const GRID_ROWS = CANVAS_H / ROW_H; // 192 个频率 bin
export const COL_PERIOD_S = 0.05; // 每列代表 50ms 信号时间，一屏 12s

// 频率轴标注（MHz），对应 bin 比例 0..1（下->上 或 上->下由 CSS/绘制约定）
export const FREQ_TICKS = [
  { at: 0.0, label: '120' },
  { at: 0.25, label: '340' },
  { at: 0.5, label: '560' },
  { at: 0.75, label: '780' },
  { at: 1.0, label: '1000' },
];
// 时间轴标注：右缘为“现在”，向左每格 3s
export const TIME_TICKS = [
  { at: 0.0, label: '-12 s' },
  { at: 0.25, label: '-9 s' },
  { at: 0.5, label: '-6 s' },
  { at: 0.75, label: '-3 s' },
  { at: 1.0, label: '现在' },
];

// ---- inferno 型感知均匀连续色带（黑紫 -> 紫 -> 红 -> 橙 -> 黄白）----
const INFERNO_STOPS = [
  [0.0, [0, 0, 4]],
  [0.1, [22, 11, 57]],
  [0.2, [66, 10, 104]],
  [0.3, [106, 23, 110]],
  [0.4, [147, 38, 103]],
  [0.5, [188, 55, 84]],
  [0.6, [221, 81, 58]],
  [0.7, [243, 120, 25]],
  [0.8, [252, 165, 10]],
  [0.9, [246, 215, 70]],
  [1.0, [252, 255, 164]],
];

function buildLut(size = 256) {
  const lut = new Uint8ClampedArray(size * 3);
  for (let i = 0; i < size; i++) {
    const v = i / (size - 1);
    let a = INFERNO_STOPS[0];
    let b = INFERNO_STOPS[INFERNO_STOPS.length - 1];
    for (let s = 0; s < INFERNO_STOPS.length - 1; s++) {
      if (v >= INFERNO_STOPS[s][0] && v <= INFERNO_STOPS[s + 1][0]) {
        a = INFERNO_STOPS[s];
        b = INFERNO_STOPS[s + 1];
        break;
      }
    }
    const span = b[0] - a[0] || 1;
    const k = (v - a[0]) / span;
    lut[i * 3] = Math.round(a[1][0] + (b[1][0] - a[1][0]) * k);
    lut[i * 3 + 1] = Math.round(a[1][1] + (b[1][1] - a[1][1]) * k);
    lut[i * 3 + 2] = Math.round(a[1][2] + (b[1][2] - a[1][2]) * k);
  }
  return lut;
}

export const LUT = buildLut(256);
export const BG_RGB = [LUT[0], LUT[1], LUT[2]]; // #000004

// 色标图例（dB 相对强度），与 LUT 对应
export const COLOR_SCALE = [
  { v: 0, label: '-60 dB' },
  { v: 0.25, label: '-45 dB' },
  { v: 0.5, label: '-30 dB' },
  { v: 0.75, label: '-15 dB' },
  { v: 1, label: '0 dB' },
];

// 确定性整数哈希 -> [0,1)
function hash01(n) {
  let x = (n * 374761393 + 668265263) | 0;
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(x, mu, sigma) {
  const d = (x - mu) / sigma;
  return Math.exp(-0.5 * d * d);
}

/**
 * 光谱信号模型。column(i) 返回第 i 个时间列上 GRID_ROWS 个频率 bin 的强度 [0,1]。
 * 所有参数在构造时由固定种子生成，列数据按 i 记忆化，保证两个版本逐帧一致。
 */
export class SignalModel {
  constructor(seed = SEED) {
    const rnd = mulberry32(seed);
    // 若干缓慢漂移的载波峰：中心频率、漂移速度、峰宽、幅度、调制
    this.peaks = Array.from({ length: 5 }, (_, k) => ({
      f0: 0.12 + rnd() * 0.72,
      drift: (rnd() - 0.5) * 0.0009, // 每列的频率漂移（比例/列）
      sigma: 0.012 + rnd() * 0.02,
      amp: 0.45 + rnd() * 0.4,
      modFreq: 0.01 + rnd() * 0.03,
      phase: rnd() * Math.PI * 2,
      wobble: 0.01 + rnd() * 0.02,
      wobbleFreq: 0.02 + rnd() * 0.05,
      key: k,
    }));
    // 一条周期性扫频 chirp（8s 周期内扫过大部分频段）
    this.chirpPeriod = 160; // 列
    this.chirpWidth = 0.018;
    // 固定干扰线
    this.fixedLine = 0.37;
    this._cache = new Map();
  }

  column(i) {
    const cached = this._cache.get(i);
    if (cached) return cached;
    const bins = new Float32Array(GRID_ROWS);
    const t = i * COL_PERIOD_S;

    // 周期性故障窗口（与长稿文档里记录的三类异常对应）
    const cycle = i % 360;
    const dropout = cycle >= 200 && cycle < 244; // 探测器掉线：一段频带变暗
    const saturation = cycle < 8; // 饱和削顶：短暂宽带强输出
    const burst = cycle >= 300 && cycle < 312; // 瞬态 burst

    for (let b = 0; b < GRID_ROWS; b++) {
      const f = b / (GRID_ROWS - 1);
      // 噪声底 + 确定性颗粒
      let v = 0.055 + 0.03 * hash01(i * 7919 + b * 104729) + 0.012 * Math.sin(t * 3.1 + b * 0.7);

      // 漂移载波峰
      for (const p of this.peaks) {
        const center =
          p.f0 +
          p.drift * i +
          p.wobble * Math.sin(i * p.wobbleFreq + p.phase);
        const mod = 0.72 + 0.28 * Math.sin(i * p.modFreq + p.phase * 1.7);
        v += p.amp * mod * gaussian(f, center, p.sigma);
      }

      // 扫频 chirp：在每个周期内从 0.08 扫到 0.92
      const cp = (i % this.chirpPeriod) / this.chirpPeriod;
      const chirpF = 0.08 + cp * 0.84;
      v += 0.85 * gaussian(f, chirpF, this.chirpWidth) * (0.8 + 0.2 * Math.sin(i * 0.2));

      // 固定干扰线（带慢调制）
      v += 0.5 * (0.6 + 0.4 * Math.sin(i * 0.05)) * gaussian(f, this.fixedLine, 0.006);

      // 故障签名
      if (dropout && f > 0.52 && f < 0.72) v *= 0.12;
      if (saturation) v += 0.85 * (0.6 + 0.4 * hash01(i * 13 + b));
      if (burst) v += 0.7 * gaussian(f, 0.2 + 0.6 * hash01(i), 0.05) * hash01(i * 31 + b);

      bins[b] = v < 0 ? 0 : v > 1 ? 1 : v;
    }
    this._cache.set(i, bins);
    return bins;
  }

  // 把第 i 列光栅化为一块 COL_W*CANVAS_H 的 RGBA ImageData 字节。
  // 频率方向：bin 0（120 MHz，低频）画在底部，bin GRID_ROWS-1（1000 MHz）
  // 画在顶部，与 DOM 纵轴标注和文档插图方向一致。
  rasterizeColumn(i, target) {
    const col = this.column(i);
    const img =
      target || new Uint8ClampedArray(COL_W * CANVAS_H * 4);
    for (let b = 0; b < GRID_ROWS; b++) {
      const ci = Math.max(0, Math.min(255, Math.round(col[b] * 255)));
      const r = LUT[ci * 3];
      const g = LUT[ci * 3 + 1];
      const bl = LUT[ci * 3 + 2];
      const topRow = GRID_ROWS - 1 - b; // 高频靠上
      for (let yy = 0; yy < ROW_H; yy++) {
        const y = topRow * ROW_H + yy;
        for (let x = 0; x < COL_W; x++) {
          const o = (y * COL_W + x) * 4;
          img[o] = r;
          img[o + 1] = g;
          img[o + 2] = bl;
          img[o + 3] = 255;
        }
      }
    }
    return img;
  }
}

// FNV-1a 哈希，用于对齐验证时快速比对整块画布像素
export function fnv1a(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return ('00000000' + (h >>> 0).toString(16)).slice(-8);
}
