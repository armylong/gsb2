#!/usr/bin/env node
/**
 * 合成工单与录音生成器（确定性，无第三方依赖）。
 *
 * 输出：
 *   public/data/manifest.json            工单 / 敲键 / 版本分段映射清单
 *   public/data/audio/<wo>-<ver>.wav     16kHz / 16bit / 单声道 PCM WAV
 *
 * 关键约束（与前端 src/lib/timeline.ts 使用同一套映射数学）：
 *  - 两版录音共享同一条「工单时刻」轴；每版可有 preRoll（开头多录的起点偏差）与 gaps（缺录区间）。
 *  - 缺录区间不写入文件样本，因此文件内位移 = 工单时刻 - preRoll - 此前缺录总时长，
 *    缺录之后的敲键不会在文件里前移。
 *  - 敲键时刻按采样率取整，保证样例标注与实际发声样本对齐。
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DATA = join(ROOT, 'public', 'data');
const OUT_AUDIO = join(OUT_DATA, 'audio');

const SAMPLE_RATE = 16000;
const BYTES_PER_SAMPLE = 2;
const CHUNK_SECONDS = 2; // 与前端分片大小一致
const GENERATED_AT = '2026-12-12T03:00:00.000Z';

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
function midiLabel(midi) {
  return `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
}
function midiFreq(midi) {
  return 440 * 2 ** ((midi - 69) / 12);
}
const q = (sec) => Math.round(sec * SAMPLE_RATE) / SAMPLE_RATE; // 采样对齐

/** 由 preRoll 与 gaps 推导「已录分段」：工单时刻区间 -> 文件时刻区间（单位秒） */
function buildSegments(durationSec, preRollSec, gaps) {
  const segments = [];
  let cursor = preRollSec;
  let fileCursor = 0;
  const sorted = [...gaps].sort((a, b) => a.startSec - b.startSec);
  for (const g of sorted) {
    if (g.startSec > cursor) {
      const jobEnd = g.startSec;
      const len = jobEnd - cursor;
      segments.push({
        jobStart: cursor,
        jobEnd,
        fileStart: fileCursor,
        fileEnd: fileCursor + len,
      });
      fileCursor += len;
    }
    cursor = Math.max(cursor, g.endSec);
  }
  if (cursor < durationSec) {
    segments.push({
      jobStart: cursor,
      jobEnd: durationSec,
      fileStart: fileCursor,
      fileEnd: fileCursor + (durationSec - cursor),
    });
  }
  return segments.map((s) => ({
    jobStart: q(s.jobStart),
    jobEnd: q(s.jobEnd),
    fileStart: q(s.fileStart),
    fileEnd: q(s.fileEnd),
  }));
}

/** 工单时刻 -> 文件秒（缺录区间返回 null）。生成器与前端共用同一算法 */
export function jobToFile(segments, jobSec) {
  for (const s of segments) {
    if (jobSec >= s.jobStart && jobSec < s.jobEnd) {
      return q(s.fileStart + (jobSec - s.jobStart));
    }
  }
  return null;
}

const PARTIAL_GAINS = [1.0, 0.5, 0.32, 0.18, 0.1, 0.06];
const TONE_SECONDS = 1.6;
const VERSION_VARIANTS = {
  pre: { gainScale: 0.85, decayScale: 1.18, highPartialScale: 1.28, detune: 1.0009, buzz: false },
  post: { gainScale: 1.0, decayScale: 0.92, highPartialScale: 0.68, detune: 0.9997, buzz: false },
};

/** 把一次敲键的衰减音叠加到 block（block 为 1 秒 float 缓冲） */
function renderTone(block, blockStartSec, strike, fileOnsetSec, variant, rand) {
  const f0 = midiFreq(strike.midi);
  const onsetSample = Math.round(fileOnsetSec * SAMPLE_RATE);
  const startSample = Math.round(blockStartSec * SAMPLE_RATE);
  const toneSamples = Math.round(TONE_SECONDS * SAMPLE_RATE);
  const from = Math.max(0, onsetSample - startSample);
  const to = Math.min(block.length, onsetSample + toneSamples - startSample);
  const attackSamples = Math.round(0.003 * SAMPLE_RATE);
  const decayBase = 0.62 + (84 - strike.midi) * 0.012; // 低音衰变慢
  const decay = decayBase * variant.decayScale;
  // 杂音键：附加非谐和蜂鸣 + 起始短噪声
  const buzzGains = strike.suspect ? [0, 0, 0, 0, 0, 0, 0.22, 0.12] : [];
  for (let i = from; i < to; i++) {
    const n = startSample + i - onsetSample;
    if (n < 0) continue;
    const t = n / SAMPLE_RATE;
    const env = Math.min(1, n / attackSamples) * Math.exp(-t / decay);
    let v = 0;
    for (let k = 1; k <= 6; k++) {
      const g = PARTIAL_GAINS[k - 1] * (k >= 4 ? variant.highPartialScale : 1);
      v += g * Math.sin(2 * Math.PI * f0 * k * variant.detune * t + k * 0.7);
    }
    if (strike.suspect) {
      v +=
        buzzGains[6] * Math.sin(2 * Math.PI * f0 * 7.3 * t) * (0.7 + 0.3 * Math.sin(2 * Math.PI * 47 * t));
      if (n < SAMPLE_RATE * 0.04) v += buzzGains[7] * (rand() * 2 - 1) * (1 - n / (SAMPLE_RATE * 0.04));
    }
    block[i] += env * variant.gainScale * (strike.velocity / 86) * v * 0.22;
  }
}

function writeWavHeader(samplesPerChannel) {
  const dataBytes = samplesPerChannel * BYTES_PER_SAMPLE;
  const buf = Buffer.alloc(44);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * BYTES_PER_SAMPLE, 28);
  buf.writeUInt16LE(BYTES_PER_SAMPLE, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

/** 构建一版 WAV 的完整字节缓冲，返回 sha256 与文件大小（哈希与落盘内容同源） */
async function writeVersionWav(path, durationSec, segments, strikes, version) {
  const totalSamples = Math.round(segments.reduce((acc, s) => acc + (s.jobEnd - s.jobStart) * SAMPLE_RATE, 0));
  const rand = mulberry32(version === 'pre' ? 0xa11ce : 0xb022);
  const variant = VERSION_VARIANTS[version];
  // 预计算每个敲键在文件中的起始样本（落在缺录区的为 null）
  const placed = strikes
    .map((strike) => {
      const f = jobToFile(segments, strike.jobTimeSec);
      return f === null ? null : { strike, fileSample: Math.round(f * SAMPLE_RATE) };
    })
    .filter(Boolean);

  const pcm = new Int16Array(totalSamples);
  const block = new Float32Array(SAMPLE_RATE);
  const blockCount = Math.ceil(totalSamples / SAMPLE_RATE);
  for (let b = 0; b < blockCount; b++) {
    const start = b * SAMPLE_RATE;
    const count = Math.min(SAMPLE_RATE, totalSamples - start);
    block.fill(0);
    // 本底噪声（低幅白噪）
    for (let i = 0; i < count; i++) block[i] = (rand() * 2 - 1) * 0.0045;
    // 敲键
    const blockStartSec = start / SAMPLE_RATE;
    for (const p of placed) {
      if (p.fileSample + TONE_SECONDS * SAMPLE_RATE < start) continue;
      if (p.fileSample > start + count) break;
      renderTone(block, blockStartSec, p.strike, p.fileSample / SAMPLE_RATE, variant, rand);
    }
    for (let i = 0; i < count; i++) {
      const clamped = Math.max(-1, Math.min(1, block[i]));
      pcm[start + i] = Math.round(clamped * 32767);
    }
  }

  const header = writeWavHeader(totalSamples);
  const out = Buffer.concat([header, Buffer.from(pcm.buffer)]);
  await writeFile(path, out);
  const hash = createHash('sha256').update(out).digest('hex');
  return { sha256: hash, fileSize: out.length, totalSamples };
}

function makeStrikes(durationSec, count, seed, gapWindow) {
  const rand = mulberry32(seed);
  const strikes = [];
  const span = durationSec - 40;
  for (let i = 0; i < count; i++) {
    const grid = 20 + (span * i) / count;
    const jitter = (rand() * 2 - 1) * 1.2;
    const jobTimeSec = q(Math.min(durationSec - 3, grid + jitter));
    const midi = 48 + Math.round(rand() * 36) + (i % 5 === 0 ? 7 : 0) - (i % 7 === 0 ? 5 : 0);
    const suspect = i % 17 === 6;
    strikes.push({
      id: i + 1,
      jobTimeSec,
      midi: Math.max(36, Math.min(96, midi)),
      velocity: 62 + Math.round(rand() * 34),
      suspect,
      note: suspect ? '复核备注：高频疑似杂音/蜂鸣，需要两版对照' : '',
    });
  }
  // 在指定缺录窗内强制放两键（用于演示「该版缺录、另一版可听」）
  if (gapWindow) {
    const [gStart, gEnd] = gapWindow;
    for (const jobTimeSec of [q(gStart + 0.9), q(gEnd - 0.8)]) {
      if (!strikes.some((s) => Math.abs(s.jobTimeSec - jobTimeSec) < 0.05)) {
        strikes.push({
          id: strikes.length + 1,
          jobTimeSec,
          midi: 60 + Math.round(rand() * 12),
          velocity: 78,
          suspect: false,
          note: '落在校准前缺录窗内的敲键',
        });
      }
    }
    strikes.sort((a, b) => a.jobTimeSec - b.jobTimeSec);
    strikes.forEach((s, i) => (s.id = i + 1));
  }
  return strikes.map((s) => ({ ...s, keyLabel: midiLabel(s.midi) }));
}

async function generateWorkOrder(spec) {
  const { id, title, instrument, technician, durationSec, strikes, versions: vSpecs } = spec;
  const versionOut = {};
  for (const version of ['pre', 'post']) {
    const cfg = vSpecs[version];
    const gaps = cfg.gaps.map((g) => ({ startSec: q(g[0]), endSec: q(g[1]) }));
    const segments = buildSegments(durationSec, q(cfg.preRollSec), gaps);
    const fileName = `${id}-${version}.wav`;
    const { sha256, fileSize } = await writeVersionWav(
      join(OUT_AUDIO, fileName),
      durationSec,
      segments,
      strikes,
      version,
    );
    versionOut[version] = {
      label: version === 'pre' ? '校准前' : '校准后',
      file: `data/audio/${fileName}`,
      fileSize,
      sha256,
      preRollSec: q(cfg.preRollSec),
      durationSec,
      gaps,
      segments,
    };
  }
  // 每键在每版的可听性由分段映射推导（单一事实来源）
  const strikeOut = strikes.map((s) => ({
    id: s.id,
    jobTimeSec: s.jobTimeSec,
    midi: s.midi,
    keyLabel: s.keyLabel,
    velocity: s.velocity,
    suspect: s.suspect,
    note: s.note,
    versions: {
      pre: { available: jobToFile(versionOut.pre.segments, s.jobTimeSec) !== null },
      post: { available: jobToFile(versionOut.post.segments, s.jobTimeSec) !== null },
    },
  }));
  return {
    id,
    title,
    instrument,
    technician,
    createdAt: GENERATED_AT,
    durationSec,
    chunkSeconds: CHUNK_SECONDS,
    versions: versionOut,
    strikes: strikeOut,
  };
}

async function main() {
  await mkdir(OUT_AUDIO, { recursive: true });

  // —— 主工单：两版各 20 分钟，含起点偏差（12s vs 8s）与中段 4.5s 缺录 ——
  const mainDuration = 1200;
  const mainGap = [723.0, 727.5];
  const mainStrikes = makeStrikes(mainDuration, 144, 20261138, mainGap);
  const main = await generateWorkOrder({
    id: 'WO-2026-1138',
    title: '立式钢琴键盘复核（88 键批次抽听）',
    instrument: '立式钢琴 UP-121 / 编号 PX-2207',
    technician: '虚构·周聆',
    durationSec: mainDuration,
    strikes: mainStrikes,
    versions: {
      pre: { preRollSec: 12.0, gaps: [mainGap] },
      post: { preRollSec: 8.0, gaps: [] },
    },
  });

  // —— 小型工单：验证页面在另一工单上的状态隔离 ——
  const smallDuration = 96;
  const smallStrikes = makeStrikes(smallDuration, 12, 20261142, [40, 43]);
  const small = await generateWorkOrder({
    id: 'WO-2026-1142',
    title: '电钢琴单键连击复核',
    instrument: '电钢琴 DP-88 / 编号 DP-7741',
    technician: '虚构·林越',
    durationSec: smallDuration,
    strikes: smallStrikes,
    versions: {
      pre: { preRollSec: 1.5, gaps: [[40, 43]] },
      post: { preRollSec: 3.0, gaps: [] },
    },
  });

  const manifest = {
    schemaVersion: 1,
    generatedAt: GENERATED_AT,
    sampleRate: SAMPLE_RATE,
    bytesPerSample: BYTES_PER_SAMPLE,
    channels: 1,
    chunkSeconds: CHUNK_SECONDS,
    workOrders: [main, small],
  };
  await writeFile(join(OUT_DATA, 'manifest.json'), JSON.stringify(manifest, null, 2));

  // 控制台核对摘要
  const totalAudio = main.versions.pre.fileSize + main.versions.post.fileSize;
  console.log('生成完成:');
  for (const wo of manifest.workOrders) {
    for (const v of ['pre', 'post']) {
      const meta = wo.versions[v];
      console.log(
        `  ${wo.id}/${v}: ${(meta.fileSize / 1024 / 1024).toFixed(2)} MiB, ` +
          `preRoll=${meta.preRollSec}s, gaps=${meta.gaps.length}, 敲键=${wo.strikes.length}`,
      );
    }
  }
  console.log(`主工单两版原音合计: ${(totalAudio / 1024 / 1024).toFixed(2)} MiB（要求 >= 64 MiB）`);
  // 自检：重算 sha 与大小
  for (const wo of manifest.workOrders) {
    for (const v of ['pre', 'post']) {
      const meta = wo.versions[v];
      const buf = await readFile(join(ROOT, 'public', meta.file));
      const h = createHash('sha256').update(buf).digest('hex');
      if (h !== meta.sha256 || buf.length !== meta.fileSize) throw new Error(`自检失败 ${wo.id}/${v}`);
    }
  }
  console.log('sha256 / 文件大小自检通过');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
