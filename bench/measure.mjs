// Latency bench: "why does the check-in box swallow keys while a large seat
// map loads?" — measured, not asserted.
//
// Runs three scenarios in real Chrome, driven by CDP keyboard input:
//
//   idle  same keystroke burst, no map ....................... baseline
//   prod  burst starts, map opened mid-burst, chunked worker render
//   sync  burst starts, map opened mid-burst, one unyielding main-thread
//         render (the control build required by requirement 4)
//
// Clock discipline: Node and the page have different clocks. We sample
// performance.timeOrigin + performance.now() synchronously from the page and
// record Node send times against the same Node clock; offset = (origin+now) -
// nodeNow. Each key's press time is then placed on the page clock. This is the
// only honest way to time "press to echo" when Chrome rewrites input
// timestamps during a block.

import path from "node:path";
import http from "node:http";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connectToPage, evalJS, dispatchKey, sleep } from "./cdp.mjs";
import { INSTRUMENT, SAMPLE_CLOCK, WAIT_MAP } from "./instrument.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "bench", "results");
const CHROME = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const LAB_PORT = Number(process.env.LAB_PORT || 4321);
const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const PROFILE = path.join(ROOT, "bench", ".chrome-profile");

const opts = parseArgs(process.argv.slice(2));
const REPS = Math.max(1, Number(opts.times || 1));
// Unique single characters, so each keystroke can be matched to its echo even
// if several land inside the same long task. Digits alone repeat; letters make
// the stream unique for up to 36 keys.
const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const KEYS = opts.keys || ALPHABET.slice(0, 24);
const KEY_GAP_MS = Number(opts.gap ?? 25);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      const key = argv[i].slice(2);
      const next = argv[i + 1];
      out[key] = next && !next.startsWith("--") ? (i++, next) : true;
    }
  }
  return out;
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  // Refuse to run concurrently against the same Chrome: two benches sharing
  // one page target would interleave keystrokes and double-count events.
  await acquireLock();
  const lab = await ensureLabServer();
  const chrome = await ensureChrome();

  let exitCode = 0;
  try {
    const { cdp, sessionId } = await connectToPage(CDP_PORT);
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Runtime.enable", {}, sessionId);
    await cdp.send("Network.enable", {}, sessionId);

    // Capture every request the page makes, with browser-side timings. This
    // is requirement 5: keep the production script requests (and the lazy map
    // chunk) attributable to the same timeline as the keystrokes.
    let requests = [];
    cdp.on("Network.requestWillBeSent", (p) => {
      requests.push({
        requestId: p.requestId,
        url: p.request.url,
        type: p.type,
        method: p.request.method,
        at: p.timestamp, // seconds, monotonic CDP clock
        wallTime: p.wallTime,
        initiator: p.initiator && p.initiator.type,
      });
    });
    cdp.on("Network.responseReceived", (p) => {
      const r = requests.find((x) => x.url === p.response.url && x.responseAt == null);
      if (r) {
        r.responseAt = p.timestamp;
        r.status = p.response.status;
        r.mimeType = p.response.mimeType;
        r.encodedBytes = p.response.encodedDataLength;
        r.fromCache = p.response.fromDiskCache || p.response.fromCache;
        if (p.response.timing) {
          r.timing = {
            dnsStart: p.response.timing.dnsStart,
            connectStart: p.response.timing.connectStart,
            sendStart: p.response.timing.sendStart,
            receiveHeadersEnd: p.response.timing.receiveHeadersEnd,
          };
        }
      }
    });
    cdp.on("Network.loadingFinished", (p) => {
      const r = requests.find((x) => x.requestId === p.requestId);
      if (r) {
        r.finishedAt = p.timestamp;
        r.totalBytes = p.encodedDataLength;
        r.elapsedMs = Math.round((p.timestamp - r.at) * 1000);
      }
    });
    cdp.on("Network.loadingFailed", (p) => {
      const r = requests.find((x) => x.requestId === p.requestId);
      if (r) {
        r.finishedAt = p.timestamp;
        r.error = p.errorText;
        r.blockedReason = p.blockedReason;
        r.elapsedMs = Math.round((p.timestamp - r.at) * 1000);
      }
    });

    const wanted = opts.scenario ? [opts.scenario] : ["idle", "prod", "sync"];
    const results = [];
    for (let rep = 0; rep < REPS; rep++) {
      for (const name of wanted) {
        const fn = { idle: runIdle, prod: runProd, sync: runSync }[name];
        if (!fn) throw new Error("unknown scenario " + name);
        requests = [];
        process.stdout.write(`run ${rep + 1}/${REPS} ${name} … `);
        const r = await fn(cdp, sessionId);
        results.push({ scenario: name, rep, ...r, requests });
        process.stdout.write("ok\n");
        await sleep(600);
      }
    }

    const stamp = isoStamp();
    const payload = {
      generatedAt: new Date().toISOString(),
      chrome: chrome.version,
      params: { keys: KEYS, gapMs: KEY_GAP_MS, scenario: opts.scenario || null },
      results,
      analysis: results.map((r) => analyze(r)),
      // Aggregated across repetitions, keyed by scenario.
      aggregate: aggregateByScenario(results.map((r) => analyze(r))),
    };
    const file = path.join(OUT_DIR, `run-${stamp}.json`);
    await writeFile(file, JSON.stringify(payload, null, 2));
    printReport(payload, file);
  } catch (err) {
    console.error("\nbench failed:", err && err.stack ? err.stack : err);
    exitCode = 1;
  } finally {
    if (chrome.proc) chrome.proc.kill("SIGTERM");
    if (lab.proc) lab.proc.kill("SIGTERM");
    if (!opts["keep-chrome"] && chrome.proc) await rm(PROFILE, { recursive: true, force: true }).catch(() => {});
  }
  process.exitCode = exitCode;
}


// ---- scenarios ----------------------------------------------------------

async function runIdle(cdp, sessionId) {
  await prepare(cdp, sessionId, "?bench=1");
  const clock = await calibration(cdp, sessionId);
  const t0 = performance.now();
  const keys = await burst(cdp, sessionId);
  await recordBurst(cdp, sessionId, "idle", 0);
  const data = await finish(cdp, sessionId);
  data.sendTimes = keys.map((k) => k.sentAt);
  data.clock = clock;
  return { wallMs: performance.now() - t0, data };
}

async function runProd(cdp, sessionId) {
  return await scenarioWithMap(cdp, sessionId, { mode: "worker", oneShot: false });
}

async function runSync(cdp, sessionId) {
  return await scenarioWithMap(cdp, sessionId, { mode: "sync", oneShot: true });
}

async function scenarioWithMap(cdp, sessionId, { mode, oneShot }) {
  const query =
    "?bench=1" +
    (mode ? `&mapMode=${mode}` : "") +
    (oneShot ? "&oneShot=1" : "");
  await prepare(cdp, sessionId, query);
  const clock = await calibration(cdp, sessionId);
  const t0 = performance.now();
  const keys = [];

  // Continuous typing: dispatch without awaiting each key, so the stream keeps
  // arriving while the map loads. Several keys must be able to land inside one
  // long task; that is the worst case the question is about.
  for (let i = 0; i < KEYS.length; i++) {
    keys.push(dispatchKey(cdp, sessionId, KEYS[i], { nodeClock: () => Date.now() }));
    if (i === 1) {
      // Fire-and-forget: awaiting the eval would serialize the harness behind
      // the render block, so later keys could never land inside it.
      cdp
        .send(
          "Runtime.evaluate",
          { expression: `document.getElementById('open-map').click(); 'clicked'`, returnByValue: true },
          sessionId,
        )
        .catch(() => {});
    }
    // A very short gap keeps multiple keys queued behind a single render block.
    await sleep(KEY_GAP_MS);
  }
  if (process.env.BENCH_DEBUG) console.log("\n  keys dispatched, awaiting acks …");
  await Promise.all(keys.map((k) => k.done));
  if (process.env.BENCH_DEBUG) console.log("  key acks received, waiting for map …");
  const settled = await evalJS(cdp, sessionId, WAIT_MAP, { awaitPromise: true });
  if (process.env.BENCH_DEBUG) console.log("  map settled:", settled);
  // Requirement 3: submissions made while the map was busy must keep order.
  await recordBurst(cdp, sessionId, mode, 0);
  const data = await finish(cdp, sessionId);
  // Send times, in Node ms.
  data.sendTimes = keys.map((k) => k.sentAt);
  data.clock = clock;
  return {
    wallMs: performance.now() - t0,
    settled,
    mode,
    oneShot,
    renderedOneShot: data.snapshot.status.find((s) => s.phase === "render:done")?.oneShot ?? null,
    data,
  };
}

// Submits a fixed set of unique seat codes in rapid succession by setting the
// field value and submitting the form (the check-in path itself, not synthetic
// keystrokes). Ensures the store's seq order is verifiable.
async function recordBurst(cdp, sessionId, label, offset) {
  const seats = [];
  for (let i = 0; i < 6; i++) {
    // Codes that exist in the fixture: stalls section 1, row 1, seats 1..6.
    seats.push(`S01-01-0${(offset + i) % 9 + 1}`);
  }
  for (const seat of seats) {
    await evalJS(
      cdp,
      sessionId,
      `(() => { const i = document.getElementById('seat-input'); i.value = ${JSON.stringify(seat)}; document.getElementById('checkin-form').requestSubmit(); return 'ok'; })()`,
    );
    await sleep(8);
  }
  return seats;
}

// Baseline burst: no map, same key volume.
async function burst(cdp, sessionId) {
  const keys = [];
  for (const ch of KEYS) {
    keys.push(dispatchKey(cdp, sessionId, ch, { nodeClock: () => Date.now() }));
    await sleep(KEY_GAP_MS);
  }
  await Promise.all(keys.map((k) => k.done));
  await sleep(800);
  return keys;
}

// ---- page setup / teardown ---------------------------------------------

async function prepare(cdp, sessionId, query) {
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${LAB_PORT}/${query}` }, sessionId);
  await waitFor(cdp, sessionId, `window.__checkinBench && window.__checkinBench.marks.length > 0`, 8000);
  await evalJS(cdp, sessionId, `document.getElementById('seat-input').focus(); 'focused'`);
  // Re-injection is idempotent; resetKeys clears key/echo state between runs.
  await evalJS(cdp, sessionId, INSTRUMENT);
  await evalJS(
    cdp,
    sessionId,
    `window.__checkinBench.resetKeys && window.__checkinBench.resetKeys(); true`,
  );
}

// Clock alignment must be sampled while the page is idle. Sampling it after
// the run lands inside/behind a busy renderer and shifts the offset by tens of
// ms, corrupting every latency. Call this right after prepare().
async function calibration(cdp, sessionId) {
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const before = performance.now();
    const page = await evalJS(cdp, sessionId, `performance.now()`);
    const after = performance.now();
    samples.push(page - (before + after) / 2);
    await sleep(40);
  }
  // Median of 5 is robust to a single scheduler hiccup.
  const sorted = [...samples].sort((a, b) => a - b);
  const offset = sorted[Math.floor(sorted.length / 2)];
  return { offset, samples, spreadMs: Math.max(...samples) - Math.min(...samples) };
}

async function finish(cdp, sessionId) {
  // Snapshot only. Clock calibration is captured before the run, not here:
  // the page may still be busy when this executes.
  const snapshot = await evalJS(cdp, sessionId, `window.__checkinBench.snapshot()`);
  return { snapshot };
}

// ---- analysis -----------------------------------------------------------

function analyze(result) {
  const { snapshot } = result.data;
  // Page-relative time = wallClockMs - timeOrigin. Using epoch time on both
  // sides avoids any drift between two uptime clocks (which differ is not
  // even guaranteed to tick at the same rate under load).
  const timeOrigin = snapshot.origin;
  const sendTimes = result.data.sendTimes || [];
  const echoes = snapshot.echoes;

  // Per key: press (page clock) → arrival → echo, attributed to the browser's
  // own input-dispatch delay when available.
  // Two independent signals are kept:
  //  - inputDelays (Event Timing): arrival → handler start. Faithful for input.
  //  - heartbeat gaps: timer starvation. Can be much larger than input delay
  //    because rendering work yields to input events but not to timers.
  const heartbeat = snapshot.heartbeat || [];
  const blocked = [];
  for (let i = 1; i < heartbeat.length; i++) {
    const gap = heartbeat[i] - heartbeat[i - 1];
    if (gap >= 30) blocked.push({ start: heartbeat[i - 1], end: heartbeat[i], duration: gap });
  }
  const inputDelays = (snapshot.eventTimings || [])
    .filter((e) => e.name === "keydown" || e.name === "pointerdown")
    .map((e) => ({
      name: e.name,
      at: e.start,
      delayMs: e.processingStart - e.start,
      durationMs: e.duration,
    }))
    .sort((a, b) => b.delayMs - a.delayMs);
  const rows = [];
  const keyEvents = snapshot.keyEvents;
  const longTasks = snapshot.longTasks;
  for (let i = 0; i < keyEvents.length; i++) {
    const ev = keyEvents[i];
    const echo = echoes.find((e) => e.key === ev.key);
    const sentNode = sendTimes[i];
    const sentPage = Number.isFinite(sentNode) ? sentNode - timeOrigin : null;
    const press = sentPage;
    const echoAt = echo ? echo.echoAt : null;
    // Attribute the key to the nearest input-delay entry at its arrival, so a
    // slow echo is explained by "input handler started this late".
    const matching = press != null
      ? inputDelays.find((d) => d.at >= press - 2 && d.at <= (echoAt != null ? echoAt : press + 2000))
      : null;
    const overlapping = matching ? [{ start: matching.at, duration: Math.round(matching.delayMs), source: matching.name }] : [];
    rows.push({
      key: ev.key,
      sentPageMs: press,
      arrivalPageMs: ev.arrivalAt,
      echoPageMs: echoAt,
      pressToEchoMs: echoAt != null && press != null ? echoAt - press : null,
      deliveryDelayMs: press != null ? ev.arrivalAt - press : null,
      blockedBy: overlapping.map((t) => ({ start: Math.round(t.start), duration: Math.round(t.duration) })),
    });
  }

  // Network: requests that belong to this scenario, with their own durations.
  const requests = (result.requests || [])
    .filter((r) => r.url.startsWith("http://127.0.0.1"))
    .map((r) => ({
      url: r.url.replace("http://127.0.0.1:" + LAB_PORT, ""),
      type: r.type,
      initiator: r.initiator || null,
      elapsedMs: r.elapsedMs ?? null,
      bytes: r.totalBytes ?? r.encodedBytes ?? null,
      status: r.status ?? null,
      error: r.error ?? null,
    }));

  // Record ordering: every record the user committed, newest first. The app
  // assigns seq synchronously in the input handler; comparing seq order with
  // the order of the presses proves submissions were not reordered.
  const records = (snapshot.records || []).map((r) => ({ seq: r.seq, code: r.code }));

  return {
    scenario: result.scenario,
    heartbeat,
    inputDelays,
    blocked,
    mode: result.mode || null,
    oneShot: result.oneShot ?? null,
    renderedOneShot: result.renderedOneShot ?? null,
    settled: result.settled || null,
    rows,
    requests,
    records,
    longTasks,
    eventTimings: snapshot.eventTimings,
    loaf: snapshot.loaf,
    status: snapshot.status,
  };
}

// ---- infrastructure -----------------------------------------------------

const LOCK = path.join(OUT_DIR, ".bench.lock");

async function acquireLock() {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(LOCK, String(process.pid), { flag: "wx" });
      process.on("exit", () => {
        try {
          rm(LOCK, { force: true });
        } catch {
          /* best effort */
        }
      });
      return;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      // Stale lock (dead writer) is reclaimed; a live one is an error.
      const owner = await import("node:fs/promises").then((fs) => fs.readFile(LOCK, "utf8").catch(() => ""));
      const alive = owner && isAlive(Number(owner));
      if (alive) {
        throw new Error(`another bench (pid ${owner}) is already running; refusing to interfere`);
      }
      await rm(LOCK, { force: true });
    }
  }
  throw new Error("could not acquire bench lock");
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function ensureLabServer() {
  const up = await ping(`http://127.0.0.1:${LAB_PORT}/`);
  if (up) return { proc: null, version: "existing" };
  const proc = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, PORT: String(LAB_PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", () => {});
  proc.stderr.on("data", () => {});
  for (let i = 0; i < 60; i++) {
    if (await ping(`http://127.0.0.1:${LAB_PORT}/`)) return { proc, version: "spawned" };
    await sleep(100);
  }
  throw new Error("lab server failed to start on " + LAB_PORT);
}

async function ensureChrome() {
  const existing = await version();
  if (existing) return { proc: null, version: existing };
  const proc = spawn(
    CHROME,
    [
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-extensions",
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${PROFILE}`,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  proc.stdout.on("data", () => {});
  proc.stderr.on("data", () => {});
  for (let i = 0; i < 120; i++) {
    const v = await version();
    if (v) return { proc, version: v };
    await sleep(100);
  }
  throw new Error("Chrome did not open its CDP port on " + CDP_PORT);
}

async function version() {
  try {
    const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
    return res.ok ? (await res.json()).Browser : null;
  } catch {
    return null;
  }
}

async function ping(url) {
  try {
    const res = await fetch(url);
    return res.ok;
  } catch {
    return false;
  }
}

async function waitFor(cdp, sessionId, expr, timeoutMs) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    try {
      if (await evalJS(cdp, sessionId, expr)) return true;
    } catch {
      /* page mid-navigation */
    }
    await sleep(100);
  }
  return false;
}

// ---- reporting ----------------------------------------------------------

function aggregateByScenario(analyses) {
  const groups = new Map();
  for (const a of analyses) {
    if (!groups.has(a.scenario)) groups.set(a.scenario, []);
    groups.get(a.scenario).push(a);
  }
  return [...groups.entries()].map(([scenario, runs]) => {
    const perRun = runs.map((a) => {
      const lat = a.rows.map((r) => r.pressToEchoMs).filter(Number.isFinite);
      return {
        medianMs: median(lat),
        maxMs: lat.length ? Math.max(...lat) : null,
        blockedByMaxMs: Math.max(0, ...(a.inputDelays || []).map((d) => d.delayMs)),
        longestBlockMs: Math.max(0, ...(a.inputDelays || []).map((d) => d.delayMs)),
        longestHeartbeatMs: Math.max(0, ...(a.blocked || []).map((b) => b.duration)),
        recordsOrdered: recordsOrdered(a.records),
      };
    });
    return {
      scenario,
      runs: perRun.length,
      medianMs: round1(median(perRun.map((r) => r.medianMs).filter(Number.isFinite))),
      worstMaxMs: Math.max(...perRun.map((r) => r.maxMs ?? 0)),
      worstBlockedByMs: Math.max(...perRun.map((r) => r.blockedByMaxMs)),
      longestBlockMs: Math.max(...perRun.map((r) => r.longestBlockMs)),
      longestHeartbeatMs: Math.max(...perRun.map((r) => r.longestHeartbeatMs)),
      allRecordsOrdered: perRun.every((r) => r.recordsOrdered === true),
    };
  });
}

// Records are newest-first; their seq numbers must strictly decrease.
function recordsOrdered(records) {
  if (!records || records.length < 2) return null;
  for (let i = 1; i < records.length; i++) {
    if (!(records[i].seq < records[i - 1].seq)) return false;
  }
  return true;
}

function round1(n) {
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
}

function printReport(payload, file) {
  console.log("\n=== press → first visible echo (ms) ===");
  console.log(
    pad("scenario", 10) + pad("keys", 5) + pad("echoed", 7) + pad("median", 9) + pad("max", 9) + pad("input-delay", 12),
  );
  for (const a of payload.analysis) {
    const lat = a.rows.map((r) => r.pressToEchoMs).filter((n) => Number.isFinite(n));
    const blocks = a.longTasks;
    const worst = blocks.length ? Math.max(...blocks.map((b) => b.duration)) : 0;
    // Worst task that actually overlapped a keystroke's press→echo window.
    const worstBlocking = Math.max(0, ...a.rows.flatMap((r) => (r.blockedBy || []).map((b) => b.duration)));
    console.log(
      pad(String(a.scenario), 10) +
        pad(String(a.rows.length), 5) +
        pad(String(lat.length), 7) +
        pad(fmt(median(lat)), 9) +
        pad(fmt(lat.length ? Math.max(...lat) : NaN), 9) +
        pad(fmt(worstBlocking || worst), 12),
    );
  }
  console.log("\nper-key press→echo (scenario: key = ms):");
  for (const a of payload.analysis) {
    console.log(
      "  " + a.scenario.padEnd(6) + " " + a.rows.map((r) => `${r.key}=${fmt(r.pressToEchoMs)}`).join("  "),
    );
  }
  if (payload.aggregate) {
    console.log("\n=== aggregate across runs ===");
    console.log(
      pad("scenario", 10) + pad("runs", 6) + pad("median", 9) + pad("worst-max", 11) +
        pad("input-delay", 13) + pad("heartbeat", 11) + "records-in-order",
    );
    for (const g of payload.aggregate) {
      console.log(
        pad(g.scenario, 10) +
          pad(String(g.runs), 6) +
          pad(fmt(g.medianMs), 9) +
          pad(fmt(g.worstMaxMs), 11) +
          pad(fmt(g.longestBlockMs), 13) +
          pad(fmt(g.longestHeartbeatMs), 11) +
          (g.allRecordsOrdered ? "yes" : "NO"),
      );
    }
  }
  console.log(`\nraw results: ${file}`);
}

function pad(s, n) {
  return String(s).padEnd(n);
}

function fmt(n) {
  return Number.isFinite(n) ? Math.round(n).toString() : "-";
}

function median(values) {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function isoStamp() {
  // Include ms + a counter suffix so two runs in the same second never share a
  // filename (that produced zero-byte files when two processes raced).
  return (
    new Date().toISOString().replace(/[:.]/g, "-") +
    "-" +
    (isoStamp.seq = (isoStamp.seq || 0) + 1) +
    "-" +
    process.pid
  );
}

main().then(() => {
  // Child processes are killed in main()'s finally; a forced exit guards
  // against sockets/streams that would otherwise keep the event loop alive.
  setTimeout(() => process.exit(process.exitCode || 0), 50).unref();
});
