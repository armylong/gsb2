// 浏览器端指标采集器：所有时间均为相对采集器创建的毫秒数（performance 时钟）。
// 基准脚本通过 window.__METRICS__.snapshot() 读取，不依赖任何外部库。

export function createMetrics() {
  const origin = performance.now();
  const now = () => performance.now() - origin;

  /** @type {Array<{id:number,tileId:string,zone:string,start:number,end:number|null,status:string,duration:number|null,error?:string}>} */
  const requests = [];
  const reqById = new Map();
  let seq = 0;
  let inflight = 0;
  let peakInFlight = 0;

  const samples = [];
  const marks = [];
  const firstUsed = new Map(); // tileId -> {tile, zone, t}
  const drawReports = [];      // 节流后的“图块被绘制”事件，用于响应时间归因
  const lastDrawReport = new Map();
  const cacheRevisits = [];
  const frames = [];
  let longFrames = 0;
  let sampleTimer = null;

  function startSampling() {
    if (sampleTimer !== null) return;
    sampleTimer = setInterval(() => {
      samples.push({ t: Math.round(now()), n: inflight });
    }, 100);
  }

  function reqStart(tileId, zone, view) {
    const id = ++seq;
    const rec = { id, tileId, zone, start: Math.round(now()), end: null,
      status: "inflight", duration: null,
      view: view ? { x0: Math.round(view.x0), y0: Math.round(view.y0),
                     x1: Math.round(view.x1), y1: Math.round(view.y1) } : null };
    requests.push(rec);
    reqById.set(id, rec);
    inflight += 1;
    if (inflight > peakInFlight) peakInFlight = inflight;
    return { id };
  }

  function reqEnd(id, status, error) {
    const rec = reqById.get(id);
    if (!rec || rec.end !== null) return;
    rec.end = Math.round(now());
    rec.status = status; // ok | abort | error
    rec.duration = rec.end - rec.start;
    if (error) rec.error = String(error).slice(0, 160);
    inflight = Math.max(0, inflight - 1);
  }

  function mark(name) {
    marks.push({ name, t: Math.round(now()) });
  }

  /** 渲染器每帧对每张可见且已解码的图块调用。 */
  function noteTileDrawn(tileId, zone) {
    const t = now();
    if (!firstUsed.has(tileId)) {
      firstUsed.set(tileId, { tile: tileId, zone, t: Math.round(t) });
    }
    const last = lastDrawReport.get(tileId) ?? -Infinity;
    if (t - last >= 250) {
      lastDrawReport.set(tileId, t);
      drawReports.push({ t: Math.round(t), tile: tileId, zone });
    }
  }

  function cacheRevisit(tileId, zone) {
    cacheRevisits.push({ tile: tileId, zone, t: Math.round(now()) });
  }

  function frame(dtMs) {
    frames.push(Math.round(dtMs * 100) / 100);
    if (frames.length > 6000) frames.splice(0, frames.length - 6000);
    if (dtMs > 50) longFrames += 1;
  }

  function percentile(sorted, p) {
    if (!sorted.length) return null;
    const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
    return sorted[idx];
  }

  function frameStats() {
    const s = [...frames].sort((a, b) => a - b);
    return {
      samples: frames.length,
      p50: percentile(s, 50),
      p95: percentile(s, 95),
      p99: percentile(s, 99),
      max: s[s.length - 1] ?? null,
      longFrames: longFrames, // >50ms 的帧
    };
  }

  function snapshot() {
    const counts = { started: requests.length, ok: 0, aborted: 0, error: 0 };
    for (const r of requests) {
      if (r.status === "ok") counts.ok += 1;
      else if (r.status === "abort") counts.aborted += 1;
      else if (r.status === "error") counts.error += 1;
    }
    const requestedUnique = [...new Set(requests.map((r) => r.tileId))];
    return {
      elapsed: Math.round(now()),
      peakInFlight,
      inflightSamples: samples,
      marks,
      requests: requests.map((r) => ({ ...r })),
      counts,
      requestedUnique,
      usedTiles: [...firstUsed.keys()],
      firstUsed: [...firstUsed.values()],
      drawReports,
      cacheRevisits,
      cacheRevisitCount: cacheRevisits.length,
      frameStats: frameStats(),
    };
  }

  return {
    startSampling, reqStart, reqEnd, mark, noteTileDrawn,
    cacheRevisit, frame, snapshot,
    get inflight() { return inflight; },
    now: () => Math.round(now()),
  };
}
