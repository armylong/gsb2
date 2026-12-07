// 格图配色: 采用 dataviz 参考调色板的蓝色顺序色阶(单一色相, 浅->深)。
// 格图像一张纸质作业图, 无论页面明暗都使用浅色纸面, 保证投影/打印一致。

export const MAP_COLORS = {
  paper: '#fcfcfb',
  paperEdge: '#e1e0d9',
  ink: '#0b0b0b',
  secondary: '#52514e',
  muted: '#898781',
  gridInner: 'rgba(11,11,11,0.42)',
  gridOuter: '#0b0b0b',
  sampleFrame: '#0b0b0b',
  dot: '#171b24',
  zeroFill: '#ffffff',
  excludedFill: '#fbeaea',
  excludedHatch: '#d03b3b',
  excludedText: '#b3261e',
  outFill: '#efede6',
  outDot: '#b9b7ac',
  outText: '#6f6d64',
  boundaryRing: '#eda100', // 黄 slot4: 压线点环
  dualRing: '#e34948', // 红 slot8: 样片外框×格线双压点
  enter: '#1baf7a', // aqua slot3: 进入
  leave: '#eb6834', // orange slot2: 离开
  select: '#2a78d6', // blue slot1: 选中格
} as const;

// 蓝色顺序 ramp(取自参考调色板 sequential blue 100..700 的关键步)。
const HEAT_STOPS: Array<{ t: number; rgb: [number, number, number] }> = [
  { t: 0.0, rgb: [255, 255, 255] }, // 0 颗: 白
  { t: 0.16, rgb: [205, 226, 251] }, // #cde2fb step100
  { t: 0.38, rgb: [134, 182, 239] }, // #86b6ef step250
  { t: 0.6, rgb: [57, 135, 229] }, // #3987e5 step400
  { t: 0.82, rgb: [42, 120, 214] }, // #2a78d6 step450
  { t: 1.0, rgb: [16, 66, 129] }, // #104281 step650
];

function mix(a: [number, number, number], b: [number, number, number], t: number): string {
  const r = Math.round(a[0] + (b[0] - a[0]) * t);
  const g = Math.round(a[1] + (b[1] - a[1]) * t);
  const bl = Math.round(a[2] + (b[2] - a[2]) * t);
  return `rgb(${r},${g},${bl})`;
}

/** 按计数取热力填充与文字颜色。count=0 时返回白底灰字。 */
export function heatStyle(count: number, max: number): { fill: string; text: string; t: number } {
  if (count <= 0) return { fill: MAP_COLORS.zeroFill, text: MAP_COLORS.muted, t: 0 };
  const m = Math.max(1, max);
  // sqrt 缩放让小计数之间也有可辨层次
  const t = Math.min(1, Math.sqrt(count / m));
  let i = 0;
  while (i < HEAT_STOPS.length - 2 && t > HEAT_STOPS[i + 1].t) i += 1;
  const s0 = HEAT_STOPS[i];
  const s1 = HEAT_STOPS[i + 1];
  const local = (t - s0.t) / (s1.t - s0.t || 1);
  const fill = mix(s0.rgb, s1.rgb, local);
  return { fill, text: t > 0.62 ? '#ffffff' : MAP_COLORS.ink, t };
}

/** 一次计数中 observed 格的最大计数(色阶上限)。 */
export function heatMaxOf(counts: Array<{ status: string; count: number }>): number {
  return counts.reduce((m, c) => (c.status === 'observed' && c.count > m ? c.count : m), 0);
}
