#!/usr/bin/env node
/**
 * Measure both production entries under a fixed slow network on two paths.
 *
 *   browse : open the page and stay put
 *   click  : open the page, then open the high-resolution detail as soon as the
 *            key figure is on screen
 *
 * Real Chrome (headless, local origin), driven through the DevTools Protocol.
 * For each run we capture:
 *   - Network.* events: request URLs, timings, encoded bytes, cache state
 *   - Chrome trace events: ResourceSendRequest priority and timing,
 *     ResourceReceiveResponse, ResourceFinish, largest-image paint
 *   - Page-side timeline: Resource Timing, Paint Timing, Element Timing
 *     (collected by a PerformanceObserver installed before the document loads)
 *   - Screenshots of the first screen and the opened detail
 *
 * Output: records/<entry>-<path>-<preset>.json and records/index.json
 *
 * Usage:
 *   node harness/run.mjs                      # both entries, both paths, all presets
 *   node harness/run.mjs --preset slow-a
 *   node harness/run.mjs --entry priority --path click
 *   node harness/run.mjs --portless           # use an already running server
 *   node harness/run.mjs --base http://127.0.0.1:9000 --portless
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { launchChrome, createPage } from '../tools/lib/cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const RECORDS = path.join(ROOT, 'records');
const CONFIG = JSON.parse(await fs.readFile(path.join(ROOT, 'config', 'networks.json'), 'utf8'));

function parseArgs(argv) {
  const out = { preset: null, entry: null, path: null, portless: false, base: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--portless') out.portless = true;
    else if (a === '--preset') out.preset = argv[++i];
    else if (a === '--entry') out.entry = argv[++i];
    else if (a === '--path') out.path = argv[++i];
    else if (a === '--base') out.base = argv[++i];
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));

const TRACE_CATEGORIES = [
  'devtools.timeline',
  'loading',
  'blink',
  'blink.parser',
  'blink.resource',
  'disabled-by-default-devtools.timeline',
  'toplevel',
];

/** Installed before any document script runs: keeps Element/Paint entries. */
const OBSERVER_SOURCE = `
(() => {
  window.__observed = { element: [], paint: [], mark: [] };
  try {
    const po = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.entryType === 'element') {
          window.__observed.element.push({
            name: entry.name, identifier: entry.identifier, startTime: entry.startTime,
            renderTime: entry.renderTime, loadTime: entry.loadTime, url: entry.url
          });
        } else if (entry.entryType === 'paint') {
          window.__observed.paint.push({ name: entry.name, startTime: entry.startTime });
        } else if (entry.entryType === 'mark') {
          window.__observed.mark.push({ name: entry.name, startTime: entry.startTime });
        }
      }
    });
    po.observe({ type: 'element', buffered: true });
    po.observe({ type: 'paint', buffered: true });
    po.observe({ type: 'mark', buffered: true });
  } catch (e) {}
})();
`;

async function ensureServer() {
  const healthUrl = (args.base ? args.base.replace(/\/$/, '') : 'http://127.0.0.1:8787') + '/healthz';
  const baseUrl = args.base ? args.base.replace(/\/$/, '') : 'http://127.0.0.1:8787';
  const probe = async () => {
    const r = await fetch(healthUrl).catch(() => null);
    return r && r.ok ? r : null;
  };
  if (await probe()) return { base: baseUrl, child: null };
  if (args.portless) throw new Error('--portless given but nothing is listening on 127.0.0.1:8787');

  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'serve.mjs'), '--port', '8787'], {
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (await probe()) return { base: baseUrl, child };
    await sleep(150);
  }
  child.kill('SIGKILL');
  throw new Error('server did not start on 127.0.0.1:8787');
}

class Recorder {
  constructor(cdp) {
    this.cdp = cdp;
    this.trace = [];
    this.net = [];
    this.off = cdp.onMessage((msg) => {
      if (msg.method === 'Tracing.dataCollected') this.trace.push(...msg.params.value);
      else if (msg.method && msg.method.startsWith('Network.')) this.net.push({ method: msg.method, params: msg.params });
    });
  }

  async start() {
    await this.cdp.send('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: { includedCategories: TRACE_CATEGORIES, excludedCategories: ['.*'] },
    });
  }

  async stop() {
    const done = this.cdp.waitEvent('Tracing.tracingComplete', 30000);
    await this.cdp.send('Tracing.end');
    await done;
    this.off();
    return { trace: this.trace, net: this.net };
  }
}

async function evalJson(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (!r.result) throw new Error('evaluate returned nothing');
  const v = r.result.value;
  if (typeof v === 'string') {
    try { return JSON.parse(v); } catch { return v; }
  }
  return v;
}

function summarizeNet(netEvents) {
  const byId = new Map();
  for (const ev of netEvents) {
    const id = ev.params.requestId;
    if (!id) continue;
    if (!byId.has(id)) byId.set(id, { id, url: null, type: null, events: [] });
    const rec = byId.get(id);
    if (ev.method === 'Network.requestWillBeSent') {
      rec.url = ev.params.request.url;
      rec.type = ev.params.type;
      rec.initiator = ev.params.initiator ? ev.params.initiator.type : null;
    }
    rec.events.push({ method: ev.method, params: ev.params });
  }
  const out = [];
  for (const rec of byId.values()) {
    const req = rec.events.find((e) => e.method === 'Network.requestWillBeSent');
    if (!req) continue;
    const resp = rec.events.find((e) => e.method === 'Network.responseReceived');
    const fin = rec.events.find((e) => e.method === 'Network.loadingFinished');
    const failed = rec.events.find((e) => e.method === 'Network.loadingFailed');
    out.push({
      url: rec.url,
      type: rec.type,
      initiator: rec.initiator,
      requestId: rec.id,
      timestampRequest: req.params.timestamp ?? null,
      status: resp ? resp.params.response.status : null,
      mimeType: resp ? resp.params.response.mimeType : null,
      encodedDataLength: fin ? fin.params.encodedDataLength : null,
      fromCache: resp
        ? Boolean(resp.params.response.fromDiskCache || resp.params.response.fromPrefetchCache)
        : false,
      failed: failed ? failed.params.errorText : null,
    });
  }
  return out;
}

function summarizeTrace(traceEvents) {
  const requests = [];
  const paints = [];
  for (const ev of traceEvents) {
    if (ev.name === 'ResourceSendRequest') {
      const d = ev.args?.data || {};
      requests.push({ ts: ev.ts, url: d.url, priority: d.priority, requestId: d.requestId });
    } else if (ev.name === 'ResourceChangePriority') {
      const d = ev.args?.data || {};
      requests.push({ ts: ev.ts, url: null, priority: d.priority, requestId: d.requestId, change: true });
    } else if (
      ev.name === 'LargestImagePaint::Candidate' ||
      ev.name === 'LargestContentfulPaint::Candidate'
    ) {
      const d = ev.args?.data || {};
      paints.push({ kind: ev.name, ts: ev.ts, size: d.size ?? null, url: d.imageUrl || d.url || null });
    }
  }
  return { requests, paints };
}

function kindOf(urlPathValue) {
  if (urlPathValue.endsWith('/')) return 'document';
  if (/\.css$/.test(urlPathValue)) return 'css';
  if (/\.js$/.test(urlPathValue)) return 'script';
  if (/\.json$/.test(urlPathValue)) return 'data';
  if (/hero-poster/.test(urlPathValue)) return 'hero-poster';
  if (/hero-hires/.test(urlPathValue)) return 'hero-hires';
  if (/support-/.test(urlPathValue)) return 'thumbnail';
  if (/favicon/.test(urlPathValue)) return 'favicon';
  return 'other';
}

function urlPath(u) {
  try { return new URL(u).pathname; } catch { return u; }
}

function fmtMs(n) {
  return n == null || Number.isNaN(n) ? '—' : `${Math.round(n)} ms`;
}
function fmtKB(n) {
  return n == null ? '—' : `${(n / 1024).toFixed(1)} KB`;
}

async function screenshot(cdp, file) {
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, Buffer.from(shot.data, 'base64'));
  return file;
}

async function runOne({ base, preset, entry, pathName }) {
  const chrome = await launchChrome();
  const { cdp } = await createPage(chrome.base);
  const recorder = new Recorder(cdp);
  let traceAndNet = { trace: [], net: [] };
  let beforeClick = null;
  let afterClick = null;
  let shots = {};
  const completion = {};

  try {
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280, height: 900, deviceScaleFactor: 1, mobile: false,
    });
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: preset.latencyMs,
      downloadThroughput: (preset.downloadKbps * 1024) / 8,
      uploadThroughput: (preset.uploadKbps * 1024) / 8,
      connectionType: 'cellular3g',
    });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: OBSERVER_SOURCE });

    const navStart = performance.now();
    await recorder.start();
    await cdp.send('Page.navigate', { url: `${base}/${entry}/` });

    // Wait until the page has fully loaded (ReadyState complete); the browse
    // path is judged on that state, the click path adds a short human beat
    // before opening the detail.
    const loadDeadline = Date.now() + 45000;
    let loadMs = null;
    while (Date.now() < loadDeadline) {
      const done = await evalJson(cdp, `document.readyState === 'complete'`);
      if (done) {
        loadMs = performance.now() - navStart;
        break;
      }
      await sleep(100);
    }
    await sleep(400);

    beforeClick = await pageSnapshot(cdp);
    beforeClick.nav.pageLoadMs = loadMs;
    await screenshot(cdp, path.join(RECORDS, 'shots', `${entry}-${pathName}-${preset.id}-first.png`)).then(
      (f) => { shots.first = f; },
    );

    if (pathName === 'click') {
      await sleep(CONFIG.clickDelayMs);
      const rect = await evalJson(
        cdp,
        `(() => { const b = document.getElementById('open-detail'); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
      );
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mousePressed', x: Math.round(rect.x), y: Math.round(rect.y), button: 'left', clickCount: 1,
      });
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased', x: Math.round(rect.x), y: Math.round(rect.y), button: 'left', clickCount: 1,
      });
      // Wait until the plate has actually painted in the viewer.
      const deadline = Date.now() + 60000;
      while (Date.now() < deadline) {
        const state = await evalJson(cdp, `document.getElementById('detail-stage').dataset.state`);
        if (state === 'ready' || state === 'error') break;
        await sleep(200);
      }
      await sleep(800);
      await screenshot(cdp, path.join(RECORDS, 'shots', `${entry}-${pathName}-${preset.id}-click.png`)).then(
        (f) => { shots.click = f; },
      );
      const detailState = await evalJson(cdp, `(() => {
        const stage = document.getElementById('detail-stage');
        const img = document.getElementById('detail-image');
        return {
          stage: stage ? stage.dataset.state : null,
          imageComplete: Boolean(img && img.complete && img.naturalWidth > 0),
          imageWidth: img ? img.naturalWidth : 0,
          layerVisible: !document.getElementById('detail-layer').hidden
        };
      })()`);
      completion.detail = detailState;
    }
    afterClick = await pageSnapshot(cdp);
    afterClick.nav.pageLoadMs = loadMs;
    completion.document = {
      readyState: await evalJson(cdp, `document.readyState`),
      loadMs,
    };
  } finally {
    traceAndNet = await recorder.stop().catch(() => ({ trace: [], net: [] }));
    await chrome.close();
  }

  const netSummary = summarizeNet(traceAndNet.net);
  const traceSummary = summarizeTrace(traceAndNet.trace);
  const clickPageAt = pathName === 'click' && afterClick.guide && Number.isFinite(afterClick.guide.detailOpenedAt)
    ? afterClick.guide.detailOpenedAt
    : null;
  const splitAt = clickPageAt != null
    ? clickPageAt
    : Number.isFinite(afterClick.nav.loadEvent) ? afterClick.nav.loadEvent : null;

  const requests = mergeRequests(netSummary, traceSummary, afterClick, splitAt);
  const phases = splitPhases(requests, splitAt);
  const record = {
    meta: {
      entry,
      path: pathName,
      preset: preset.id,
      presetLabel: preset.label,
      presetDetail: preset.detail,
      measuredAt: new Date().toISOString(),
      chromeVersion: chrome.version,
      url: `${entry}/`,
      cacheDisabled: true,
      clickDelayMs: pathName === 'click' ? CONFIG.clickDelayMs : null,
      screenshots: shots,
    },
    clickAtPageMs: clickPageAt,
    completion,
    page: {
      beforeClick: stripObserved(beforeClick),
      afterClick: stripObserved(afterClick),
    },
    phases,
    requests,
    trace: {
      sendRequests: traceSummary.requests.filter((r) => !r.change),
      paints: traceSummary.paints,
    },
  };

  // Delete bulky raw internals from the saved record unless asked for.
  if (process.env.SAVE_RAW_TRACE === '1') {
    record.rawTrace = traceAndNet.trace;
    record.rawNet = netSummary;
  }
  return record;
}

function stripObserved(snapshot) {
  return {
    timeOrigin: snapshot.timeOrigin,
    nav: snapshot.nav,
    performance: snapshot.performance,
    observed: snapshot.observed,
    covers: snapshot.covers,
  };
}

async function pageSnapshot(cdp) {
  const expr = `(() => {
    const nav = performance.getEntriesByType('navigation')[0] || {};
    const res = performance.getEntriesByType('resource').map((e) => ({
      name: e.name, initiatorType: e.initiatorType,
      startTime: e.startTime, fetchStart: e.fetchStart,
      requestStart: e.requestStart, responseStart: e.responseStart,
      responseEnd: e.responseEnd, duration: e.duration,
      transferSize: e.transferSize, encodedBodySize: e.encodedBodySize,
      decodedBodySize: e.decodedBodySize, nextHopProtocol: e.nextHopProtocol,
      renderBlockingStatus: e.renderBlockingStatus || null
    }));
    const paint = performance.getEntriesByType('paint').map((e) => ({ name: e.name, startTime: e.startTime }));
    let covers = null;
    try {
      const img = document.getElementById('hero-poster');
      const b = document.getElementById('open-detail');
      const ir = img.getBoundingClientRect();
      const br = b.getBoundingClientRect();
      let rect = null;
      try {
        const p = window.__guide && window.__guide.plateRect;
        rect = p || null;
      } catch (e) {}
      covers = {
        hero: { x: ir.x, y: ir.y, w: ir.width, h: ir.height },
        button: { x: br.x, y: br.y, w: br.width, h: br.height },
        plateRect: rect
      };
    } catch (e) {}
    return JSON.stringify({
      timeOrigin: performance.timeOrigin,
      nav: {
        domContentLoaded: nav.domContentLoadedEventEnd,
        loadEvent: nav.loadEventEnd,
        responseStart: nav.responseStart,
        responseEnd: nav.responseEnd,
        type: nav.type
      },
      performance: {
        firstPaint: paint.find((p) => p.name === 'first-paint') || null,
        firstContentfulPaint: paint.find((p) => p.name === 'first-contentful-paint') || null,
        lcp: performance.getEntriesByType('largest-contentful-paint').slice(-1)[0] || null
      },
      observed: window.__observed || { element: [], paint: [], mark: [] },
      guide: window.__guide || {},
      resources: res,
      covers
    });
  })()`;
  return evalJson(cdp, expr);
}

function mergeRequests(netSummary, traceSummary, snapshot, clickPageAt) {
  const rtByName = new Map();
  for (const r of snapshot.resources) rtByName.set(r.name, r);

  // Trace request start times are relative to the trace's own monotonic clock,
  // while page resource timings are relative to timeOrigin. Align them per URL
  // by matching the first occurrence of each URL.
  const traceByUrl = new Map();
  for (const t of traceSummary.requests.filter((r) => !r.change)) {
    if (!t.url) continue;
    if (!traceByUrl.has(t.url)) traceByUrl.set(t.url, []);
    traceByUrl.get(t.url).push(t);
  }

  const merged = [];
  for (const rec of netSummary) {
    const pathName = urlPath(rec.url || '');
    if (pathName.endsWith('/favicon.ico') || pathName === '/favicon.ico') continue;
    const candidates = traceByUrl.get(rec.url) || [];
    // Prefer the earliest unclaimed trace entry for this URL.
    const traceReq = candidates.length ? candidates.shift() : null;
    const rt = rtByName.get(rec.url) || null;
    merged.push({
      url: rec.url,
      path: pathName,
      kind: kindOf(pathName),
      type: rec.type,
      initiator: rec.initiator,
      status: rec.status,
      fromCache: rec.fromCache,
      failed: rec.failed,
      priority: traceReq ? traceReq.priority : null,
      traceTs: traceReq ? traceReq.ts : null,
      netTimestamp: rec.timestampRequest,
      netEncodedBytes: rec.encodedDataLength,
      timing: rt
        ? {
            startTime: rt.startTime,
            fetchStart: rt.fetchStart,
            requestStart: rt.requestStart,
            responseStart: rt.responseStart,
            responseEnd: rt.responseEnd,
            duration: rt.duration,
            transferSize: rt.transferSize,
            encodedBodySize: rt.encodedBodySize,
            decodedBodySize: rt.decodedBodySize,
            initiatorType: rt.initiatorType,
            renderBlockingStatus: rt.renderBlockingStatus,
          }
        : null,
    });
  }
  // Sort by discovery/start time; entries without Resource Timing sort last.
  merged.sort((a, b) => {
    const as = a.timing ? a.timing.startTime : a.netTimestamp ?? 1e9;
    const bs = b.timing ? b.timing.startTime : b.netTimestamp ?? 1e9;
    return as - bs;
  });
  return merged;
}

function splitPhases(requests, splitAt) {
  const firstScreen = [];
  const clickPhase = [];
  for (const r of requests) {
    if (!r.timing) {
      // Document has no Resource Timing entry; always belongs to first screen.
      firstScreen.push(r.path);
      continue;
    }
    if (splitAt != null && r.timing.startTime >= splitAt) clickPhase.push(r.path);
    else firstScreen.push(r.path);
  }
  const sum = (list) => list.reduce((acc, p) => {
    const hit = requests.find((r) => r.path === p);
    return acc + ((hit && hit.timing && hit.timing.encodedBodySize) || 0);
  }, 0);
  return {
    splitAtPageMs: splitAt,
    firstScreen: {
      requests: firstScreen,
      count: firstScreen.length,
      encodedBytes: sum(firstScreen),
    },
    clickPhase: {
      requests: clickPhase,
      count: clickPhase.length,
      encodedBytes: sum(clickPhase),
    },
  };
}

async function main() {
  const server = await ensureServer();
  const presets = args.preset ? CONFIG.presets.filter((p) => p.id === args.preset) : CONFIG.presets;
  const entries = args.entry ? [args.entry] : CONFIG.entries;
  const paths = args.path ? [args.path] : CONFIG.paths;
  if (!presets.length) throw new Error(`unknown preset ${args.preset}`);

  await fs.mkdir(RECORDS, { recursive: true });
  const index = [];
  for (const preset of presets) {
    for (const entry of entries) {
      for (const pathName of paths) {
        const label = `${entry}-${pathName}-${preset.id}`;
        process.stdout.write(`run ${label} ... `);
        try {
          const record = await runOne({ base: server.base, preset, entry, pathName });
          await fs.writeFile(path.join(RECORDS, `${label}.json`), JSON.stringify(record, null, 1));
          const hero = record.requests.find((r) => r.kind === 'hero-poster');
          const hires = record.requests.find((r) => r.kind === 'hero-hires');
          const s = {
            label,
            entry,
            path: pathName,
            preset: preset.id,
            heroDiscoveredMs: hero && hero.timing ? hero.timing.startTime : null,
            heroRequestStartMs: hero && hero.timing ? hero.timing.requestStart : null,
            heroResponseEndMs: hero && hero.timing ? hero.timing.responseEnd : null,
            hiresRequestStartMs: hires && hires.timing ? hires.timing.requestStart : null,
            hiresResponseEndMs: hires && hires.timing ? hires.timing.responseEnd : null,
            clickAtPageMs: record.clickAtPageMs,
            firstScreenBytes: record.phases.firstScreen.encodedBytes,
            firstScreenCount: record.phases.firstScreen.count,
            clickBytes: record.phases.clickPhase.encodedBytes,
            clickCount: record.phases.clickPhase.count,
            screenshots: record.meta.screenshots,
          };
          index.push({ ...s, file: `${label}.json` });
          console.log('ok');
        } catch (err) {
          console.log('FAILED');
          console.error(err);
          index.push({ label, error: err.message });
        }
      }
    }
  }
  await fs.writeFile(path.join(RECORDS, 'index.json'), JSON.stringify(index, null, 2));
  if (server.child) server.child.kill('SIGKILL');

  console.log(`\n${index.length} runs -> records/`);
  for (const s of index) {
    if (s.error) {
      console.log(`  ${s.label}: ERROR ${s.error}`);
      continue;
    }
    console.log(
      `  ${s.label.padEnd(26)} hero ${fmtMs(s.heroDiscoveredMs)} -> ${fmtMs(s.heroRequestStartMs)}  ` +
      `hires ${fmtMs(s.hiresRequestStartMs)} -> ${fmtMs(s.hiresResponseEndMs)}  ` +
      `first ${s.firstScreenCount}req/${fmtKB(s.firstScreenBytes)}  ` +
      `click ${s.clickCount}req/${fmtKB(s.clickBytes)}`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
