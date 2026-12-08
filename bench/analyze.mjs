// 汇总一次 bench 运行的全部证据，输出 analysis.json / analysis.md，并把精选证据
// 复制到 docs/evidence/<runId>/ 供报告引用。用法：node bench/analyze.mjs [runDir]
import { readFileSync, writeFileSync, mkdirSync, cpSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const resultsRoot = join(ROOT, 'bench', 'results');
const argDir = process.argv[2];
const runDir = argDir
  ? (argDir.startsWith('/') ? argDir : join(resultsRoot, argDir))
  : join(resultsRoot, readFileSync(join(resultsRoot, 'LATEST'), 'utf8').trim());
const runId = basename(runDir);

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

function quantile(sorted, q) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}
function stats(values) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { n: 0 };
  const sum = v.reduce((a, b) => a + b, 0);
  const r2 = (x) => Math.round(x * 1000) / 1000;
  return {
    n: v.length,
    avg: r2(sum / v.length),
    p50: r2(quantile(v, 0.5)),
    p90: r2(quantile(v, 0.9)),
    p95: r2(quantile(v, 0.95)),
    p99: r2(quantile(v, 0.99)),
    max: r2(v[v.length - 1]),
    sum: r2(sum),
  };
}
const ms = (n) => (n == null ? '—' : `${n} ms`);

function analyzeTrace(events) {
  const out = { pointerMoveDispatch: null, longTasks: null, paint: null, topSliceNames: [] };
  if (!Array.isArray(events) || !events.length) return out;
  const pm = [];
  const long = [];
  const paint = [];
  const nameCount = new Map();
  for (const e of events) {
    if (!e.name) continue;
    nameCount.set(e.name, (nameCount.get(e.name) || 0) + 1);
    if (e.name === 'EventDispatch' && e.args && e.args.data && e.args.data.type === 'pointermove' && typeof e.dur === 'number') {
      pm.push(e.dur / 1000);
    }
    if (e.name === 'LongTask' && typeof e.dur === 'number') long.push(e.dur / 1000);
    if (e.name === 'Paint' && typeof e.dur === 'number') paint.push(e.dur / 1000);
  }
  out.pointerMoveDispatch = stats(pm);
  out.longTasks = { count: long.length, totalMs: stats(long).sum ?? 0, maxMs: stats(long).max ?? 0 };
  out.paint = stats(paint);
  out.topSliceNames = [...nameCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 18);
  return out;
}

function networkByStage(requests) {
  const stages = new Map();
  for (const r of requests) {
    const st = r.stage || 'unknown';
    if (!stages.has(st)) stages.set(st, []);
    stages.get(st).push(r);
  }
  const result = {};
  for (const [st, reqs] of stages) {
    result[st] = {
      count: reqs.length,
      totalBytes: reqs.reduce((a, r) => a + (r.contentLength || 0), 0),
      requests: reqs.map((r) => ({
        path: r.path, method: r.method, type: r.resourceType, status: r.status,
        mime: r.mimeType, bytes: r.contentLength || null, durationMs: r.durationMs ?? null,
        failed: r.failed || null,
      })),
    };
  }
  return result;
}

const summary = readJson(join(runDir, 'index.json'));
const scenarioIds = summary.scenarios.map((s) => s.id);
const analysis = { runId, runDir, generatedAt: new Date().toISOString(), environment: {
  node: summary.node, chrome: summary.chromeVersion, puppeteerCore: summary.puppeteerCore,
  chromeBin: summary.chromeBin, trajectory: summary.trajectory, expectedFinal: summary.expectedFinal,
}, scenarios: {} };

const md = [];
md.push(`# 基准分析 ${runId}\n`);
md.push(`- Node ${summary.node} · ${summary.chromeVersion} · puppeteer-core ${summary.puppeteerCore}`);
md.push(`- 轨迹：${summary.trajectory.totalSteps} 步（slow ${summary.trajectory.slowSteps} + fling ${summary.trajectory.flingSteps}），终点 (${summary.expectedFinal.x}, ${summary.expectedFinal.y}) = ${summary.expectedFinal.valueC.toFixed(4)}°C（直接读 f32 产物）\n`);

for (const id of scenarioIds) {
  const dir = join(runDir, id);
  const ledgerPath = join(dir, 'ledger.json');
  if (!existsSync(ledgerPath)) { analysis.scenarios[id] = { skipped: true }; continue; }
  const ledger = readJson(ledgerPath);
  const observers = readJson(join(dir, 'observers.json'));
  const metrics = readJson(join(dir, 'metrics-diff.json'));
  const correctness = readJson(join(dir, 'correctness.json'));
  const network = readJson(join(dir, 'network.json'));
  const trace = existsSync(join(dir, 'trace.json')) ? readJson(join(dir, 'trace.json')) : [];
  const scenarioMeta = readJson(join(dir, 'scenario.json'));
  const checksPath = join(dir, 'checks.json');
  const checks = existsSync(checksPath) ? readJson(checksPath) : null;
  const framesAll = existsSync(join(dir, 'frames.json')) ? readJson(join(dir, 'frames.json')) : [];
  // 帧缺口只统计 trajectory-start -> trajectory-end(+500ms 收敛) 窗口，
  // 排除前后截图/回放造成的合成停顿。
  const marks = scenarioMeta.marks || [];
  const mStart = marks.find((m) => m.name === 'trajectory-start')?.t;
  const mEnd = marks.find((m) => m.name === 'trajectory-end')?.t;
  const frames = framesAll.filter((f) => (mStart == null ? true : f.t >= mStart - 8 && f.t <= (mEnd ?? Infinity) + 500));
  const frameDts = frames.map((f) => f.dt).filter((d) => typeof d === 'number' && d > 0 && d < 1000);
  const frameSummary = {
    ...stats(frameDts),
    frames: frames.length,
    windowMs: mStart != null && mEnd != null ? Math.round(mEnd - mStart) : null,
    gapsOver20ms: frameDts.filter((d) => d > 20).length,
    gapsOver33ms: frameDts.filter((d) => d > 33.3).length,
    gapsOver50ms: frameDts.filter((d) => d > 50).length,
  };

  const latency = stats(ledger.map((r) => r.tDone - r.tEvent));
  const toStart = stats(ledger.map((r) => (typeof r.tStart === 'number' ? r.tStart - r.tEvent : null)));
  const tail = ledger.slice(-20);
  const tailWait = stats(tail.map((r) => (typeof r.tStart === 'number' ? r.tStart - r.tEvent : r.tDone - r.tEvent)));
  const tailLatency = stats(tail.map((r) => r.tDone - r.tEvent));
  const phases = {};
  const phaseKeys = ledger[0]?.kind === 'fast-frame'
    ? ['sampleMs', 'drawMs', 'domMs', 'totalMs']
    : ['heatMs', 'gridMs', 'sampleMs', 'fxMs', 'crossMs', 'domMs', 'renderMs', 'totalMs'];
  for (const k of phaseKeys) phases[k] = stats(ledger.map((r) => r[k]));
  const traceAnalysis = analyzeTrace(trace);
  const netStages = networkByStage(network);

  analysis.scenarios[id] = {
    kind: ledger[0]?.kind,
    records: ledger.length,
    inputToDrawDoneMs: latency,
    eventToHandleStartMs: toStart,
    tail20WaitMs: tailWait,
    tail20LatencyMs: tailLatency,
    drainMsAfterLastMove: correctness.drainMsAfterLastMove ?? null,
    phases,
    pageObservers: {
      longtasks: observers.longtasks,
      longtaskSummary: {
        count: observers.longtasks.length,
        totalMs: Math.round(observers.longtasks.reduce((a, e) => a + e.duration, 0) * 100) / 100,
        maxMs: Math.round(Math.max(0, ...observers.longtasks.map((e) => e.duration)) * 100) / 100,
      },
      pointerEventTiming: stats(observers.pointerEvents.map((e) => e.duration)),
    },
    cdpMetricsDelta: metrics.delta,
    frames: frameSummary,
    trace: traceAnalysis,
    networkStages: netStages,
    correctness,
    checks,
    pageErrors: scenarioMeta.pageErrors || [],
    bridgeErrors: scenarioMeta.pageBridgeErrors || [],
  };

  md.push(`## 场景 \`${id}\`（${ledger[0]?.kind}，台账 ${ledger.length} 条）\n`);
  md.push(`- 正确性：${correctness.pass ? 'PASS' : 'FAIL'}，终点坐标 (${correctness.actual?.x},${correctness.actual?.y})，数值误差 ${correctness.valueAbsError}`);
  md.push(`- 鼠标事件时间戳 → 主线程绘制完成：avg ${ms(latency.avg)} / p50 ${ms(latency.p50)} / p95 ${ms(latency.p95)} / p99 ${ms(latency.p99)} / max ${ms(latency.max)}`);
  md.push(`- 事件时间戳 → 处理开始（含排队/rAF 等待）：avg ${ms(toStart.avg)} / p95 ${ms(toStart.p95)} / max ${ms(toStart.max)}；轨迹末尾 20 条：等待 p95 ${ms(tailWait.p95)} / max ${ms(tailWait.max)}，端到端 p95 ${ms(tailLatency.p95)} / max ${ms(tailLatency.max)}`);
  md.push(`- 最后一点注入后页面状态收敛（Node 轮询）：${ms(correctness.drainMsAfterLastMove)}`);
  md.push(`- 页面 LongTask（轨迹窗口）：${analysis.scenarios[id].pageObservers.longtaskSummary.count} 个，合计 ${analysis.scenarios[id].pageObservers.longtaskSummary.totalMs} ms，最大 ${analysis.scenarios[id].pageObservers.longtaskSummary.maxMs} ms`);
  md.push(`- 帧间隔 rAF（轨迹窗口 ${frameSummary.windowMs ?? '?'}ms，${frameSummary.frames} 帧）：avg ${ms(frameSummary.avg)} / p50 ${ms(frameSummary.p50)} / p95 ${ms(frameSummary.p95)} / max ${ms(frameSummary.max)}；>20ms 缺口 ${frameSummary.gapsOver20ms} 个，>33ms ${frameSummary.gapsOver33ms} 个，>50ms ${frameSummary.gapsOver50ms} 个`);
  md.push(`- CDP 指标增量：Task ${metrics.delta.TaskDuration}s · Script ${metrics.delta.ScriptDuration}s · Layout ${metrics.delta.LayoutDuration}s · RecalcStyle ${metrics.delta.RecalcStyleDuration}s；trace Paint 切片 ${traceAnalysis.paint.n || 0} 个 / 合计 ${traceAnalysis.paint.sum ?? 0}ms / p95 ${ms(traceAnalysis.paint.p95)}`);
  if (traceAnalysis.pointerMoveDispatch?.n) {
    md.push(`- Trace pointermove EventDispatch：${traceAnalysis.pointerMoveDispatch.n} 次，avg ${ms(traceAnalysis.pointerMoveDispatch.avg)} / p95 ${ms(traceAnalysis.pointerMoveDispatch.p95)} / max ${ms(traceAnalysis.pointerMoveDispatch.max)}`);
  }
  md.push('');
  md.push('| 阶段计时（每条处理） | avg | p50 | p95 | max | 合计 |');
  md.push('| --- | --- | --- | --- | --- | --- |');
  for (const k of phaseKeys) {
    const s = phases[k];
    md.push(`| ${k} | ${ms(s.avg)} | ${ms(s.p50)} | ${ms(s.p95)} | ${ms(s.max)} | ${ms(s.sum)} |`);
  }
  md.push('');
  md.push('网络阶段：');
  for (const [st, info] of Object.entries(netStages)) {
    md.push(`- **${st}**：${info.count} 请求，${info.totalBytes} B`);
    for (const r of info.requests) {
      md.push(`  - \`${r.path}\` ${r.type || ''} ${r.status ?? ''} ${r.bytes ?? ''}B ${r.durationMs != null ? r.durationMs + 'ms' : ''}${r.failed ? ' FAILED:' + r.failed : ''}`);
    }
  }
  md.push('');
  if (checks) {
    md.push('断言：');
    for (const c of checks) md.push(`- ${c.pass ? '✅' : '❌'} ${c.name}`);
    md.push('');
  }
}

writeFileSync(join(runDir, 'analysis.json'), JSON.stringify(analysis, null, 2));
writeFileSync(join(runDir, 'analysis.md'), md.join('\n'));
console.log(md.join('\n'));

// 精选证据归档到 docs/evidence/<runId>/
const evidenceDir = join(ROOT, 'docs', 'evidence', runId);
mkdirSync(evidenceDir, { recursive: true });
for (const id of scenarioIds) {
  const src = join(runDir, id);
  if (!existsSync(src)) continue;
  const dst = join(evidenceDir, id);
  mkdirSync(dst, { recursive: true });
  for (const f of ['analysis.json', 'scenario.json', 'network.json', 'correctness.json', 'checks.json', 'race-state.json', 'metrics-diff.json', 'observers.json', 'frames.json']) {
    const p = join(src, f);
    if (existsSync(p)) cpSync(p, join(dst, f));
  }
  const shots = join(src, 'shots');
  if (existsSync(shots)) cpSync(shots, join(dst, 'shots'), { recursive: true });
}
writeFileSync(join(evidenceDir, 'analysis.md'), readFileSync(join(runDir, 'analysis.md')));
writeFileSync(join(evidenceDir, 'index.json'), readFileSync(join(runDir, 'index.json')));
console.log(`\n[analyze] evidence copied to docs/evidence/${runId}`);
