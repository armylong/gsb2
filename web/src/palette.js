// 伪彩色带：热成像领域惯用的顺序色带（黑→紫→红→橙→黄→白）。
// 颜色全部由停靠点插值计算并固化为 256 级 LUT，基础彩图与色标共用同一张表，
// 保证“彩图颜色”和“色标刻度”永远一致。数值读数始终以文本给出（颜色不是唯一编码）。

export const PALETTES = {
  iron: {
    label: '铁热 Iron',
    stops: [
      [0.0, [0, 0, 8]],
      [0.14, [38, 10, 82]],
      [0.30, [118, 22, 122]],
      [0.46, [190, 42, 92]],
      [0.62, [232, 92, 42]],
      [0.78, [246, 162, 42]],
      [0.90, [250, 222, 96]],
      [1.0, [255, 255, 240]],
    ],
  },
  inferno: {
    label: '熔岩 Inferno',
    stops: [
      [0.0, [0, 0, 4]],
      [0.15, [22, 11, 54]],
      [0.30, [66, 10, 104]],
      [0.45, [122, 28, 110]],
      [0.60, [182, 55, 90]],
      [0.75, [226, 100, 55]],
      [0.90, [248, 172, 60]],
      [1.0, [252, 255, 164]],
    ],
  },
  gray: {
    label: '灰度 Gray',
    stops: [
      [0.0, [0, 0, 0]],
      [1.0, [255, 255, 255]],
    ],
  },
};

// 由停靠点生成 256*3 的 Uint8 LUT。
export function buildLut(stops) {
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let a = stops[0];
    let b = stops[stops.length - 1];
    for (let s = 0; s < stops.length - 1; s++) {
      if (t >= stops[s][0] && t <= stops[s + 1][0]) {
        a = stops[s];
        b = stops[s + 1];
        break;
      }
    }
    const span = b[0] - a[0] || 1;
    const k = Math.min(1, Math.max(0, (t - a[0]) / span));
    lut[i * 3] = Math.round(a[1][0] + (b[1][0] - a[1][0]) * k);
    lut[i * 3 + 1] = Math.round(a[1][1] + (b[1][1] - a[1][1]) * k);
    lut[i * 3 + 2] = Math.round(a[1][2] + (b[1][2] - a[1][2]) * k);
  }
  return lut;
}

// 不带 LUT 的逐点插值（旧实现复现用：每次拖动都逐像素找停靠段）。
export function colorAtStops(stops, t, out) {
  t = Math.min(1, Math.max(0, t));
  let a = stops[0];
  let b = stops[stops.length - 1];
  for (let s = 0; s < stops.length - 1; s++) {
    if (t >= stops[s][0] && t <= stops[s + 1][0]) {
      a = stops[s];
      b = stops[s + 1];
      break;
    }
  }
  const span = b[0] - a[0] || 1;
  const k = (t - a[0]) / span;
  out[0] = a[1][0] + (b[1][0] - a[1][0]) * k;
  out[1] = a[1][1] + (b[1][1] - a[1][1]) * k;
  out[2] = a[1][2] + (b[1][2] - a[1][2]) * k;
  return out;
}

export function unitSuffix(unit) {
  return unit === 'F' ? '°F' : unit === 'K' ? 'K' : '°C';
}

export function convertC(c, unit) {
  if (unit === 'F') return c * 9 / 5 + 32;
  if (unit === 'K') return c + 273.15;
  return c;
}
