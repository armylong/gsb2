// 生成模拟测量数据集（100 万测点）到 public/data/。
// 输出：
//   manifest.json            目录、几何骨架、缺测/交点/改正单时刻表
//   raw/L{l}V{v}.bin          每线每航次一个原始深度文件（Float32LE, 25 万点 = 1MiB）
//   chunks/L{l}V{v}/c{idx}.bin 1000 点切片：x Float32, y Float32, s Float32, depth Float32, id Uint32
//   echoes/L{l}V{v}.bin       模拟原始回波（正常浏览绝不下载，手动按钮才拉取）
//   correction-schedule.json  改正单到达时刻表（前端模拟慢网推送）
import {
  mkdirSync,
  writeFileSync,
  createWriteStream,
  readdirSync,
  rmSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LINES,
  VOYAGES,
  POINTS_PER_LINE,
  SPACING_M,
  SEG_POINTS,
  CHUNK_POINTS,
  SEG_PER_LINE,
  CHUNK_PER_LINE,
  SKELETON_SAMPLES_PER_LINE,
  MAX_CORRECTION_VERSION,
  INITIAL_UNAVAILABLE_PER_LINE,
  POINT_RECORD_BYTES,
  ECHO_RECORD_BYTES,
  cumulativeLengths,
  positionAt,
  findCrossing,
  rawDepth,
  correctionOffset,
  pointId,
  hashSeed,
  mulberry32,
} from './lib/dataset.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '..', 'public', 'data');
const ifMissing = process.argv.includes('--if-missing');

if (ifMissing) {
  try {
    readdirSync(join(outDir, 'chunks'));
    console.log('[gen] 数据集已存在，跳过生成。');
    process.exit(0);
  } catch {
    // 继续生成
  }
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
mkdirSync(join(outDir, 'raw'), { recursive: true });
mkdirSync(join(outDir, 'echoes'), { recursive: true });
mkdirSync(join(outDir, 'chunks'), { recursive: true });

const t0 = Date.now();
const lineGeom = LINES.map((ln) => {
  const cum = cumulativeLengths(ln.vertices);
  return { name: ln.name, vertices: ln.vertices, cum, total: cum[cum.length - 1] };
});

// ---- 交点 ----
const crossing = findCrossing(
  LINES[0].vertices,
  lineGeom[0].cum,
  LINES[1].vertices,
  lineGeom[1].cum,
);

// ---- 缺测区段（每线最后 20 个区段，即 80km，演示“这段还没到”）----
const missingSegments = [];
for (let l = 0; l < LINES.length; l++) {
  for (let seg = SEG_PER_LINE - INITIAL_UNAVAILABLE_PER_LINE; seg < SEG_PER_LINE; seg++) {
    missingSegments.push({ line: l, seg });
  }
}
const missingSet = new Set(missingSegments.map((m) => `${m.line}:${m.seg}`));
const segAvailable = (line, seg) => !missingSet.has(`${line}:${seg}`);

// ---- 骨架（每 1000m 采样，含缺测标记；平面图全量只靠它）----
const skeletons = [];
for (let l = 0; l < LINES.length; l++) {
  const g = lineGeom[l];
  const samples = [];
  const step = g.total / (SKELETON_SAMPLES_PER_LINE - 1);
  for (let i = 0; i < SKELETON_SAMPLES_PER_LINE; i++) {
    const s = i * step;
    const [x, y] = positionAt(LINES[l].vertices, g.cum, s);
    const seg = Math.min(SEG_PER_LINE - 1, Math.floor(s / (SEG_POINTS * SPACING_M)));
    samples.push({
      x: +x.toFixed(3),
      y: +y.toFixed(3),
      // 缺测采样点把 s 存为负值，前端按符号识别缺口（仅用于骨架渲染）
      s: +(s * (segAvailable(l, seg) ? 1 : -1)).toFixed(3),
      missing: !segAvailable(l, seg),
    });
  }
  skeletons.push(samples);
}

// ---- 改正单到达时刻表 ----
// v1 随测线同时到；v2/v3 分批、可乱序（同区段新版可能比旧版先到），
// 且 v2/v3 会补齐末尾缺测旧段。
const schedule = [];
let seq = 0;
const pushNotice = (arriveMs, line, seg, version, voyage) => {
  schedule.push({ seq: seq++, arriveMs, line, seg, version, voyage });
};

for (let l = 0; l < LINES.length; l++) {
  for (let seg = 0; seg < SEG_PER_LINE; seg++) {
    for (let v = 0; v < VOYAGES.length; v++) {
      pushNotice(0, l, seg, 1, v);
    }
  }
}
// v2/v3 分批投递，时间窗口互不重叠，确定性保证：
//   v3 前 40 段 1.0~2.5s 到 → v2 前 60 段 4.0~8.0s 才到
//   ⇒ 前 40 段同一航次上 v3 明确早于 v2（新版先到、旧版后到）
//   v3 全量（含末尾缺测段补段）2.5~4.0s 到
const wave = (version, waves, segLo, segHi, baseMs, strideMs) => {
  for (let l = 0; l < LINES.length; l++) {
    const per = Math.ceil((segHi - segLo) / waves);
    for (let w = 0; w < waves; w++) {
      const lo = segLo + w * per;
      const hi = Math.min(segHi, lo + per);
      // 同一波内各航次错开几十毫秒（抖动不足以跨越时间窗口）
      for (let seg = lo; seg < hi; seg++) {
        for (let v = 0; v < VOYAGES.length; v++) {
          const jitter = Math.floor(mulberry32(hashSeed(l, seg, version, v))() * 120);
          pushNotice(baseMs + w * strideMs + jitter + v * 40, l, seg, version, v);
        }
      }
    }
  }
};
wave(3, 3, 0, 40, 1000, 700);              // 1.0s ~ 2.4s：v3 先到
wave(3, 3, 40, SEG_PER_LINE, 2500, 700);  // 2.5s ~ 3.9s：v3 补齐尾部缺测段
wave(2, 5, 0, 60, 4000, 1000);            // 4.0s ~ 8.0s：v2 后到（确定性乱序）
schedule.sort((a, b) => a.arriveMs - b.arriveMs || a.seq - b.seq);
schedule.forEach((n, i) => (n.seq = i));

// ---- 点数据：原始深度、切片、回波 ----
// 切片索引无需落盘：路径/起点/字节数均可由参数确定性推导，
// 可用性由 manifest 的 missingSegments 推导（每区段恰含 2 个切片）。
for (let l = 0; l < LINES.length; l++) {
  const g = lineGeom[l];
  for (let v = 0; v < VOYAGES.length; v++) {
    const rawPath = join(outDir, 'raw', `L${l}V${v}.bin`);
    const rawOut = createWriteStream(rawPath);
    const echoPath = join(outDir, 'echoes', `L${l}V${v}.bin`);
    const echoOut = createWriteStream(echoPath);
    const cdir = join(outDir, 'chunks', `L${l}V${v}`);
    mkdirSync(cdir, { recursive: true });

    let chunkBuf = Buffer.alloc(CHUNK_POINTS * POINT_RECORD_BYTES);
    let inChunk = 0;
    let chunkIdx = 0;
    const flushChunk = () => {
      const file = join(cdir, `c${chunkIdx}.bin`);
      writeFileSync(file, chunkBuf.subarray(0, inChunk * POINT_RECORD_BYTES));
      chunkIdx++;
      inChunk = 0;
      chunkBuf = Buffer.alloc(CHUNK_POINTS * POINT_RECORD_BYTES);
    };

    for (let i = 0; i < POINTS_PER_LINE; i++) {
      const s = i * SPACING_M;
      const [x, y] = positionAt(LINES[l].vertices, g.cum, s);
      const depth = rawDepth(l, v, i, s);
      rawOut.write(Buffer.from(new Float32Array([depth]).buffer));
      // 回波：确定性伪波形（正常浏览不下载）
      const echoRng = mulberry32(hashSeed(91, l, v, i));
      const echo = new Float32Array(5);
      for (let k = 0; k < 5; k++) echo[k] = (echoRng() * 2 - 1) * 0.05 + depth;
      echoOut.write(Buffer.from(echo.buffer));

      const off = inChunk * POINT_RECORD_BYTES;
      chunkBuf.writeFloatLE(x, off);
      chunkBuf.writeFloatLE(y, off + 4);
      chunkBuf.writeFloatLE(s, off + 8);
      chunkBuf.writeFloatLE(depth, off + 12);
      chunkBuf.writeUInt32LE(pointId(l, v, i), off + 16);
      inChunk++;
      if (inChunk === CHUNK_POINTS) flushChunk();
    }
    if (inChunk > 0) flushChunk();

    await new Promise((res) => rawOut.end(res));
    await new Promise((res) => echoOut.end(res));
  }
  console.log(`[gen] 测线 ${l} 完成 (${Date.now() - t0}ms)`);
}

// ---- 改正表二进制（v2/v3，每记录 8 字节：seg/ver/voyage 打包 + 偏移）----
// 记录按 (line, seg, version, voyage) 顺序，line 由记录序号推导。
const corrRecords = [];
for (let l = 0; l < LINES.length; l++) {
  for (let seg = 0; seg < SEG_PER_LINE; seg++) {
    for (let version = 2; version <= MAX_CORRECTION_VERSION; version++) {
      for (let v = 0; v < VOYAGES.length; v++) {
        corrRecords.push({
          seg,
          version,
          voyage: v,
          offset: +correctionOffset(l, seg, version, v).toFixed(4),
        });
      }
    }
  }
}
const corrBuf = Buffer.alloc(corrRecords.length * 8);
corrRecords.forEach((r, i) => {
  const packed = (r.seg << 3) | ((r.version - 2) << 1) | r.voyage;
  corrBuf.writeUInt32LE(packed, i * 8);
  corrBuf.writeFloatLE(r.offset, i * 8 + 4);
});
writeFileSync(join(outDir, 'corrections.bin'), corrBuf);

// ---- 时刻表二进制（每份 8 字节：arriveMs u32 + 打包字段 u32）----
const schedBuf = Buffer.alloc(schedule.length * 8);
schedule.forEach((n, i) => {
  schedBuf.writeUInt32LE(n.arriveMs, i * 8);
  const packed =
    ((n.line << 31) | (n.seg << 24) | ((n.version - 1) << 22) | (n.voyage << 21) | n.seq) >>> 0;
  schedBuf.writeUInt32LE(packed >>> 0, i * 8 + 4);
});
writeFileSync(join(outDir, 'correction-schedule.bin'), schedBuf);

// ---- 骨架二进制（每线 501 点 × 12 字节 x/y/s Float32；缺测由 s 区段推导）----
const skelBuf = Buffer.alloc(LINES.length * SKELETON_SAMPLES_PER_LINE * 12);
let sp = 0;
for (let l = 0; l < LINES.length; l++) {
  for (const pt of skeletons[l]) {
    skelBuf.writeFloatLE(pt.x, sp);
    skelBuf.writeFloatLE(pt.y, sp + 4);
    skelBuf.writeFloatLE(pt.s, sp + 8);
    sp += 12;
  }
}
writeFileSync(join(outDir, 'skeleton.bin'), skelBuf);

// ---- manifest（小：几何 + 目录参数）----
const manifest = {
  generatedAt: new Date().toISOString(),
  params: {
    lineCount: LINES.length,
    voyageCount: VOYAGES.length,
    pointsPerLine: POINTS_PER_LINE,
    totalPoints: POINTS_PER_LINE * LINES.length * VOYAGES.length,
    spacingM: SPACING_M,
    segPoints: SEG_POINTS,
    chunkPoints: CHUNK_POINTS,
    segPerLine: SEG_PER_LINE,
    chunkPerLine: CHUNK_PER_LINE,
    pointRecordBytes: POINT_RECORD_BYTES,
    echoRecordBytes: ECHO_RECORD_BYTES,
    maxCorrectionVersion: MAX_CORRECTION_VERSION,
    skeletonSamplesPerLine: SKELETON_SAMPLES_PER_LINE,
    correctionsPerLine: corrRecords.length / LINES.length,
  },
  files: {
    skeleton: 'skeleton.bin',
    corrections: 'corrections.bin',
    schedule: 'correction-schedule.bin',
    chunkTemplate: 'chunks/L{line}V{voyage}/c{chunk}.bin',
    rawTemplate: 'raw/L{line}V{voyage}.bin',
    echoTemplate: 'echoes/L{line}V{voyage}.bin',
  },
  lines: LINES.map((ln, l) => ({
    name: ln.name,
    vertices: ln.vertices,
    lengthM: +lineGeom[l].total.toFixed(3),
  })),
  voyages: VOYAGES,
  crossing: {
    x: +crossing.x.toFixed(3),
    y: +crossing.y.toFixed(3),
    s: [+crossing.s0.toFixed(3), +crossing.s1.toFixed(3)],
    nearestIdx: [
      Math.round(crossing.s0 / SPACING_M),
      Math.round(crossing.s1 / SPACING_M),
    ],
  },
  missingSegments,
};
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest));

console.log(
  `[gen] 完成：${manifest.params.totalPoints} 测点，1000 切片，` +
    `${schedule.length} 份改正单，用时 ${Date.now() - t0}ms`,
);
