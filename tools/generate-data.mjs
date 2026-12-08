#!/usr/bin/env node
/**
 * 飞行课程实习 · 升降数据生成器（确定性，固定种子）
 *
 * 一次生成两份产物，二者共用同一套时间/高度坐标与阶段定义：
 *   1. data/flight-session.json          —— 概况页 / 回放页 / 跳转共用的唯一数据源
 *   2. replay/assets/profile-backdrop.svg —— 回放 Canvas 的画布辅助底图（网格 + 阶段带 + 地形剪影）
 *
 * 运行：npm run gen   （或 node tools/generate-data.mjs）
 * 不依赖任何第三方包；重复运行产物字节一致。
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SEED = 49435; // 任务编号，作为随机种子
const HZ = 2;                 // 采样率 2 Hz（每 0.5s 一个点）
const DT = 1 / HZ;
const DURATION = 1500;        // 任务时长 25 分钟
const SAMPLE_COUNT = Math.round(DURATION * HZ) + 1; // 3001
const FIELD_ELEV_M = 12;      // 训练机场场高（海拔）
const ALT_AXIS_MAX = 900;     // 剖面纵轴上限（米）
const SVG_W = 1000;
const SVG_H = 560;

/* ---------------- 确定性随机 ---------------- */

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianLike(rnd) {
  // 三个均匀分布相加近似零均值噪声，范围约 [-1.5, 1.5]
  return (rnd() + rnd() + rnd() - 1.5) / 1.5;
}

function movingAverage(values, window) {
  const half = Math.floor(window / 2);
  const out = new Array(values.length);
  for (let i = 0; i < values.length; i++) {
    let sum = 0;
    let n = 0;
    for (let j = i - half; j <= i + half; j++) {
      if (j >= 0 && j < values.length) { sum += values[j]; n++; }
    }
    out[i] = sum / n;
  }
  return out;
}

/* ---------------- 阶段与关键帧（真实训练航线） ---------------- */

const PHASES = [
  { id: 'taxi',      label: '地面滑行',       kind: 'ground',    start: 0,    end: 60 },
  { id: 'takeoff',   label: '起飞滑跑',       kind: 'takeoff',   start: 60,   end: 95 },
  { id: 'climb',     label: '初始爬升',       kind: 'climb',    start: 95,   end: 220 },
  { id: 'cruise',    label: '巡航平飞',       kind: 'cruise',   start: 220,  end: 430 },
  { id: 'climb2',    label: '爬升训练',       kind: 'climb',    start: 430,  end: 570 },
  { id: 'level',     label: '平飞修正',       kind: 'cruise',   start: 570,  end: 650 },
  { id: 'descend',   label: '下降训练',       kind: 'descent',  start: 650,  end: 830 },
  { id: 'crosswind', label: '航线·侧风边',    kind: 'pattern',  start: 830,  end: 880 },
  { id: 'downwind',  label: '航线·下风边',    kind: 'pattern',  start: 880,  end: 960 },
  { id: 'base',      label: '航线·基线边',    kind: 'pattern',  start: 960,  end: 1060 },
  { id: 'final',     label: '进近着陆',       kind: 'approach', start: 1060, end: 1420 },
  { id: 'rollout',   label: '着陆滑跑',       kind: 'ground',   start: 1420, end: 1500 },
];

// 高度关键帧 [t(s), 海拔(m)]，平滑插值
const ALT_KEYS = [
  [0, 12], [60, 12], [88, 14], [95, 20], [150, 200], [220, 430],
  [330, 436], [430, 430], [500, 640], [570, 790], [650, 796],
  [740, 610], [830, 430], [880, 360], [960, 315], [1010, 225],
  [1060, 150], [1200, 82], [1330, 30], [1380, 14], [1420, 12], [1500, 12],
];

// 空速关键帧 [t(s), km/h]
const IAS_KEYS = [
  [0, 0], [40, 18], [60, 20], [88, 78], [95, 92], [150, 128], [220, 150],
  [330, 168], [430, 165], [500, 142], [570, 132], [650, 140], [740, 150],
  [830, 160], [880, 150], [960, 130], [1010, 122], [1060, 115], [1200, 105],
  [1330, 90], [1380, 70], [1420, 35], [1500, 0],
];

// 航向关键帧（已展开角度，避免 360→0 回绕）[t(s), deg]
const HDG_KEYS = [
  [0, 35], [60, 90], [830, 90], [880, 180], [960, 270], [1010, 360],
  [1060, 450], [1500, 450],
];

function keyframeInterpolator(keys) {
  return (t) => {
    if (t <= keys[0][0]) return keys[0][1];
    const last = keys[keys.length - 1];
    if (t >= last[0]) return last[1];
    for (let i = 0; i < keys.length - 1; i++) {
      const [t0, v0] = keys[i];
      const [t1, v1] = keys[i + 1];
      if (t >= t0 && t <= t1) {
        let u = (t - t0) / (t1 - t0);
        u = u * u * (3 - 2 * u); // smoothstep
        return v0 + (v1 - v0) * u;
      }
    }
    return last[1];
  };
}

const altBase = keyframeInterpolator(ALT_KEYS);
const iasBase = keyframeInterpolator(IAS_KEYS);
const hdgBase = keyframeInterpolator(HDG_KEYS);

function phaseIndexAt(t) {
  for (let i = 0; i < PHASES.length; i++) {
    const p = PHASES[i];
    if (t >= p.start && (t < p.end || i === PHASES.length - 1)) return i;
  }
  return PHASES.length - 1;
}

const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;

/* ---------------- 生成采样序列 ---------------- */

const rndAlt = mulberry32(SEED);
const rndIas = mulberry32(SEED + 101);
const rndHdg = mulberry32(SEED + 202);
const rndJit = mulberry32(SEED + 303);

const altNoiseRaw = Array.from({ length: SAMPLE_COUNT }, () => gaussianLike(rndAlt));
const iasNoiseRaw = Array.from({ length: SAMPLE_COUNT }, () => gaussianLike(rndIas));
const hdgNoiseRaw = Array.from({ length: SAMPLE_COUNT }, () => gaussianLike(rndHdg));
const altNoise = movingAverage(altNoiseRaw, 7).map((v) => v * 1.15);
const iasNoise = movingAverage(iasNoiseRaw, 5).map((v) => v * 2.4);
const hdgNoise = movingAverage(hdgNoiseRaw, 5).map((v) => v * 1.8);

const altRaw = new Array(SAMPLE_COUNT);
for (let i = 0; i < SAMPLE_COUNT; i++) {
  const t = i * DT;
  const sensorJitter = (rndJit() - 0.5) * 0.5;
  altRaw[i] = Math.max(FIELD_ELEV_M - 0.6, altBase(t) + altNoise[i] + sensorJitter);
}

// 升降率由高度中心差分得到，再做轻度平滑（模拟航迹数据的导出）
const vsRaw = new Array(SAMPLE_COUNT);
for (let i = 0; i < SAMPLE_COUNT; i++) {
  const a = altRaw[Math.max(0, i - 1)];
  const b = altRaw[Math.min(SAMPLE_COUNT - 1, i + 1)];
  vsRaw[i] = (b - a) / (2 * DT);
}
const vsSmoothed = movingAverage(vsRaw, 5);

const samples = [];
for (let i = 0; i < SAMPLE_COUNT; i++) {
  const t = i * DT;
  const alt = round1(altRaw[i]);
  const vs = round2(vsSmoothed[i]);
  const ias = round1(Math.max(0, iasBase(t) + iasNoise[i]));
  const hdg = ((Math.round(hdgBase(t) + hdgNoise[i]) % 360) + 360) % 360;
  samples.push([round1(t), alt, vs, ias, hdg, phaseIndexAt(t)]);
}

const dataset = {
  schema: 'flight-altitude-replay/1',
  meta: {
    sessionId: 'FLT-20261209-49435',
    course: '飞行课程实习 · 起落航线与升降率训练',
    traineeAlias: '实习学员 · 编号 04935',
    dataDate: '2026-12-09',
    generator: 'tools/generate-data.mjs',
    seed: SEED,
    sampleHz: HZ,
    durationSec: DURATION,
    sampleCount: SAMPLE_COUNT,
    fieldElevationM: FIELD_ELEV_M,
    altitudeAxisMaxM: ALT_AXIS_MAX,
    units: { t: 's', alt: 'm (海拔)', vs: 'm/s', ias: 'km/h', hdg: 'deg' },
    sampleFields: ['t', 'alt', 'vs', 'ias', 'hdg', 'phase'],
    note: '固定种子生成的模拟实习航迹；概况统计、回放曲线与跳转均读取本文件，无第二份数据源。',
  },
  phases: PHASES,
  samples,
};

/* ---------------- 序列化 JSON（样本每行一条，便于查阅） ---------------- */

const samplesText = samples.map((s) => `    [${s.join(', ')}]`).join(',\n');
const phasesText = PHASES.map((p) =>
  `    { "id": ${JSON.stringify(p.id)}, "label": ${JSON.stringify(p.label)}, "kind": ${JSON.stringify(p.kind)}, "start": ${p.start}, "end": ${p.end} }`,
).join(',\n');

const json = `{
  "schema": ${JSON.stringify(dataset.schema)},
  "meta": ${JSON.stringify(dataset.meta, null, 2).replace(/\n/g, '\n  ')},
  "phases": [
${phasesText}
  ],
  "samples": [
${samplesText}
  ]
}
`;

/* ---------------- 生成画布底图 SVG（坐标与 Canvas 映射严格一致） ---------------- */

const sx = (t) => (t / DURATION) * SVG_W;
const sy = (alt) => SVG_H * (1 - alt / ALT_AXIS_MAX);

const gridY = [0, 150, 300, 450, 600, 750, 900]
  .map((a) => `  <line x1="0" y1="${sy(a).toFixed(2)}" x2="${SVG_W}" y2="${sy(a).toFixed(2)}" stroke="${a === 0 ? '#c3c2b7' : '#e1e0d9'}" stroke-width="${a === 0 ? 1.6 : 1}"/>`)
  .join('\n');

const gridX = [];
for (let t = 0; t <= DURATION; t += 150) {
  const x = sx(t).toFixed(2);
  gridX.push(`  <line x1="${x}" y1="0" x2="${x}" y2="${SVG_H}" stroke="#eae8e0" stroke-width="1"/>`);
}

const bands = PHASES.map((p, i) => {
  const x0 = sx(p.start).toFixed(2);
  const w = (sx(p.end) - sx(p.start)).toFixed(2);
  const fill = i % 2 === 0 ? '#0b0b0b' : '#2a78d6';
  const op = i % 2 === 0 ? 0.035 : 0.045;
  return `  <rect x="${x0}" y="0" width="${w}" height="${SVG_H}" fill="${fill}" opacity="${op}"/>`;
}).join('\n');

// 确定性地形剪影（底部起伏，高度 0~34m）
const terrainPts = [];
for (let x = 0; x <= SVG_W; x += 10) {
  const t = (x / SVG_W) * DURATION;
  const g = 9 + 9 * Math.sin(t / 120) + 5 * Math.sin(t / 47 + 1.7) + 3 * Math.sin(t / 23 + 0.4);
  terrainPts.push(`${x},${sy(Math.max(0, g)).toFixed(1)}`);
}
const terrainPath = `M0,${SVG_H} L${terrainPts.join(' L')} L${SVG_W},${SVG_H} Z`;
const terrainLine = `M${terrainPts.join(' L')}`;

const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${SVG_W}" height="${SVG_H}" viewBox="0 0 ${SVG_W} ${SVG_H}" role="img" aria-label="飞行剖面画布底图：网格、阶段带与地形剪影">
  <title>飞行剖面画布辅助底图</title>
  <desc>由 tools/generate-data.mjs 与 flight-session.json 同批生成；x 轴 0-1500 秒映射 0-1000，y 轴 0-900 米映射 560-0。</desc>
  <rect x="0" y="0" width="${SVG_W}" height="${SVG_H}" fill="#fbfaf6"/>
${bands}
${gridX.join('\n')}
${gridY}
  <path d="${terrainPath}" fill="#e4e0d2"/>
  <path d="${terrainLine}" fill="none" stroke="#c8c2b0" stroke-width="1.5"/>
  <rect x="0.75" y="0.75" width="${SVG_W - 1.5}" height="${SVG_H - 1.5}" fill="none" stroke="#d8d5ca" stroke-width="1.5"/>
</svg>
`;

/* ---------------- 落盘 ---------------- */

const dataDir = resolve(ROOT, 'data');
const assetDir = resolve(ROOT, 'replay/assets');
mkdirSync(dataDir, { recursive: true });
mkdirSync(assetDir, { recursive: true });

const dataPath = resolve(dataDir, 'flight-session.json');
const svgPath = resolve(assetDir, 'profile-backdrop.svg');
writeFileSync(dataPath, json, 'utf8');
writeFileSync(svgPath, svg, 'utf8');

const sha = createHash('sha256').update(json).digest('hex');
const maxAlt = Math.max(...samples.map((s) => s[1]));
const minAlt = Math.min(...samples.map((s) => s[1]));
console.log('[gen] data      ->', dataPath);
console.log('[gen] backdrop  ->', svgPath);
console.log(`[gen] samples=${SAMPLE_COUNT} duration=${DURATION}s seed=${SEED} altRange=${minAlt}..${maxAlt}m`);
console.log('[gen] sha256(json) =', sha);
