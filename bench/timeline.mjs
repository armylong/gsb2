// 把某个场景的台账事件、bench 标记、rAF 帧缺口对齐到 performance 时间轴，
// 输出甩动段逐事件时间线与大帧缺口，作为“鼠标 -> 绘制”的细粒度证据。
// 用法：node bench/timeline.mjs [runId] [scenarioId]
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const resultsRoot = join(ROOT, 'bench', 'results');
const runId = process.argv[2] || readFileSync(join(resultsRoot, 'LATEST'), 'utf8').trim();
const sc = process.argv[3] || 'legacy';
const dir = join(resultsRoot, runId, sc);
const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
const frames = JSON.parse(readFileSync(join(dir, 'frames.json'), 'utf8'));
const meta = JSON.parse(readFileSync(join(dir, 'scenario.json'), 'utf8'));

const tStartMark = meta.marks?.find((m) => m.name === 'trajectory-start')?.t;
const tEndMark = meta.marks?.find((m) => m.name === 'trajectory-end')?.t;
console.log(`run=${runId} scenario=${sc} kind=${ledger[0]?.kind}`);
console.log(`marks: trajectory-start t=${tStartMark?.toFixed(1)}  end t=${tEndMark?.toFixed(1)}  span=${tEndMark && tStartMark ? (tEndMark - tStartMark).toFixed(1) : '?'}ms`);

// 大帧缺口（>25ms）及其相对轨迹起点的位置
const bigGaps = frames.filter((f) => f.dt > 25).map((f) => ({
  t: f.t, dt: f.dt, relToStart: tStartMark ? +(f.t - tStartMark).toFixed(1) : null,
}));
console.log('\nframe gaps >25ms:', JSON.stringify(bigGaps, null, 1));

// 台账按处理顺序与轨迹步骤一一对应（legacy 每事件一条；fast 可能合并）。
// 打印最后 45 条（覆盖甩动段）的时间关系。
console.log('\nidx  coord        tEvent(rel)  gapEvt  waitStart  work   doneLat  tDone(rel)');
const base = tStartMark ?? ledger[0].tEvent;
const tail = ledger.slice(-45);
const offset = ledger.length - tail.length;
let prevEvent = null;
for (const [j, r] of tail.entries()) {
  const i = offset + j;
  const relEvt = r.tEvent - base;
  const gapEvt = prevEvent != null ? (r.tEvent - prevEvent).toFixed(1) : '-';
  prevEvent = r.tEvent;
  const waitStart = typeof r.tStart === 'number' ? (r.tStart - r.tEvent).toFixed(1) : '-';
  const doneLat = (r.tDone - r.tEvent).toFixed(1);
  const relDone = r.tDone - base;
  console.log(
    String(i).padStart(3),
    `(${String(r.ix).padStart(4)},${String(r.iy).padStart(4)})`,
    String(relEvt.toFixed(1)).padStart(10),
    String(gapEvt).padStart(7),
    String(waitStart).padStart(9),
    String(r.totalMs.toFixed(1)).padStart(6),
    String(doneLat).padStart(8),
    String(relDone.toFixed(1)).padStart(10),
  );
}

// 汇总：甩动段（最后 43 条左右）事件时间跨度 vs 处理完成跨度
const flingish = ledger.slice(-43);
if (flingish.length > 1) {
  const evtSpan = flingish.at(-1).tEvent - flingish[0].tEvent;
  const workSum = flingish.reduce((a, r) => a + r.totalMs, 0);
  const maxDoneLat = Math.max(...flingish.map((r) => r.tDone - r.tEvent));
  console.log(`\nlast-${flingish.length} records: event injection span=${evtSpan.toFixed(1)}ms, sum work=${workSum.toFixed(1)}ms, max event->done=${maxDoneLat.toFixed(1)}ms`);
}
