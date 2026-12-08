import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import path from 'node:path';
import http from 'node:http';
import { launchChrome } from './cdp.mjs';
import { captureList, ENTRIES, VARIANTS } from '../scenario/captures.mjs';

const ROOT = process.cwd();
const BUILDS = path.join(ROOT, 'builds');
const OUT = path.join(ROOT, 'captures');
const PORT = Number(process.env.CAPTURE_PORT || 4188);
const ORIGIN = `http://127.0.0.1:${PORT}`;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

// 每个变体一个静态站点目录，切换变体靠重启服务，避免缓存串台
let currentRoot = null;

function startServer(rootDir) {
  currentRoot = rootDir;
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, ORIGIN);
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/' || rel === '') rel = '/index.html';
      const file = path.join(currentRoot, rel);
      if (!file.startsWith(currentRoot)) {
        res.writeHead(403).end('forbidden');
        return;
      }
      const stat = await fs.stat(file).catch(() => null);
      if (!stat || !stat.isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
        return;
      }
      const raw = await fs.readFile(file);
      const type = MIME[path.extname(file)] || 'application/octet-stream';
      // 与常见 CDN 一致：文本资源按 gzip 传输；捕获到的 encodedDataLength 就是真实的线上字节
      const compressible = /^(text\/|application\/javascript|application\/json|image\/svg)/.test(type);
      const headers = { 'content-type': type, 'cache-control': 'no-store', 'access-control-allow-origin': '*', vary: 'Accept-Encoding' };
      let body = raw;
      if (compressible && /gzip/.test(req.headers['accept-encoding'] || '')) {
        body = zlib.gzipSync(raw, { level: 9 });
        headers['content-encoding'] = 'gzip';
      }
      headers['content-length'] = body.length;
      res.writeHead(200, headers);
      res.end(body);
    } catch (error) {
      res.writeHead(500).end(String(error));
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

function isPortBusy(port) {
  return new Promise((resolve) => {
    const probe = http.createServer();
    probe.once('error', () => resolve(true));
    probe.once('listening', () => probe.close(() => resolve(false)));
    probe.listen(port, '127.0.0.1');
  });
}

function stopServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function openPage(client, url) {
  const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' });
  const attached = await client.send('Target.attachToTarget', { targetId, flatten: true });
  const sessionId = attached.sessionId;
  await client.send('Page.enable', {}, sessionId);
  await client.send('Network.enable', {}, sessionId);
  await client.send('Runtime.enable', {}, sessionId);
  await client.send('Network.setCacheDisabled', { cacheDisabled: true }, sessionId);
  await client.send('Page.setInterceptFileSystemAccess', { enabled: false }, sessionId).catch(() => {});

  const requests = [];
  const byRequestId = new Map();
  const exceptions = [];
  const bodyTasks = [];
  let navTimestamp = 0;
  let finishedAt = 0;
  let pageUrl = '';
  let pageStartWall = Date.now();

  client.onEvent((msg) => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === 'Network.requestWillBeSent') {
      const p = msg.params;
      const record = {
        requestId: p.requestId,
        url: p.request.url,
        method: p.request.method,
        resourceType: p.type,
        initiator: p.initiator?.type || 'other',
        initiatorUrl: p.initiator?.url || null,
        initiatorLine: p.initiator?.stack?.callFrames?.[0]?.lineNumber ?? null,
        initiatorColumn: p.initiator?.stack?.callFrames?.[0]?.columnNumber ?? null,
        redirectFrom: p.redirectResponse ? p.redirectResponse.url : null,
        wallTime: p.wallTime,
        startedTimestamp: p.timestamp,
        isNavigation: p.type === 'Document',
        sequence: requests.length + 1,
      };
      const existing = byRequestId.get(p.requestId);
      if (existing && p.redirectedResponse) existing.redirectedTo = p.request.url;
      if (record.isNavigation && !navTimestamp) navTimestamp = p.timestamp;
      byRequestId.set(p.requestId, record);
      requests.push(record);
    }
    if (msg.method === 'Network.responseReceived') {
      const rec = byRequestId.get(msg.params.requestId);
      if (!rec) return;
      const r = msg.params.response;
      rec.status = r.status;
      rec.mimeType = r.mimeType;
      rec.fromDiskCache = r.fromDiskCache || false;
      rec.fromServiceWorker = r.fromServiceWorker || false;
      rec.protocol = r.protocol;
      rec.headers = r.headers;
    }
    if (msg.method === 'Network.loadingFinished') {
      const rec = byRequestId.get(msg.params.requestId);
      if (!rec) return;
      rec.encodedDataLength = msg.params.encodedDataLength;
      rec.decodedBodyLength = msg.params.decodedBodyLength ?? null;
      rec.finishedTimestamp = msg.params.timestamp;
      finishedAt = Math.max(finishedAt, msg.params.timestamp);
      bodyTasks.push((async () => {
        try {
          const { body, base64Encoded } = await client.send('Network.getResponseBody', { requestId: msg.params.requestId }, sessionId);
          const buf = base64Encoded ? Buffer.from(body, 'base64') : Buffer.from(body, 'utf8');
          rec.bodyBytes = buf.length;
          rec.bodySha256 = crypto.createHash('sha256').update(buf).digest('hex');
        } catch {
          rec.bodyBytes = null;
          rec.bodySha256 = null;
        }
      })());
    }
    if (msg.method === 'Network.loadingFailed') {
      const rec = byRequestId.get(msg.params.requestId);
      if (!rec) return;
      rec.failed = true;
      rec.errorText = msg.params.errorText;
    }
    if (msg.method === 'Page.loadEventFired') {
      if (!finishedAt) finishedAt = msg.params.timestamp;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const details = msg.params.exceptionDetails;
      exceptions.push({
        timestamp: msg.params.timestamp,
        text: details.text,
        url: details.url || details.exception?.description?.match(/http[^\s)]+/)?.[0] || null,
        lineNumber: details.lineNumber ?? null,
        columnNumber: details.columnNumber ?? null,
        description: details.exception?.description || details.text,
      });
    }
  });

  const navigate = await client.send('Page.navigate', { url }, sessionId);
  pageUrl = url;
  if (navigate.loaderId) {}
  pageStartWall = Date.now();
  return { sessionId, targetId, requests, byRequestId, exceptions, bodyTasks, getNavTimestamp: () => navTimestamp, getFinished: () => finishedAt, pageUrl };
}

async function evalIn(client, sessionId, expression, timeoutMs = 5000) {
  const result = await Promise.race([
    client.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: false,
    }, sessionId),
    new Promise((_, reject) => setTimeout(() => reject(new Error('evaluate timeout')), timeoutMs)),
  ]);
  if (result.exceptionDetails) {
    throw Object.assign(new Error(result.exceptionDetails.text || '页内异常'), { exceptionDetails: result.exceptionDetails });
  }
  return result.result?.value;
}

async function waitForReady(client, sessionId, timeouts) {
  const deadline = Date.now() + timeouts.readyMs;
  while (Date.now() < deadline) {
    const state = await evalIn(client, sessionId, `(() => { const s = document.querySelector('#page-state'); return s ? { state: s.dataset.state, atlas: s.dataset.atlas || null, detail: s.dataset.detail || null, error: s.dataset.error || null } : null; })()`).catch(() => null);
    if (state && state.state && state.state !== 'pending') return state;
    await new Promise((r) => setTimeout(r, 120));
  }
  return null;
}

async function clickAndSettle(client, sessionId, step) {
  const clicked = await evalIn(client, sessionId, `(() => { const el = document.querySelector(${JSON.stringify(step.selector)}); if (!el) return { ok: false, reason: 'selector-missing' }; el.click(); return { ok: true }; })()`);
  if (!clicked || !clicked.ok) throw new Error(`点击目标不存在：${step.selector}`);
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const state = await evalIn(client, sessionId, `(() => { const s = document.querySelector('#page-state'); return s ? { state: s.dataset.state, atlas: s.dataset.atlas || null, detail: s.dataset.detail || null, error: s.dataset.error || null } : null; })()`).catch(() => null);
    if (state && state.state === 'broken') return state;
    if (state && step.waitFor && state[step.waitFor.key] === step.waitFor.value) return state;
    await new Promise((r) => setTimeout(r, 120));
  }
  return null;
}

async function readPageState(client, sessionId) {
  return evalIn(client, sessionId, `(() => { const s = document.querySelector('#page-state'); const no = document.querySelector('#app'); return {
    state: s ? s.dataset.state : 'missing',
    atlas: s ? (s.dataset.atlas || null) : null,
    detail: s ? (s.dataset.detail || null) : null,
    error: s ? (s.dataset.error || null) : null,
    title: document.title,
    bodyTextLength: no ? no.innerText.length : 0,
    bodySample: no ? no.innerText.slice(0, 240) : '',
    dangerBanners: no ? [...no.querySelectorAll('.badge.danger')].map((node) => node.textContent) : [],
    atlasRows: no ? no.querySelectorAll('table tbody tr').length : 0,
  }; })()`).catch((error) => ({ state: 'eval-error', error: error.message }));
}

async function settle(client, sessionId, ms = 650) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const state = await evalIn(client, sessionId, `(() => { const s = document.querySelector('#page-state'); return s ? s.dataset.state : 'missing'; })()`).catch(() => 'missing');
    if (state === 'ready' || state === 'broken') return state;
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

let chromeVersion = null;

async function captureOne(client, server, variant, pathSpec) {
  const entry = ENTRIES.find((e) => e.id === pathSpec.entry);
  const url = `${ORIGIN}/${entry.html}`;
  // 每个捕获都换新标签页，确保没有跨捕获的缓存
  const page = await openPage(client, url);
  const state0 = await waitForReady(client, page.sessionId, { readyMs: 6000 });
  await settle(client, page.sessionId, 900);

  const stepLog = [{ index: 0, type: 'load', url, state: state0, atMs: 0 }];
  for (const [index, step] of pathSpec.steps.filter((s) => s.type !== 'load').entries()) {
    const clickedAt = await evalIn(client, page.sessionId, 'performance.now()').catch(() => null);
    const state = await clickAndSettle(client, page.sessionId, step);
    await settle(client, page.sessionId, 900);
    stepLog.push({
      index: index + 1,
      type: step.type,
      selector: step.selector,
      state,
      atMs: clickedAt === null ? null : Math.round(clickedAt),
    });
  }

  await Promise.all(page.bodyTasks).catch(() => {});
  await new Promise((r) => setTimeout(r, 100));

  const shot = await client.send('Page.captureScreenshot', { format: 'jpeg', quality: 82, captureBeyondViewport: false }, page.sessionId).catch(() => null);
  const shotPath = path.join(OUT, `${variant}-${pathSpec.id}.jpg`);
  if (shot && shot.data) await fs.writeFile(shotPath, Buffer.from(shot.data, 'base64'));

  const finalState = await readPageState(client, page.sessionId);
  const navTs = page.getNavTimestamp();
  const navRequest = page.requests.find((r) => r.isNavigation);
  const finished = page.requests
    .filter((r) => r.status !== undefined || r.failed)
    .map((r) => ({
      requestId: r.requestId,
      sequence: r.sequence,
      url: r.url,
      path: r.url.startsWith(ORIGIN) ? r.url.slice(ORIGIN.length) : r.url,
      resourceType: r.resourceType,
      status: r.status ?? null,
      mimeType: r.mimeType ?? null,
      initiator: r.initiator,
      initiatorUrl: r.initiatorUrl ? (r.initiatorUrl.startsWith(ORIGIN) ? r.initiatorUrl.slice(ORIGIN.length) : r.initiatorUrl) : null,
      initiatorLine: r.initiatorLine,
      initiatorColumn: r.initiatorColumn,
      fromDiskCache: !!r.fromDiskCache,
      encodedDataLength: r.encodedDataLength ?? null,
      decodedBodyLength: r.decodedBodyLength ?? null,
      bodyBytes: r.bodyBytes ?? null,
      bodySha256: r.bodySha256 ?? null,
      responseHeaders: r.headers ? Object.fromEntries(Object.entries(r.headers).filter(([k]) => ['content-type', 'content-length', 'cache-control', 'etag'].includes(k.toLowerCase()))) : null,
      startMs: navTs ? Math.round((r.startedTimestamp - navTs) * 1000) : null,
      endMs: r.finishedTimestamp && navTs ? Math.round((r.finishedTimestamp - navTs) * 1000) : null,
      failed: !!r.failed,
      errorText: r.errorText ?? null,
      redirectFrom: r.redirectFrom ?? null,
      startedWall: r.wallTime,
    }));

  await client.send('Target.closeTarget', { targetId: page.targetId }).catch(() => {});

  return {
    id: `${variant}-${pathSpec.id}`,
    variant,
    pathId: pathSpec.id,
    pathLabel: pathSpec.label,
    entryId: pathSpec.entry,
    entryLabel: entry.label,
    entryHtml: entry.html,
    url,
    capturedAt: new Date().toISOString(),
    chrome: chromeVersion,
    navigatedAtWall: navRequest ? navRequest.wallTime : null,
    finishedAtWall: page.getFinished() || null,
    steps: stepLog,
    finalState,
    exceptions: page.exceptions.map((e) => ({
      ...e,
      atMs: navTs ? Math.round((e.timestamp - navTs) * 1000) : null,
    })),
    screenshot: shot && shot.data ? `${variant}-${pathSpec.id}.jpg` : null,
    requests: finished,
  };
}

async function main() {
  await fs.mkdir(OUT, { recursive: true });
  const list = captureList();
  // 端口被上次异常退出占住时先释放
  if (await isPortBusy(PORT)) throw new Error(`端口 ${PORT} 被占用；请先结束占用进程或用 PORT 环境变量换一个端口`);
  const chrome = await launchChrome(9333);
  chromeVersion = chrome.version;
  const results = [];
  try {
    for (const variant of VARIANTS) {
      const server = await startServer(path.join(BUILDS, variant.id, 'site'));
      console.log(`[serve] ${variant.id} -> ${ORIGIN}`);
      await new Promise((r) => setTimeout(r, 200));
      for (const item of list.filter((i) => i.variant === variant.id)) {
        console.log(`[capture] ${item.id}`);
        const record = await captureOne(chrome.client, server, variant.id, item.path);
        results.push(record);
        await fs.writeFile(path.join(OUT, `${record.id}.json`), JSON.stringify(record, null, 2));
      }
      await stopServer(server);
    }
  } finally {
    await chrome.close();
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    chrome: results[0]?.chrome ?? null,
    origin: ORIGIN,
    server: {
      command: `node tools/serve-build.mjs <variant> ${PORT}`,
      note: '捕获时用同一台本地静态服务器；截图完成后可以按此命令复现请求。',
    },
    captures: results.map((r) => ({
      id: r.id,
      variant: r.variant,
      pathId: r.pathId,
      pathLabel: r.pathLabel,
      entryLabel: r.entryLabel,
      url: r.url,
      requestCount: r.requests.length,
      okCount: r.requests.filter((q) => !q.failed).length,
      failedCount: r.requests.filter((q) => q.failed).length,
      statuses: Object.fromEntries([...new Set(r.requests.map((q) => `${q.status ?? 'fail'}`))].map((s) => [s, r.requests.filter((q) => `${q.status ?? 'fail'}` === s).length])),
      pageState: r.finalState.state,
      pageError: r.finalState.error,
      completedAt: r.capturedAt,
    })),
  };
  await fs.writeFile(path.join(OUT, 'index.json'), JSON.stringify(summary, null, 2));
  console.log(`captured ${results.length} runs`);
}

main().catch((error) => { console.error(error); process.exit(1); });
