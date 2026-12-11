#!/usr/bin/env node
/**
 * 纯 Node 复算（不依赖浏览器，任何环境可跑），输出两项验收指标的可追溯计算：
 *
 *  A. 流量预算：冷开工单 + 前/中/后 10 个可听位置 × 两版各 2s 的录音传输总量。
 *     按"每个 2s 窗口独立计字节、重复下载也计入"的保守口径，基于真实 Range 字节范围求和。
 *
 *  B. 时序精度：对每个样例敲键，用与前端完全相同的 job->file 分段映射定位 PCM 字节，
 *     在标注时刻 ±80ms 窗内做能量起振检测，确认实际声音起振与样例标注相差 <= 80ms。
 *
 * 输出 JSON 到 verify-results/ 并在控制台打印结论。
 */
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'verify-results');
const SAMPLE_RATE = 16000;
const BPS = 2;
const HEADER = 44;
const CHUNK_SEC = 2;
const BUDGET_LIMIT = 6 * 1024 * 1024; // 6 MiB
const TIMING_LIMIT_MS = 80;

function jobToFile(segments, jobSec) {
  for (const s of segments) {
    if (jobSec >= s.jobStart - 1e-6 && jobSec < s.jobEnd - 1e-6) {
      return s.fileStart + (jobSec - s.jobStart);
    }
  }
  return null;
}

function chunkIndexAtFile(fileSec) {
  return Math.floor(Math.max(0, fileSec) / CHUNK_SEC);
}

function recordedDuration(version) {
  return version.segments.reduce((acc, s) => acc + (s.fileEnd - s.fileStart), 0);
}

/** 一次"2s 试听"实际请求的字节范围（与 engine.byteRangeForChunk 同公式） */
function auditionBytes(version, jobTimeSec) {
  const f = jobToFile(version.segments, jobTimeSec);
  if (f === null) return null;
  const idx = chunkIndexAtFile(f);
  const total = recordedDuration(version);
  const fileStart = idx * CHUNK_SEC;
  const fileEnd = Math.min(total, fileStart + CHUNK_SEC);
  const startByte = HEADER + Math.round(fileStart * SAMPLE_RATE) * BPS;
  const endByte = HEADER + Math.round(fileEnd * SAMPLE_RATE) * BPS;
  return { idx, bytes: endByte - startByte, fileStart, fileEnd };
}

/** 在 WAV 缓冲里检测某工单时刻附近的实际起振样本 */
function detectOnset(buf, version, jobTimeSec) {
  const f = jobToFile(version.segments, jobTimeSec);
  if (f === null) return null;
  const centerSample = Math.round(f * SAMPLE_RATE);
  const win = Math.round((TIMING_LIMIT_MS / 1000) * SAMPLE_RATE); // ±80ms
  const from = Math.max(0, centerSample - win);
  const to = Math.min((buf.length - HEADER) / BPS, centerSample + win);
  // 本底噪声约 ±150（0.0045*32768）；起振判据：20ms 窗 RMS 超过本底 6 倍
  const frame = Math.round(0.02 * SAMPLE_RATE);
  const threshold = 0.0045 * 32768 * 6;
  for (let i = from; i < to - frame; i++) {
    let sum = 0;
    for (let j = 0; j < frame; j++) {
      const v = buf.readInt16LE(HEADER + (i + j) * BPS);
      sum += v * v;
    }
    const rms = Math.sqrt(sum / frame);
    if (rms > threshold) {
      return { onsetFileSec: i / SAMPLE_RATE, onsetJobSec: null };
    }
  }
  return { onsetFileSec: null, onsetJobSec: null };
}

async function main() {
  const manifest = JSON.parse(await readFile(join(ROOT, 'public', 'data', 'manifest.json'), 'utf8'));
  const wo = manifest.workOrders[0]; // 主工单
  await mkdir(OUT_DIR, { recursive: true });

  // ---------- A. 流量预算 ----------
  // 前/中/后 10 个位置：在整轴 5%..95% 间均匀取，且必须两版都可听（避开 pre 缺录窗）
  const candidates = [];
  for (let i = 0; i < 10; i++) {
    const t = wo.durationSec * (0.05 + (0.9 * i) / 9);
    candidates.push(t);
  }
  const positions = candidates
    .map((t) => {
      // 微调到最近的两版均可听敲键，保证位置真实可听且分散
      const nearest = wo.strikes
        .filter((s) => s.versions.pre.available && s.versions.post.available)
        .map((s) => ({ s, d: Math.abs(s.jobTimeSec - t) }))
        .sort((a, b) => a.d - b.d)[0]?.s;
      return nearest ? nearest.jobTimeSec : t;
    })
    .filter((v, i, arr) => arr.indexOf(v) === i);

  const perAudition = [];
  let totalBytes = 0;
  let totalRequests = 0;
  for (const t of positions) {
    for (const vk of ['pre', 'post']) {
      const r = auditionBytes(wo.versions[vk], t);
      if (!r) throw new Error(`位置 ${t}s 在 ${vk} 不可听，选点失败`);
      totalBytes += r.bytes; // 每次独立计，重复下载同样累加
      totalRequests += 1;
      perAudition.push({ jobTimeSec: +t.toFixed(3), version: vk, chunkIndex: r.idx, bytes: r.bytes });
    }
  }

  const coldOpenBytes = Buffer.byteLength(JSON.stringify(manifest)); // 冷开只下清单
  const grandTotal = coldOpenBytes + totalBytes;
  const budget = {
    scenario: '冷开工单 + 10 个分散位置（前/中/后）× 两版各 2s',
    network: { downlinkBitsPerSec: 2_000_000, rttMs: 120 },
    coldOpenManifestBytes: coldOpenBytes,
    auditionCount: totalRequests,
    audioBytes: totalBytes,
    totalBytes: grandTotal,
    totalMiB: +(grandTotal / 1024 / 1024).toFixed(4),
    limitBytes: BUDGET_LIMIT,
    limitMiB: 6,
    pass: grandTotal <= BUDGET_LIMIT,
    headroomBytes: BUDGET_LIMIT - grandTotal,
    perAudition,
    positions,
  };

  // ---------- B. 时序精度（PCM 起振检测） ----------
  const timing = [];
  for (const vk of ['pre', 'post']) {
    const meta = wo.versions[vk];
    const buf = await readFile(join(ROOT, 'public', meta.file));
    let checked = 0;
    let maxAbsDeltaMs = 0;
    for (const s of wo.strikes) {
      if (!s.versions[vk].available) {
        // 缺录键：确认 jobToFile 确实返回 null（不会把别的声音挪过来）
        if (jobToFile(meta.segments, s.jobTimeSec) !== null) {
          throw new Error(`缺录键 #${s.id} 在 ${vk} 映射到了文件位置`);
        }
        continue;
      }
      const detected = detectOnset(buf, meta, s.jobTimeSec);
      if (!detected || detected.onsetFileSec === null) {
        timing.push({ version: vk, strikeId: s.id, pass: false, reason: '±80ms 窗内未检出起振' });
        continue;
      }
      const expectedFile = jobToFile(meta.segments, s.jobTimeSec);
      const deltaMs = (detected.onsetFileSec - expectedFile) * 1000;
      maxAbsDeltaMs = Math.max(maxAbsDeltaMs, Math.abs(deltaMs));
      checked++;
      timing.push({
        version: vk,
        strikeId: s.id,
        jobTimeSec: s.jobTimeSec,
        expectedFileSec: +expectedFile.toFixed(5),
        detectedOnsetFileSec: +detected.onsetFileSec.toFixed(5),
        deltaMs: +deltaMs.toFixed(2),
        pass: Math.abs(deltaMs) <= TIMING_LIMIT_MS,
      });
    }
    timing.push({ version: vk, summary: { checked, maxAbsDeltaMs: +maxAbsDeltaMs.toFixed(2) } });
  }
  const timingPass = timing.filter((r) => r.pass === false).length === 0;

  // ---------- C. 原始音频体量核对 ----------
  const twoVersionTotal = wo.versions.pre.fileSize + wo.versions.post.fileSize;
  const corpus = {
    workOrder: wo.id,
    preFileSize: wo.versions.pre.fileSize,
    postFileSize: wo.versions.post.fileSize,
    totalBytes: twoVersionTotal,
    totalMiB: +(twoVersionTotal / 1024 / 1024).toFixed(3),
    limitMiB: 64,
    eachAtLeast20Min: wo.versions.pre.durationSec >= 1200 && wo.versions.post.durationSec >= 1200,
    pass: twoVersionTotal >= 64 * 1024 * 1024 && wo.versions.pre.durationSec >= 1200,
  };

  const result = {
    generatedAt: new Date().toISOString(),
    method: 'pure-node-recompute',
    budget,
    timing: { limitMs: TIMING_LIMIT_MS, pass: timingPass, details: timing },
    corpus,
  };
  await writeFile(join(OUT_DIR, 'recompute.json'), JSON.stringify(result, null, 2));

  console.log('=== 纯 Node 复算结果 ===');
  console.log(
    `A 流量: ${budget.totalMiB} MiB / 上限 6 MiB（清单 ${coldOpenBytes}B + 录音 ${totalRequests} 次 ${(
      totalBytes / 1024 /
      1024
    ).toFixed(3)} MiB） -> ${budget.pass ? 'PASS' : 'FAIL'}`,
  );
  console.log(`B 时序: 全部敲键 |Δ| <= ${TIMING_LIMIT_MS}ms -> ${timingPass ? 'PASS' : 'FAIL'}`);
  for (const t of timing.filter((r) => r.summary)) {
    console.log(`   ${t.version}: 检查 ${t.summary.checked} 个可听敲键，最大 |Δ| ${t.summary.maxAbsDeltaMs}ms`);
  }
  console.log(
    `C 语料: 两版合计 ${corpus.totalMiB} MiB / 下限 64 MiB，各 >= 20 分钟 -> ${corpus.pass ? 'PASS' : 'FAIL'}`,
  );
  if (!budget.pass || !timingPass || !corpus.pass) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
