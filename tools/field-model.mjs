// 可重复的热图场模型：固定种子 + 解析热源叠加，不依赖任何外部文件。
// 分辨率取常见热像仪 VGA 级 1280×960（4:3）；浏览器端读取生成产物
// （web/data/*.i16 / *.f32），Node 基准脚本直接复用本模型核对轨迹终点真值。

export const W = 1280;
export const H = 960;
export const SEED = 49440;

// 维修场景命名的热源位置（全分辨率像素坐标，左上角为原点）。
// 设计坐标系为 320×240，下面各值均为设计值 ×4，便于轨迹按比例复用。
const S = 4;
export const SCENE = {
  ambientC: 23.5,
  motor: { x: 188 * S, y: 132 * S, sx: 46 * S, sy: 34 * S, amp: 33 },  // 电机外壳大热源
  chip: { x: 246 * S, y: 86 * S, sx: 8.5 * S, sy: 7.5 * S, amp: 41 },    // 功率芯片：全场最高点附近
  connectorA: { x: 72 * S, y: 168 * S, sx: 15 * S, sy: 12 * S, amp: 17 },
  connectorB: { x: 96 * S, y: 182 * S, sx: 9 * S, sy: 8 * S, amp: 10 },
  fanCold: { x: 58 * S, y: 58 * S, sx: 30 * S, sy: 24 * S, amp: -11 },  // 风扇/通风口冷区
  cornerCold: { x: 300 * S, y: 220 * S, sx: 40 * S, sy: 30 * S, amp: -6 },
};

// 母线（对角长条热源）线段端点与高斯宽度，同样从设计坐标 ×4。
const BUSBAR = { ax: 40 * S, ay: 40 * S, bx: 280 * S, by: 200 * S, sigma: 5.5 * S, amp: 9 };

export function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(x, y, s) {
  const dx = (x - s.x) / s.sx;
  const dy = (y - s.y) / s.sy;
  return s.amp * Math.exp(-0.5 * (dx * dx + dy * dy));
}

// 点到线段的距离高斯。
function busbar(x, y) {
  const { ax, ay, bx, by, sigma, amp } = BUSBAR;
  const vx = bx - ax, vy = by - ay;
  const wx = x - ax, wy = y - ay;
  const denom = vx * vx + vy * vy;
  const proj = (wx * vx + wy * vy) / denom;
  if (proj <= 0 || proj >= 1) return 0;
  const px = ax + proj * vx;
  const py = ay + proj * vy;
  const d = Math.hypot(x - px, y - py);
  return amp * Math.exp(-(d * d) / (2 * sigma * sigma));
}

// 返回 Float64 精确模型场（°C），长度 W*H，行优先。
export function buildField() {
  const rnd = mulberry32(SEED);
  const f = new Float64Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let t = SCENE.ambientC;
      // 机柜内整体向右下缓慢升温（归一化梯度，与分辨率无关）
      t += 4.0 * (x / W) + 2.5 * (y / H);
      t += gauss(x, y, SCENE.motor);
      t += gauss(x, y, SCENE.chip);
      t += gauss(x, y, SCENE.connectorA);
      t += gauss(x, y, SCENE.connectorB);
      t += busbar(x, y);
      t += gauss(x, y, SCENE.fanCold);
      t += gauss(x, y, SCENE.cornerCold);
      // 固定种子的传感器噪声 ±0.25°C
      t += (rnd() - 0.5) * 0.5;
      f[y * W + x] = t;
    }
  }
  return f;
}

export function argmaxIndex(field) {
  let bi = 0;
  for (let i = 1; i < field.length; i++) if (field[i] > field[bi]) bi = i;
  return { index: bi, x: bi % W, y: Math.floor(bi / W), valueC: field[bi] };
}

export function argminIndex(field) {
  let bi = 0;
  for (let i = 1; i < field.length; i++) if (field[i] < field[bi]) bi = i;
  return { index: bi, x: bi % W, y: Math.floor(bi / W), valueC: field[bi] };
}

export function cToF(c) { return c * 9 / 5 + 32; }
export function cToK(c) { return c + 273.15; }
export function convertTemp(c, unit) {
  return unit === 'F' ? cToF(c) : unit === 'K' ? cToK(c) : c;
}
