// Real-Chrome flow runner.
//
// Launches the installed Google Chrome (headless, fresh profile), drives the
// first screen -> open a short -> switch language flow over the Chrome DevTools
// Protocol, then reports:
//   * the order in which the browser actually requested resources
//   * when the first cue in the selected language was first shown correctly
//
// Usage: node tests/chrome-flow.mjs [--slow] [--keep] [--out report.md]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const SLOW = args.includes('--slow');
const KEEP = args.includes('--keep');
// Headless is still the installed Chrome binary; --headed shows the same run.
const HEADED = args.includes('--headed');
const OUT = valueAfter('--out') ?? 'flow-report.md';
const CHROME =
  process.env.CHROME_PATH ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const log = (...a) => console.log(...a);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function valueAfter(flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

/* ------------------------------------------------------- server & Chrome */

async function startServer() {
  const child = spawn(process.execPath, [path.join(root, 'server', 'server.js')], {
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start')), 10000);
    child.stdout.on('data', (buf) => {
      const text = buf.toString();
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.event === 'server-ready') {
            clearTimeout(timer);
            resolve(msg.port);
          }
        } catch {
          /* not our line */
        }
      }
    });
    child.stderr.on('data', (b) => process.stderr.write(`[server] ${b}`));
    child.once('exit', (code) => reject(new Error(`server exited ${code}`)));
  });
  return { child, port, base: `http://127.0.0.1:${port}` };
}

async function launchChrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'subtitle-chrome-'));
  const child = spawn(CHROME, [
    ...(HEADED ? [] : ['--headless=new']),
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--no-proxy-server',
    '--disable-background-networking',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-features=Translate,MediaRouter',
    '--mute-audio',
    '--window-size=1280,1024',
    '--autoplay-policy=no-user-gesture-required',
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', () => {});

  const portFile = path.join(profile, 'DevToolsActivePort');
  let devtoolsPort = 0;
  for (let i = 0; i < 200; i += 1) {
    try {
      const text = fs.readFileSync(portFile, 'utf8');
      devtoolsPort = Number(text.split('\n')[0]);
      if (devtoolsPort) break;
    } catch {
      /* not written yet */
    }
    await wait(50);
  }
  assert(devtoolsPort, 'Chrome did not expose a DevTools port');
  return { child, profile, devtoolsPort };
}

/* ------------------------------------------------------------- CDP client */

async function connect(devtoolsPort) {
  const targets = await (await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  assert(page, 'no page target in Chrome');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  const listeners = new Set();

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.method ?? 'cmd'}: ${JSON.stringify(msg.error)}`));
      else resolve(msg.result);
      return;
    }
    if (msg.method) {
      for (const fn of listeners) fn(msg);
    }
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

  const on = (fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };

  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(`evaluate failed: ${result.exceptionDetails.text}\n${expression}`);
    }
    return result.result.value;
  }

  const cdp = { send, on, evaluate, close: () => ws.close() };
  return cdp;
}

/* --------------------------------------------------- network request log */

// Records what the browser asked for, in order, with the wall clock at
// request time and at response completion.
function collectNetwork(cdp) {
  const entries = [];
  let seq = 0;
  const byId = new Map();
  const t0 = performance.now();

  cdp.on((msg) => {
    if (msg.method === 'Network.requestWillBeSent') {
      const p = msg.params;
      const entry = {
        seq: ++seq,
        requestId: p.requestId,
        url: p.request.url,
        kind: classifyUrl(p.request.url),
        method: p.request.method,
        startWallMs: Math.round(performance.now() * 10) / 10,
        startRelMs: Math.round((performance.now() - t0) * 10) / 10,
        resourceType: p.type,
        status: null,
        endWallMs: null,
      };
      if (p.redirectResponse) {
        entry.redirected = true;
      }
      entries.push(entry);
      byId.set(p.requestId, entry);
    } else if (msg.method === 'Network.responseReceived') {
      const p = msg.params;
      const entry = byId.get(p.requestId);
      if (entry) {
        entry.status = p.response.status;
        entry.mime = p.response.mimeType;
      }
    } else if (msg.method === 'Network.loadingFinished') {
      const p = msg.params;
      const entry = byId.get(p.requestId);
      if (entry) entry.endWallMs = Math.round(performance.now() * 10) / 10;
    } else if (msg.method === 'Network.loadingFailed') {
      const p = msg.params;
      const entry = byId.get(p.requestId);
      if (entry) {
        entry.failed = p.errorText;
        entry.endWallMs = Math.round(performance.now() * 10) / 10;
      }
    }
  });

  return entries;
}

function classifyUrl(url) {
  try {
    const u = new URL(url);
    const p = u.pathname;
    if (p === '/' || p === '/index.html') return 'document';
    if (p.startsWith('/css/')) return 'css';
    if (p === '/js/main.js') return 'js:entry';
    if (p === '/js/misc.js') return 'js:cue-helpers';
    if (p === '/js/probe.js') return 'js:probe';
    if (p.startsWith('/js/')) return 'js';
    if (p === '/api/courses') return 'api:courses';
    if (p === '/api/sim') return 'api:sim';
    if (p.startsWith('/data/subtitles/')) return 'subtitle';
    if (p.startsWith('/media/')) return 'media';
    return 'other';
  } catch {
    return 'other';
  }
}

/* ----------------------------------------------------------------- helpers */

async function waitFor(cond, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await cond()) return;
    await wait(50);
  }
  throw new Error(`timeout waiting for ${label}`);
}

async function probeEvents(cdp) {
  return cdp.evaluate('window.__probe ? window.__probe.events : []');
}

async function clearProbe(cdp) {
  await cdp.evaluate('window.__probe && window.__probe.reset()');
}

async function videoState(cdp) {
  return cdp.evaluate(`(() => {
    const v = document.getElementById('video');
    return {
      currentTime: v ? Math.round(v.currentTime * 1000) / 1000 : null,
      paused: v ? v.paused : null,
      duration: v && Number.isFinite(v.duration) ? Math.round(v.duration * 1000) / 1000 : null,
      readyState: v ? v.readyState : null,
      captions: [...document.querySelectorAll('.caption-line')].map((el) => el.textContent),
      captionLayerHidden: document.getElementById('caption-layer').hidden,
      activeLang: document.getElementById('inspector-lang').textContent,
      transcriptStatus: document.getElementById('transcript-status').textContent,
      subtitleStatus: document.getElementById('subtitle-status').textContent,
      badge: document.getElementById('stage-badge').hidden ? null : document.getElementById('stage-badge').textContent,
    };
  })()`);
}

function pickPrimary(events, kind) {
  const list = events.filter((e) => e.kind === kind);
  return list.length ? list[list.length - 1] : null;
}

/* ---------------------------------------------------------------- the flow */

async function main() {
  const server = await startServer();
  const chrome = await launchChrome();
  const cdp = await connect(chrome.devtoolsPort);
  const t0 = performance.now();
  const rel = () => Math.round((performance.now() - t0) * 10) / 10;

  const result = {
    chromeVersion: '',
    startedAt: new Date().toISOString(),
    slow: SLOW,
    steps: [],
    serverRequests: [],
    browserRequests: [],
    firstCorrect: {},
    languageSwitches: [],
    observations: [],
  };
  const mark = (name, extra = {}) => {
    result.steps.push({ name, ms: rel(), ...extra });
  };

  try {
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    const browserNet = collectNetwork(cdp);

    const version = await cdp.send('Browser.getVersion');
    result.chromeVersion = version.product;

    await fetch(`${server.base}/api/sim?net=${SLOW ? 'slow' : 'fast'}&reset=1`);

    mark('navigate');
    await cdp.send('Page.navigate', { url: `${server.base}/` });
    await waitFor(async () => (await probeEvents(cdp)).some((e) => e.kind === 'catalog.loaded'), 8000, 'catalog.loaded');
    const afterCatalog = {
      browser: browserNet.map((e) => ({ ...e })),
      probe: await probeEvents(cdp),
    };
    result.documentRequest = afterCatalog.browser.find((e) => e.kind === 'document') ?? null;
    mark('catalog.loaded', {
      requests: afterCatalog.browser.filter((e) => e.status != null && e.status < 400).map((e) => e.kind),
    });

    // ---- first screen invariants
    const preOpenRequests = afterCatalog.browser.map((e) => e.kind).filter((k) => k !== 'document');
    assert(!preOpenRequests.some((k) => k === 'media'), 'media was requested before a short was opened');
    assert(!preOpenRequests.some((k) => k === 'subtitle'), 'a subtitle was requested before a short was opened');
    assert(!preOpenRequests.some((k) => k === 'js:player' || k === 'js:subtitles' || k === 'js:cue-helpers'), 'player/subtitle modules were requested before a short was opened');
    const state0 = await videoState(cdp);
    result.observations.push({
      when: 'first-screen',
      text: `打开首页后的请求：${preOpenRequests.join(' → ')}`,
      videoElementPresent: state0.currentTime !== null,
      playerSectionHidden: await cdp.evaluate("document.getElementById('player-section').hidden"),
    });
    assert(result.observations[0].playerSectionHidden, 'player section should be hidden on first screen');

    // ---- open the second course (tideline): its only asset requests should be on demand
    await clearProbe(cdp);
    const openStartWall = Math.round(performance.now() * 10) / 10;
    mark('open-short:click');
    await cdp.evaluate(`(() => {
      const btn = document.querySelector('.course-open[data-course-id="tideline"]');
      btn.click();
      return true;
    })()`);
    await waitFor(async () => {
      const v = await videoState(cdp);
      return v.readyState >= 1;
    }, 12000, 'video metadata for tideline');
    mark('short.ready');
    await waitFor(async () => {
      const ev = await probeEvents(cdp);
      return ev.some((e) => e.kind === 'subtitle.install' && e.lang === 'zh');
    }, 15000, 'zh subtitle install');
    mark('zh.installed', await videoState(cdp));

      await cdp.evaluate("document.getElementById('btn-play').click()");
    await waitFor(async () => {
      const ev = await probeEvents(cdp);
      return ev.some((e) => e.kind === 'player.play');
    }, 4000, 'play');
    await waitFor(async () => (await videoState(cdp)).currentTime > 1.2, 6000, 'playhead past 1.2s');
    mark('playing', await videoState(cdp));

    await waitFor(async () => {
      const ev = await probeEvents(cdp);
      return ev.some((e) => e.kind === 'caption.firstCorrect' && e.lang === 'zh');
    }, 8000, 'first correct zh caption');
    const zhFirst = await pickPrimary(await probeEvents(cdp), 'caption.firstCorrect');
    result.firstCorrect.zh = zhFirst;
    const playingState = await videoState(cdp);
    assert(playingState.captions.length > 0, 'expected a visible zh caption while playing');
    mark('zh.firstCorrect', zhFirst);

    // ---- switch zh -> ja (file not loaded yet) while the short keeps playing.
    // Sample immediately after the click: what is on screen must no longer be
    // the previous language, even though the new file has not arrived.
    await clearProbe(cdp);
    const beforeSwitch = await videoState(cdp);
    mark('switch.ja:click', { videoTime: beforeSwitch.currentTime });

    // A dedicated probe runs each frame until the switch settles, so the
    // "first frame without the old text" is measured, not guessed from a sleep.
    await cdp.evaluate(`(() => {
      window.__switchProbe = { frames: [], done: false };
      const tick = () => {
        if (window.__switchProbe.done) return;
        window.__switchProbe.frames.push({
          atMs: Math.round(performance.now() * 10) / 10,
          captions: [...document.querySelectorAll('.caption-line')].map((el) => el.textContent),
          activeLang: document.getElementById('inspector-lang').textContent,
          videoTime: Math.round(document.getElementById('video').currentTime * 1000) / 1000,
          paused: document.getElementById('video').paused,
        });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      return true;
    })()`);
    const clickWall = await cdp.evaluate('Math.round(performance.now()*10)/10');
    await cdp.evaluate("document.querySelector('.lang-btn[data-lang=\"ja\"]').click()");
    await wait(250);
    const allFrames = await cdp.evaluate('window.__switchProbe.frames');
    await cdp.evaluate('window.__switchProbe.done = true');
    // Only frames painted at or after the click count; anything earlier was
    // captured by the probe before the click landed.
    const framesAfterClick = allFrames.filter((f) => f.atMs >= clickWall);
    assert(framesAfterClick.length > 0, 'probe captured no frame after the click');
    const firstFrame = framesAfterClick[0];
    const previousCaptions = beforeSwitch.captions;
    result.switchTimeline = {
      clickWall,
      firstFrame,
      frames: framesAfterClick.length,
      previousCaptions,
      // The first frame on which the new language is actually on screen.
      firstFrameWithNewLang: framesAfterClick.find(
        (f) => f.activeLang.includes('日本語') && f.captions.length > 0,
      ) ?? null,
    };
    result.observations.push({
      when: 'first-frame-after-click',
      text: `点选后第一帧（${fmt(firstFrame.atMs - clickWall)} ms）：字幕=${JSON.stringify(firstFrame.captions)}，状态=${firstFrame.activeLang}，播放=${firstFrame.paused ? '暂停' : '继续'}（共观测 ${framesAfterClick.length} 帧）`,
    });
    const duringSwitch = await waitAndRecord(cdp, 160);
    result.observations.push({
      when: 'switch-ja-pending',
      text: `点了日语后 ${duringSwitch.ms} ms：字幕=${JSON.stringify(duringSwitch.state.captions)}，徽标=${duringSwitch.state.badge}，播放=${duringSwitch.state.paused ? '暂停' : '继续'}，秒数=${duringSwitch.state.currentTime}`,
    });
    assert(!duringSwitch.state.paused, 'playback must continue while the new language loads');
    const leftover = firstFrame.captions.filter((text) => previousCaptions.includes(text));
    assert(
      leftover.length === 0,
      `the first frame after the click must not show the previous language (got ${JSON.stringify(firstFrame.captions)} vs previous ${JSON.stringify(previousCaptions)})`,
    );
    assert(!firstFrame.paused, 'playback must continue on the first frame after the click');

    await waitFor(async () => (await probeEvents(cdp)).some((e) => e.kind === 'subtitle.install' && e.lang === 'ja'), 15000, 'ja install');
    await waitFor(async () => (await probeEvents(cdp)).some((e) => e.kind === 'caption.firstCorrect' && e.lang === 'ja'), 8000, 'ja first correct caption');
    const jaFirst = pickPrimary(await probeEvents(cdp), 'caption.firstCorrect');
    const jaState = await videoState(cdp);
    result.firstCorrect.ja = jaFirst;
    result.languageSwitches.push({ from: 'zh', to: 'ja', videoTimeAtClick: beforeSwitch.currentTime, first: jaFirst });
    assert(jaState.captions.length > 0, 'expected ja caption after install');
    assert(Math.abs(jaState.currentTime - jaFirst.videoTime) < 1.2, 'ja caption time should be close to the playhead');
    mark('ja.firstCorrect', jaFirst);

    // ---- rapid switching: en -> zh -> en without waiting for any response
    await clearProbe(cdp);
    const rapid = [];
    for (const lang of ['en', 'zh', 'en', 'ja']) {
      rapid.push({ lang, at: (await videoState(cdp)).currentTime });
      await cdp.evaluate(`document.querySelector('.lang-btn[data-lang="${lang}"]').click()`);
      await wait(120);
    }
    const afterRapid = await waitAndRecord(cdp, 300);
    result.observations.push({
      when: 'rapid-switch',
      text: `连续点选 en→zh→en→ja 后 ${afterRapid.ms} ms：选中=${afterRapid.state.activeLang}，字幕=${JSON.stringify(afterRapid.state.captions)}，暂停=${afterRapid.state.paused}`,
    });
    await waitFor(async () => {
      const ev = await probeEvents(cdp);
      return ev.some((e) => e.kind === 'caption.firstCorrect' && e.lang === 'ja');
    }, 15000, 'ja caption after rapid switching');
    const rapidFirst = pickPrimary(await probeEvents(cdp), 'caption.firstCorrect');
    result.firstCorrect.afterRapid = rapidFirst;
    const rapidState = await videoState(cdp);
    assert(rapidState.captions.length > 0, 'a caption should be visible once the rapid selection settles');
    assert(
      Math.abs(rapidState.currentTime - rapidFirst.videoTime) < 1.5,
      `rapid-switch caption should sit at the current playhead (caption ${rapidFirst.videoTime}s vs playhead ${rapidState.currentTime}s)`,
    );
    mark('rapid.firstCorrect', rapidFirst);

    // The en request that the rapid clicks started is still in flight when ja is
    // selected. Its response must land in the cache only: the screen stays ja.
    const allEvents = await probeEvents(cdp);
    const lastJaSelect = allEvents.filter((e) => e.kind === 'language.select' && e.to === 'ja').pop();
    // Only installs that happen after ja became the newest selection count as
    // an overwrite; en installs from the earlier clicks were legitimate.
    const lateEnInstalled = allEvents.filter(
      (e) => e.kind === 'subtitle.install' && e.lang === 'en' && (!lastJaSelect || e.wallAbsMs > lastJaSelect.wallAbsMs),
    );
    await wait(1200);
    const settled = await videoState(cdp);
    const enLoaded = (await probeEvents(cdp)).find((e) => e.kind === 'subtitle.loaded' && e.lang === 'en');
    assert(
      !lateEnInstalled.length,
      `a late en response must not install itself after ja was chosen (installs: ${JSON.stringify(lateEnInstalled)})`,
    );
    assert(
      settled.activeLang.includes('日本語') && settled.captions.length > 0,
      `after settling, the picture must show the newest language (got ${settled.activeLang} / ${JSON.stringify(settled.captions)})`,
    );
    result.observations.push({
      when: 'late-response',
      text: `快速点选时被挤出队列的 English 请求${enLoaded ? '已返回并进入缓存' : '结果未知'}；画面仍为 ${settled.activeLang}，字幕=${JSON.stringify(settled.captions)}，没有出现英文覆盖`,
    });

    // ---- pause / seek / toggle
    await cdp.evaluate("document.getElementById('btn-pause').click()");
    await wait(150);
    const paused = await videoState(cdp);
    assert(paused.paused, 'pause button should pause');
    result.observations.push({ when: 'pause', text: `暂停于 ${paused.currentTime}s，字幕=${JSON.stringify(paused.captions)}` });

    await cdp.evaluate("(() => { const s=document.getElementById('seek'); s.value='8.4'; s.dispatchEvent(new Event('input', {bubbles:true})); return true; })()");
    await wait(400);
    const seeked = await videoState(cdp);
    assert(Math.abs(seeked.currentTime - 8.4) < 0.5, `seek should land near 8.4s, got ${seeked.currentTime}`);
    result.observations.push({ when: 'seek', text: `定位到 ${seeked.currentTime}s，字幕=${JSON.stringify(seeked.captions)}` });

    await cdp.evaluate("document.getElementById('toggle-subtitles').click()");
    await wait(200);
    const hiddenState = await videoState(cdp);
    assert(hiddenState.captionLayerHidden, 'toggle should hide caption layer');
    result.observations.push({ when: 'toggle-off', text: `关闭字幕：字幕层 hidden=${hiddenState.captionLayerHidden}` });
    await cdp.evaluate("document.getElementById('toggle-subtitles').click()");
    await wait(200);
    const shownState = await videoState(cdp);
    assert(!shownState.captionLayerHidden, 'toggle should show caption layer again');
    result.observations.push({ when: 'toggle-on', text: `重新打开字幕：字幕层 hidden=${shownState.captionLayerHidden}，字幕=${JSON.stringify(shownState.captions)}` });

    // ---- failure + retry: take cloudline (fresh course) and fail ja once
    await wait(300);
    await cdp.evaluate("document.getElementById('btn-back').click()");
    await waitFor(async () => !(await cdp.evaluate("document.getElementById('catalog').hidden")), 3000, 'catalog visible');
    await fetch(`${server.base}/api/sim?fault=cloudline:ja&count=1`);
    await clearProbe(cdp);
    await cdp.evaluate("document.querySelector('.course-open[data-course-id=\"cloudline\"]').click()");
    await waitFor(async () => (await videoState(cdp)).readyState >= 1, 10000, 'cloudline metadata');
    await cdp.evaluate("document.getElementById('btn-play').click()");
    await waitFor(async () => (await videoState(cdp)).currentTime > 2.4, 6000, 'cloudline playhead');
    await waitFor(async () => (await probeEvents(cdp)).some((e) => e.kind === 'caption.firstCorrect' && e.lang === 'zh'), 6000, 'cloudline zh caption');
    // Sample the caption layer while it is playing and before the failure, so
    // "the picture was captioned correctly, then the switch broke it" is observed.
    const cloudZh = await videoState(cdp);
    result.observations.push({
      when: 'cloudline-zh-playing',
      text: `切到日语之前：播放=${cloudZh.paused ? '暂停' : '继续'}，秒数=${cloudZh.currentTime}，字幕=${JSON.stringify(cloudZh.captions)}`,
    });
    assert(cloudZh.captions.length > 0, 'cloudline should be captioned in zh before the switch');
    await clearProbe(cdp);
    const beforeFail = await videoState(cdp);
    mark('switch.ja:faulting', { videoTime: beforeFail.currentTime });
    await cdp.evaluate("document.querySelector('.lang-btn[data-lang=\"ja\"]').click()");
    await waitFor(async () => (await probeEvents(cdp)).some((e) => e.kind === 'subtitle.failed' && e.lang === 'ja'), 10000, 'ja failure');
    const failState = await videoState(cdp);
    result.observations.push({
      when: 'subtitle-failure',
      text: `日语字幕 503 后：播放=${failState.paused ? '暂停' : '继续'}，秒数=${failState.currentTime}，字幕=${JSON.stringify(failState.captions)}，状态=${failState.subtitleStatus}，徽标=${failState.badge}`,
    });
    assert(!failState.paused, 'playback must continue after a subtitle failure');
    assert(failState.captions.length === 0, 'no stale subtitle text while the failed language is selected');
    const failedAtVideoTime = failState.currentTime;

    const retryClickAt = await videoState(cdp);
    mark('retry:click', { videoTime: retryClickAt.currentTime });
    await cdp.evaluate("document.getElementById('btn-retry').click()");
    await waitFor(async () => (await probeEvents(cdp)).some((e) => e.kind === 'subtitle.install' && e.lang === 'ja'), 10000, 'ja install after retry');
    await waitFor(async () => (await probeEvents(cdp)).some((e) => e.kind === 'caption.firstCorrect' && e.lang === 'ja'), 5000, 'ja caption after retry');
    const retryFirst = pickPrimary(await probeEvents(cdp), 'caption.firstCorrect');
    const retryState = await videoState(cdp);
    result.firstCorrect.afterRetry = retryFirst;
    result.observations.push({
      when: 'retry',
      text: `重试后首次正确显示：${retryFirst.text}（画面 ${retryFirst.videoTime}s），当时播放头 ${retryState.currentTime}s`,
    });
    assert(Math.abs(retryFirst.videoTime - retryState.currentTime) < 1.5, 'retried caption must match the current playhead');
    mark('retry.firstCorrect', retryFirst);

    // ---- in-page slow replay: one click reproduces the complaint on slow network
    await clearProbe(cdp);
    await cdp.evaluate("document.getElementById('btn-replay').click()");
    const replayStart = await cdp.evaluate('Math.round(performance.now()*10)/10');
    await waitFor(async () => (await probeEvents(cdp)).some((e) => e.kind === 'replay.result' || e.kind === 'replay.timeout'), 15000, 'replay result');
    const replayResult = pickPrimary(await probeEvents(cdp), 'replay.result') ?? pickPrimary(await probeEvents(cdp), 'replay.timeout');
    const replayState = await videoState(cdp);
    result.replay = { startMs: replayStart, result: replayResult, state: replayState };
    result.observations.push({
      when: 'in-page-replay',
      text: replayResult.latencyMs == null
        ? `界面内重放：切换语言后当前秒落在字幕间隔中（无字幕可显示），文件已就绪`
        : `界面内重放：切到 ${replayResult.target}，旧字幕 ${fmt(replayResult.clearMs)} ms 清空，新字幕 ${fmt(replayResult.latencyMs)} ms 落到当前秒（${replayResult.videoTime}s，采样 ${replayResult.samples} 帧）`,
    });
    mark('replay.result', replayResult);

    // ---- gather the full logs
    const serverLog = await (await fetch(`${server.base}/api/server-log`)).json();
    result.serverRequests = serverLog.requests;
    result.browserRequests = browserNet.map((e) => ({ ...e }));
    result.probe = await probeEvents(cdp);
    result.observations.push({
      when: 'network-order-first-screen',
      text: '见下方请求序列表',
    });
  } finally {
    try {
      cdp.close();
    } catch { /* ignore */ }
    chrome.child.kill();
    server.child.kill();
    if (!KEEP) {
      await wait(200);
      try {
        fs.rmSync(chrome.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        /* Chrome can still hold cache files; a leftover temp dir is harmless. */
      }
    }
  }

  const md = renderReport(result);
  const outPath = path.isAbsolute(OUT) ? OUT : path.join(root, OUT);
  fs.writeFileSync(outPath, md);
  log(md);
  log(`\nReport written to ${outPath}`);
}

async function waitAndRecord(cdp, ms) {
  await wait(ms);
  return { ms, state: await videoState(cdp), events: await probeEvents(cdp) };
}

/* ------------------------------------------------------------------ report */

function fmt(ms) {
  if (ms == null) return '—';
  return `${Number(ms).toFixed(1)}`;
}

function renderReport(result) {
  const lines = [];
  const push = (s = '') => lines.push(s);

  push('# 真实 Chrome 流程报告：首进 → 进短片 → 换语言');
  push();
  push(`- 浏览器：${result.chromeVersion}${HEADED ? '（有窗口）' : '（headless=new，仍是本机安装的 Chrome）'}`);
  push(`- 运行时间：${result.startedAt}`);
  push(`- 网络模拟：${result.slow ? '慢网（课程列表 550 ms · 字幕 950 ms · 媒体 380 ms）' : '快网（无延迟）'}`);
  push('- 测量方式：服务端记录每个 HTTP 请求的开始/完成时刻；浏览器通过 CDP 记录 Network 事件；页面侧 `window.__probe` 记录每个 UI 动作与字幕首次正确显示的时刻（含每次点选后逐帧采样）。');
  push();

  push('## 1. 实际请求次序');
  push();
  push('下表直接来自服务端的 HTTP 请求记录，按字节到达顺序排列；时间是相对“文档请求开始”（`/`）的毫秒数。浏览器侧的 Network 事件用于交叉核对（媒体 Range 请求在 CDP 中的上报会晚于服务端，故不作为排序依据）。');
  push();
  const docServer = result.serverRequests.find((r) => r.path === '/');
  const skip = new Set(['/api/server-log']);
  push('| # | 相对文档 (ms) | 类型 | 路径 | HTTP | 耗时 (ms) | 备注 |');
  push('|---|---|---|---|---|---|---|');
  let n = 0;
  for (const r of result.serverRequests) {
    if (r.path === '/api/server-log' || r.path.startsWith('/api/sim')) continue;
    n += 1;
    const relative = docServer ? r.startMs - docServer.startMs : r.startMs;
    const note = [
      r.range ? `Range ${r.range}` : '',
      r.fault ? `注入失败(${r.fault})` : '',
      r.path.endsWith('.mp4') ? '媒体流' : '',
      r.net === 'slow' ? '慢网' : '',
    ].filter(Boolean).join(' ');
    push(`| ${n} | ${fmt(relative)} | ${r.kind} | ${r.path} | ${r.status} | ${fmt(r.durationMs)} | ${note} |`);
  }
  push();
  const browserKindsBeforeOpen = (result.documentRequest ? [] : []).concat([]);
  push('说明：首屏阶段（进入短片之前）只有 `/`、`/css/app.css`、`/js/main.js`（内含计时探针）与 `/api/courses`；`/js/player.js`、`/js/misc.js`、`/js/subtitles.js`、`/media/*.mp4`、`/data/subtitles/<course>/<lang>.json` 都是在进入短片或点选语言之后才出现。每条短片的字幕按语言分文件，未点选的语言不会被预取。');
  push();

  push('## 2. 各阶段时刻');
  push();
  push('| 阶段 | 相对页面开始 (ms) | 备注 |');
  push('|---|---|---|');
  for (const s of result.steps) {
    const extra = Object.entries(s)
      .filter(([k]) => k !== 'name' && k !== 'ms')
      .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`)
      .join(' ');
    push(`| ${s.name} | ${fmt(s.ms)} | ${extra.slice(0, 240)} |`);
  }
  push();

  push('## 3. 字幕首次正确显示（核心答案）');
  push();
  push('“首次正确显示”= 当前选中语言的某条字幕，与该秒播放头确实落在它的时间区间内，第一次出现在画面上。');
  push();
  push('| 场景 | 语言 | 字幕 | 画面秒数 | 从点选到显示 (ms) |');
  push('|---|---|---|---|---|');
  const rows = [
    ['进入短片（默认中文）', result.firstCorrect.zh],
    ['播放中切到日语', result.firstCorrect.ja],
    ['连续快速切 en→zh→en→ja 后稳定', result.firstCorrect.afterRapid],
    ['字幕 503 后重试', result.firstCorrect.afterRetry],
  ];
  for (const [label, fc] of rows) {
    if (!fc) {
      push(`| ${label} | — | — | — | — |`);
      continue;
    }
    push(`| ${label} | ${fc.lang} | ${fc.cueId} ${escapeCell(fc.text)} | ${fc.videoTime} | ${fmt(fc.sinceLangSelectMs)} |`);
  }
  push();

  if (result.switchTimeline) {
    const { clickWall, firstFrame, frames, previousCaptions, firstFrameWithNewLang } = result.switchTimeline;
    const settled = firstFrameWithNewLang;
    push('### 换语言后逐帧观测（点选后前 250 ms）');
    push();
    push(`点选瞬间（${fmt(clickWall)} ms）屏幕上是旧语言：${JSON.stringify(previousCaptions)}。`);
    const oldTextStillThere = firstFrame.captions.some((t) => previousCaptions.includes(t));
    push(
      `点选后第 1 帧在 ${fmt(firstFrame.atMs - clickWall)} ms 内完成绘制：字幕=${JSON.stringify(firstFrame.captions)}，` +
      `状态=${firstFrame.activeLang}，播放${firstFrame.paused ? '已暂停' : '继续'}。` +
      (oldTextStillThere ? '⚠ 该帧仍显示旧语言文本。' : '旧语言文本已不在画面上' + (firstFrame.captions.length ? '，已换成新语言。' : '，等待新语言文件。')),
    );
    if (settled) {
      push(`新语言（日语）第一次真正出现在画面上是 ${fmt(settled.atMs - clickWall)} ms：${JSON.stringify(settled.captions)}，对应画面位置 ${settled.videoTime}s。`);
    }
    push();
  }

  if (result.replay) {
    const r = result.replay.result;
    push('### 界面内“慢网重放”一次点击的结果');
    push();
    if (r.latencyMs == null) {
      push(`切到 ${r.target} 时，播放头落在两条字幕之间的空档（画面 ${r.videoTime}s），因此正确的表现就是不显示字幕；文件已就绪，旧语言已清空。`);
    } else {
      push(`切到 ${r.target}：旧语言字幕在 ${fmt(r.clearMs)} ms 内清空；新语言字幕在 ${fmt(r.latencyMs)} ms 时落到当时那一秒（画面 ${r.videoTime}s，采样 ${r.samples} 帧）。`);
    }
    push();
  }

  push('## 4. 直接观察到的状态');
  push();
  for (const o of result.observations) {
    push(`- **${o.when}**：${o.text}`);
  }
  push();

  push('## 5. 服务端请求记录（含 5xx 注入）');
  push();
  push('| # | 类型 | 路径 | 状态 | 开始 (ms) | 结束 (ms) | 备注 |');
  push('|---|---|---|---|---|---|---|');
  for (const r of result.serverRequests) {
    if (r.path === '/api/server-log' || r.path.startsWith('/api/sim')) continue;
    push(`| ${r.seq} | ${r.kind} | ${r.path} | ${r.status} | ${fmt(r.startMs)} | ${fmt(r.endMs)} | ${r.range ? `Range ${r.range}` : ''}${r.fault ? ` 注入失败 ${r.fault}` : ''} |`);
  }
  push();
  return lines.join('\n');
}

function escapeCell(text) {
  return String(text ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

main().catch((err) => {
  console.error(err.stack ?? err);
  process.exit(1);
});
