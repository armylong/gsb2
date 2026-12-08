/**
 * 飞行数据共享纯函数：概况统计、时刻格式化、采样插值。
 * 概况页与回放页都从 data/flight-session.json 取数后调用这里，
 * 保证「同一份数据」在三个场景（概况 / 播放 / 跳转）中的口径一致。
 */

export const PHASE_KIND_META = {
  ground:    { label: '地面', color: '#6b7280' },
  takeoff:   { label: '起飞', color: '#6250d6' },
  climb:     { label: '爬升', color: '#2a78d6' },
  cruise:    { label: '巡航', color: '#1baf7a' },
  descent:   { label: '下降', color: '#eb6834' },
  pattern:   { label: '航线', color: '#eda100' },
  approach:  { label: '进近', color: '#e87ba4' },
};

/** 秒 -> mm:ss.d（例如 75.3 -> "01:15.3"；1500 -> "25:00.0"） */
export function formatClock(sec, tenths = true) {
  if (!Number.isFinite(sec)) return '--:--';
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  const mm = String(m).padStart(2, '0');
  if (!tenths) return `${mm}:${String(Math.floor(rest)).padStart(2, '0')}`;
  return `${mm}:${rest.toFixed(1).padStart(4, '0')}`;
}

/** 秒 -> mm:ss（表格用） */
export function formatMmSs(sec) {
  return formatClock(sec, false);
}

/**
 * 在等间隔采样序列中取 t 时刻的插值状态。
 * samples 行格式：[t, alt, vs, ias, hdg, phaseIndex]
 * 越界时钳到端点。
 */
export function sampleAt(samples, t) {
  const n = samples.length;
  if (n === 0) return null;
  if (t <= samples[0][0]) return toState(samples[0], 0);
  const last = samples[n - 1];
  if (t >= last[0]) return toState(last, last[5]);

  // 二分找右侧样本
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid][0] <= t) lo = mid;
    else hi = mid;
  }
  const a = samples[lo];
  const b = samples[hi];
  const span = b[0] - a[0] || 1;
  const u = Math.min(1, Math.max(0, (t - a[0]) / span));
  const lerp = (x, y) => x + (y - x) * u;
  // 航向按展开角度插值会回绕；数据里航向本身在关键帧间平滑且已取模，
  // 这里对相邻航向做最短弧插值。
  let hdgA = a[4];
  let hdgB = b[4];
  let dh = ((hdgB - hdgA + 540) % 360) - 180;
  const hdg = (hdgA + dh * u + 360) % 360;
  return {
    t,
    alt: lerp(a[1], b[1]),
    vs: lerp(a[2], b[2]),
    ias: lerp(a[3], b[3]),
    hdg,
    phaseIndex: u < 0.5 ? a[5] : b[5],
  };
}

function toState(row, phaseIndex) {
  return { t: row[0], alt: row[1], vs: row[2], ias: row[3], hdg: row[4], phaseIndex: row[5] ?? phaseIndex };
}

/**
 * 从同一份 samples 计算概况页全部统计量。
 */
export function computeOverviewStats(dataset) {
  const { samples, phases, meta } = dataset;
  const duration = meta.durationSec;

  let maxAlt = -Infinity;
  let minAlt = Infinity;
  let maxAltT = 0;
  let maxVS = -Infinity;
  let minVS = Infinity;
  let climbTotal = 0;
  let descentTotal = 0;
  let iasSum = 0;

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const [t, alt, vs, ias] = s;
    if (alt > maxAlt) { maxAlt = alt; maxAltT = t; }
    if (alt < minAlt) minAlt = alt;
    if (vs > maxVS) maxVS = vs;
    if (vs < minVS) minVS = vs;
    iasSum += ias;
    if (i > 0) {
      const d = alt - samples[i - 1][1];
      if (d > 0) climbTotal += d;
      else descentTotal += -d;
    }
  }

  // 高度分布直方图（按 100m 分箱，0..900）
  const binEdges = [];
  const BIN = 100;
  const maxBin = Math.ceil(meta.altitudeAxisMaxM / BIN); // 9
  const bins = Array.from({ length: maxBin }, (_, i) => ({
    from: i * BIN,
    to: (i + 1) * BIN,
    count: 0,
  }));
  for (const s of samples) {
    const idx = Math.min(maxBin - 1, Math.max(0, Math.floor(s[1] / BIN)));
    bins[idx].count++;
  }

  // 阶段统计
  const phaseStats = phases.map((p) => {
    const rows = samples.filter((s) => s[0] >= p.start && s[0] < p.end + 0.01);
    let pMin = Infinity;
    let pMax = -Infinity;
    let vsSum = 0;
    for (const r of rows) {
      if (r[1] < pMin) pMin = r[1];
      if (r[1] > pMax) pMax = r[1];
      vsSum += r[2];
    }
    return {
      ...p,
      duration: p.end - p.start,
      sampleCount: rows.length,
      minAlt: rows.length ? pMin : 0,
      maxAlt: rows.length ? pMax : 0,
      avgVS: rows.length ? vsSum / rows.length : 0,
    };
  });

  const maxAltPhase = phases[sampleAt(samples, maxAltT)?.phaseIndex ?? 0]?.label ?? '';

  return {
    duration,
    sampleCount: samples.length,
    sampleHz: meta.sampleHz,
    maxAlt: Math.round(maxAlt * 10) / 10,
    minAlt: Math.round(minAlt * 10) / 10,
    maxAltT,
    maxAltPhase,
    maxVS: Math.round(maxVS * 100) / 100,
    minVS: Math.round(minVS * 100) / 100,
    climbTotal: Math.round(climbTotal),
    descentTotal: Math.round(descentTotal),
    avgIas: Math.round((iasSum / samples.length) * 10) / 10,
    bins,
    phaseStats,
  };
}

/** 解析用户输入的时刻：纯数字按秒；支持 mm:ss / mm:ss.d */
export function parseTimeInput(raw) {
  if (typeof raw !== 'string') return NaN;
  const s = raw.trim();
  if (!s) return NaN;
  if (s.includes(':')) {
    const parts = s.split(':');
    if (parts.length !== 2) return NaN;
    const m = Number(parts[0]);
    const sec = Number(parts[1]);
    if (!Number.isFinite(m) || !Number.isFinite(sec) || m < 0 || sec < 0 || sec >= 60) return NaN;
    return m * 60 + sec;
  }
  const v = Number(s);
  return Number.isFinite(v) && v >= 0 ? v : NaN;
}
