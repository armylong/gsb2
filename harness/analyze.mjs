#!/usr/bin/env node
/**
 * Turn raw measurement records into the derived facts the drill console shows.
 *
 * For every record we compute:
 *   - the key figure's discovery time (first time any request for it is seen)
 *     vs. when its bytes actually started moving (requestStart)
 *   - the same two times for the high-resolution plate
 *   - which other requests were in flight during the key figure's own window
 *     ("who was it competing with on the pipe")
 *   - per-phase request counts and encoded bytes
 *   - Chrome's own priority lane for each request
 *
 * Output: records/analysis.json
 */

import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const RECORDS = path.join(ROOT, 'records');

const KEY = 'hero-poster';
const HIRES = 'hero-hires';

function inWindow(rec, start, end) {
  if (!rec || !rec.timing) return false;
  return rec.timing.startTime <= end && rec.timing.responseEnd >= start;
}

function overlapSummary(requests, target) {
  if (!target || !target.timing) return { count: 0, items: [] };
  const start = target.timing.startTime;
  const end = target.timing.responseEnd;
  const items = requests
    .filter((r) => r !== target && r.timing && r.kind !== 'document')
    .filter((r) => inWindow(r, start, end))
    .map((r) => ({
      path: r.path,
      kind: r.kind,
      priority: r.priority,
      bytes: r.timing.encodedBodySize || 0,
      startTime: Math.round(r.timing.startTime),
      responseEnd: Math.round(r.timing.responseEnd),
      overlapMs: Math.round(Math.max(0, Math.min(end, r.timing.responseEnd) - Math.max(start, r.timing.startTime))),
    }))
    .sort((a, b) => b.overlapMs - a.overlapMs);
  return {
    windowStart: Math.round(start),
    windowEnd: Math.round(end),
    count: items.length,
    bytes: items.reduce((s, i) => s + i.bytes, 0),
    items,
  };
}


function buildChromeTimeline(sendRequests, requests) {
  if (!sendRequests || !sendRequests.length) return { requests: [] };
  const firstTs = Math.min(...sendRequests.map((r) => r.ts));
  const items = sendRequests
    .map((r) => {
      const pathName = (() => { try { return new URL(r.url).pathname; } catch { return r.url; } })();
      const match = requests.find((req) => req.path === pathName);
      return {
        path: pathName,
        priority: r.priority,
        lane: laneForPriority(r.priority),
        sendAtMs: Math.round((r.ts - firstTs) / 1000),
        resourceTimingStartMs: match && match.timing ? Math.round(match.timing.startTime) : null,
        requestStartMs: match && match.timing ? Math.round(match.timing.requestStart) : null,
        queuedMs: match && match.timing ? Math.round(match.timing.requestStart - match.timing.startTime) : null,
      };
    })
    .sort((a, b) => a.sendAtMs - b.sendAtMs);
  return { requests: items };
}

function laneForPriority(priority) {
  if (priority === 'VeryHigh' || priority === 'High') return 'high';
  if (priority === 'Medium') return 'medium';
  if (priority === 'Low') return 'low';
  if (priority === 'VeryLow') return 'very-low';
  return 'unknown';
}

function laneOf(request) {
  // Chrome's own priority label from the trace, normalised to a lane name.
  const p = request.priority || 'Unknown';
  if (p === 'VeryHigh' || p === 'High') return 'high';
  if (p === 'Medium') return 'medium';
  if (p === 'Low') return 'low';
  if (p === 'VeryLow') return 'very-low';
  return 'unknown';
}

async function fileSha(file) {
  if (!file) return null;
  try {
    const buf = await fs.readFile(file);
    return crypto.createHash('sha256').update(buf).digest('hex');
  } catch {
    return null;
  }
}

async function analyzeRecord(file) {
  const raw = JSON.parse(await fs.readFile(path.join(RECORDS, file), 'utf8'));
  const requests = raw.requests.filter((r) => r.kind !== 'favicon');
  const key = requests.find((r) => r.kind === KEY) || null;
  const hires = requests.find((r) => r.kind === HIRES) || null;
  const doc = raw.page.beforeClick.nav || {};

  const phaseA = raw.phases.firstScreen;
  const phaseB = raw.phases.clickPhase;

  const concurrentWithKey = overlapSummary(requests, key);
  const concurrentWithHires = overlapSummary(requests, hires);

  const lanes = {};
  for (const r of requests) {
    const lane = laneOf(r);
    lanes[lane] = lanes[lane] || { count: 0, bytes: 0, paths: [] };
    lanes[lane].count += 1;
    lanes[lane].bytes += r.timing ? r.timing.encodedBodySize || 0 : 0;
    lanes[lane].paths.push(r.path);
  }

  const ownTiming = (r) => ({
    discoveredMs: r && r.timing ? Math.round(r.timing.startTime) : null,
    requestStartMs: r && r.timing ? Math.round(r.timing.requestStart) : null,
    responseStartMs: r && r.timing ? Math.round(r.timing.responseStart) : null,
    responseEndMs: r && r.timing ? Math.round(r.timing.responseEnd) : null,
    discoveryToStartMs:
      r && r.timing ? Math.round(r.timing.requestStart - r.timing.startTime) : null,
    bytes: r && r.timing ? r.timing.encodedBodySize || 0 : null,
    priority: r ? r.priority : null,
    lane: r ? laneOf(r) : null,
  });

  const paint = raw.page.beforeClick.performance || {};
  const shotHash = await fileSha(raw.meta.screenshots && raw.meta.screenshots.first);

  return {
    label: file.replace(/\.json$/, ''),
    entry: raw.meta.entry,
    pathKind: raw.meta.path,
    preset: raw.meta.preset,
    presetDetail: raw.meta.presetDetail,
    chromeVersion: raw.meta.chromeVersion,
    measuredAt: raw.meta.measuredAt,
    screenshots: raw.meta.screenshots,
    firstScreenShotSha256: shotHash,
    loadEventMs: Math.round(doc.pageLoadMs || doc.loadEvent || 0),
    domContentLoadedMs: Math.round(doc.domContentLoaded || 0),
    firstPaintMs: paint.firstPaint ? Math.round(paint.firstPaint.startTime) : null,
    firstContentfulPaintMs: paint.firstContentfulPaint ? Math.round(paint.firstContentfulPaint.startTime) : null,
    clickAtPageMs: raw.clickAtPageMs == null ? null : Math.round(raw.clickAtPageMs),
    completion: raw.completion || null,
    detailState: raw.completion && raw.completion.detail ? raw.completion.detail : null,
    keyFigure: ownTiming(key),
    hiresPlate: ownTiming(hires),
    concurrentWithKey,
    concurrentWithHires,
    phases: {
      firstScreen: { count: phaseA.count, bytes: phaseA.encodedBytes, requests: phaseA.requests },
      clickPhase: { count: phaseB.count, bytes: phaseB.encodedBytes, requests: phaseB.requests },
      splitAtMs: Math.round(raw.phases.splitAtPageMs || 0),
    },
    lanes,
    chromeTimeline: buildChromeTimeline(raw.trace.sendRequests, requests),
    requests: requests.map((r) => ({
      path: r.path,
      kind: r.kind,
      type: r.type,
      priority: r.priority,
      lane: laneOf(r),
      status: r.status,
      bytes: r.timing ? r.timing.encodedBodySize || 0 : r.netEncodedBytes || 0,
      startTime: r.timing ? Math.round(r.timing.startTime) : null,
      requestStart: r.timing ? Math.round(r.timing.requestStart) : null,
      responseStart: r.timing ? Math.round(r.timing.responseStart) : null,
      responseEnd: r.timing ? Math.round(r.timing.responseEnd) : null,
      blockedMs: r.timing ? Math.round(r.timing.requestStart - r.timing.startTime) : null,
      fromCache: r.fromCache,
    })),
  };
}

async function main() {
  const files = (await fs.readdir(RECORDS)).filter((f) => f.endsWith('.json') && f !== 'index.json' && f !== 'analysis.json');
  if (!files.length) throw new Error('no records found; run harness/run.mjs first');
  const runs = [];
  for (const file of files.sort()) runs.push(await analyzeRecord(file));

  const byKey = {};
  for (const run of runs) byKey[run.label] = run;

  // Pairwise comparison per preset: plan A vs plan B on the same path.
  const comparisons = [];
  const presets = [...new Set(runs.map((r) => r.preset))];
  for (const preset of presets) {
    for (const pathKind of ['browse', 'click']) {
      const a = runs.find((r) => r.entry === 'eager' && r.pathKind === pathKind && r.preset === preset);
      const b = runs.find((r) => r.entry === 'priority' && r.pathKind === pathKind && r.preset === preset);
      if (!a || !b) continue;
      comparisons.push({
        preset,
        path: pathKind,
        eager: a.label,
        priority: b.label,
        keyFigure: {
          discovered: { eager: a.keyFigure.discoveredMs, priority: b.keyFigure.discoveredMs },
          requestStart: { eager: a.keyFigure.requestStartMs, priority: b.keyFigure.requestStartMs },
          responseEnd: { eager: a.keyFigure.responseEndMs, priority: b.keyFigure.responseEndMs },
          discoveryToStartMs: {
            eager: a.keyFigure.discoveryToStartMs,
            priority: b.keyFigure.discoveryToStartMs,
          },
          concurrentRequests: {
            eager: a.concurrentWithKey.count,
            priority: b.concurrentWithKey.count,
          },
        },
        hires: {
          requestStart: { eager: a.hiresPlate.requestStartMs, priority: b.hiresPlate.requestStartMs },
          responseEnd: { eager: a.hiresPlate.responseEndMs, priority: b.hiresPlate.responseEndMs },
          phase: {
            eager: a.hiresPlate.requestStartMs != null && a.clickAtPageMs != null && a.hiresPlate.requestStartMs >= a.clickAtPageMs ? 'click' : 'first',
            priority: b.hiresPlate.requestStartMs != null && b.clickAtPageMs != null && b.hiresPlate.requestStartMs >= b.clickAtPageMs ? 'click' : 'first',
          },
        },
        firstScreen: {
          eager: { count: a.phases.firstScreen.count, bytes: a.phases.firstScreen.bytes },
          priority: { count: b.phases.firstScreen.count, bytes: b.phases.firstScreen.bytes },
        },
        clickPhase: {
          eager: { count: a.phases.clickPhase.count, bytes: a.phases.clickPhase.bytes },
          priority: { count: b.phases.clickPhase.count, bytes: b.phases.clickPhase.bytes },
        },
        loadEventMs: { eager: a.loadEventMs, priority: b.loadEventMs },
        firstScreenPixelIdentical:
          Boolean(a.firstScreenShotSha256) && a.firstScreenShotSha256 === b.firstScreenShotSha256,
        completion: { eager: a.completion, priority: b.completion },
      });
    }
  }

  await fs.writeFile(
    path.join(RECORDS, 'analysis.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), runs, comparisons, byKey }, null, 2),
  );

  console.log(`${runs.length} runs analysed -> records/analysis.json`);
  for (const cmp of comparisons) {
    console.log(
      `  ${cmp.path.padEnd(6)} ${cmp.preset}  key figure start: ` +
      `A ${cmp.keyFigure.requestStart.eager}ms / B ${cmp.keyFigure.requestStart.priority}ms  ` +
      `| first ${cmp.firstScreen.eager.bytes}B vs ${cmp.firstScreen.priority.bytes}B  ` +
      `| click ${cmp.clickPhase.eager.bytes}B vs ${cmp.clickPhase.priority.bytes}B`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
