// 数据集常量：生成器与（通过 manifest 间接）前端共享的单一事实来源。
// 纯 Node ESM，无第三方依赖。

export const LINES = [
  {
    name: 'L1-主槽测线',
    vertices: [
      [0, 800],
      [120000, 600],
      [250000, 1000],
      [380000, 700],
      [500000, 900],
    ],
  },
  {
    name: 'L2-斜交测线',
    vertices: [
      [120000, -6000],
      [200000, -2000],
      [250000, 950],
      [310000, 3500],
      [380000, 7000],
    ],
  },
];

export const VOYAGES = [
  { id: 0, name: '白班航次 D1', tideBias: 0.0 },
  { id: 1, name: '夜班航次 D2', tideBias: 0.35 },
];

export const LINE_COUNT = 2;
export const VOYAGE_COUNT = 2;
export const POINTS_PER_LINE = 250_000; // 每线每航次 25 万 → 总计 100 万
export const SPACING_M = 2; // 沿线点距 2m，线长 500km
export const SEG_POINTS = 2000; // 一个区段 4000m / 2000 点
export const CHUNK_POINTS = 1000; // 一个网络切片 1000 点 = 20KiB
export const SEG_PER_LINE = POINTS_PER_LINE / SEG_POINTS; // 125
export const CHUNK_PER_LINE = POINTS_PER_LINE / CHUNK_POINTS; // 250
export const SKELETON_SAMPLES_PER_LINE = 501; // 每 1000m 一个骨架点，平面图无需拉全量
export const MAX_CORRECTION_VERSION = 3;
export const INITIAL_UNAVAILABLE_PER_LINE = 20;
export const POINT_RECORD_BYTES = 20;
export const ECHO_RECORD_BYTES = 20;

// 确定性 32bit 哈希 → mulberry32
export function hashSeed(...ints) {
  let h = 2166136261 >>> 0;
  for (const v of ints) {
    h ^= (v | 0) >>> 0;
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 折线累计长度
export function cumulativeLengths(vertices) {
  const cum = [0];
  for (let i = 1; i < vertices.length; i++) {
    const dx = vertices[i][0] - vertices[i - 1][0];
    const dy = vertices[i][1] - vertices[i - 1][1];
    cum.push(cum[i - 1] + Math.hypot(dx, dy));
  }
  return cum;
}

// 沿线距离 s → 平面坐标
export function positionAt(vertices, cum, s) {
  const total = cum[cum.length - 1];
  const ss = Math.max(0, Math.min(total, s));
  let i = 1;
  while (i < cum.length - 1 && cum[i] < ss) i++;
  const segLen = cum[i] - cum[i - 1];
  const t = segLen === 0 ? 0 : (ss - cum[i - 1]) / segLen;
  return [
    vertices[i - 1][0] + (vertices[i][0] - vertices[i - 1][0]) * t,
    vertices[i - 1][1] + (vertices[i][1] - vertices[i - 1][1]) * t,
  ];
}

// 点到折线的投影，返回 { s, dist }
export function projectToPolyline(vertices, cum, x, y) {
  let best = { s: 0, dist: Infinity };
  for (let i = 1; i < vertices.length; i++) {
    const ax = vertices[i - 1][0];
    const ay = vertices[i - 1][1];
    const bx = vertices[i][0];
    const by = vertices[i][1];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : ((x - ax) * dx + (y - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const px = ax + dx * t;
    const py = ay + dy * t;
    const dist = Math.hypot(x - px, y - py);
    if (dist < best.dist) {
      best = { s: cum[i - 1] + t * (cum[i] - cum[i - 1]), dist };
    }
  }
  return best;
}

// 两条折线的交点（本数据恰好一个内部交点）
export function findCrossing(v0, c0, v1, c1) {
  for (let i = 1; i < v0.length; i++) {
    for (let j = 1; j < v1.length; j++) {
      const p = v0[i - 1];
      const r = [v0[i][0] - p[0], v0[i][1] - p[1]];
      const q = v1[j - 1];
      const s = [v1[j][0] - q[0], v1[j][1] - q[1]];
      const rxs = r[0] * s[1] - r[1] * s[0];
      if (rxs === 0) continue;
      const qmp = [q[0] - p[0], q[1] - p[1]];
      const t = (qmp[0] * s[1] - qmp[1] * s[0]) / rxs;
      const u = (qmp[0] * r[1] - qmp[1] * r[0]) / rxs;
      if (t > 0 && t < 1 && u > 0 && u < 1) {
        return {
          s0: c0[i - 1] + t * (c0[i] - c0[i - 1]),
          s1: c1[j - 1] + u * (c1[j] - c1[j - 1]),
          x: p[0] + t * r[0],
          y: p[1] + t * r[1],
        };
      }
    }
  }
  throw new Error('两条测线没有内部交点');
}

// 原始深度：同 s 上两个航次读数不同（潮位偏差 + 各自噪声）
export function rawDepth(line, voyage, idx, s) {
  const base =
    8 +
    0.00004 * s +
    1.2 * Math.sin(s / 3000) +
    0.5 * Math.sin(s / 700 + line * 2) +
    0.2 * Math.sin(s / 1100 + voyage);
  const noise = (mulberry32(hashSeed(line, voyage, idx))() - 0.5) * 0.08;
  return base + VOYAGES[voyage].tideBias + noise;
}

// 改正偏移：版本 2/3，按 (线,区段,版本,航次) 确定性生成
export function correctionOffset(line, seg, version, voyage) {
  const rng = mulberry32(hashSeed(77 + line, seg * 13 + 7, version * 31, voyage * 17 + 3));
  const amp = version === 3 ? 0.09 : 0.06;
  const tilt = voyage * 0.012 * (version === 3 ? 1 : -1);
  return (rng() * 2 - 1) * amp + tilt;
}

export function pointId(line, voyage, idx) {
  return line * 500_000 + voyage * POINTS_PER_LINE + idx;
}
