// 独立 ground truth: 用整数分数重算已知位置, 不依赖前端 xform.js。
// 图纸 24000x16000, 定位点网格 9 列 x 7 行, 间距 2400/2000, 起点 (2400,2000)。
export const AW = 24000, AH = 16000;

export function truthMarks() {
  const out = [];
  for (let r = 0; r < 7; r++)
    for (let c = 0; c < 9; c++)
      out.push({ id: r * 9 + c + 1, x: 2400 + c * 2400, y: 2000 + r * 2000 });
  return out;
}

// artwork -> native, 返回精确浮点(系数设计保证标记点为整数)
export function truthFwd(v, x, y) {
  const m = v.fwd, d = v.den;
  return { x: (m.a * x + m.b * y + m.e) / d, y: (m.c * x + m.d * y + m.f) / d };
}
// native -> artwork
export function truthInv(v, nx, ny) {
  const m = v.inv, d = m.den2 ?? 1;
  return { x: (m.a * nx + m.b * ny + m.e) / d, y: (m.c * nx + m.d * ny + m.f) / d };
}
export const round1 = v => Math.round(v);

export function pct(sorted, p) {
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[i];
}
