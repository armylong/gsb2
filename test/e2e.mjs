// End-to-end check in a real browser (Chrome for Testing via playwright-core).
//
// Drives the actual app through five scenarios and records, for each one,
// the requests and bytes the server actually served, plus the real bytes held
// in the browser's Cache Storage:
//
//   1. cold first visit          — browse lane only
//   2. offline save (a group)    — save lane, split by resource kind
//   3. interrupted save + resume — resumed run must not re-download confirmed bytes
//   4. offline reload            — saved entries open and saved audio plays
//   5. offline reading of an unsaved entry — recoverable state shown
//
// Prints a JSON report and writes test/report.json.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { startServer } from "../server.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const REPORT_PATH = path.join(ROOT, "test", "report.json");

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  path.join(
    process.env.HOME || "",
    "Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
  ),
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);

function findChrome() {
  for (const p of CHROME_CANDIDATES) if (p && fs.existsSync(p)) return p;
  throw new Error("No Chrome binary found; set CHROME_BIN");
}

// Only offline-save audio is slowed; browsing stays at full speed.
const SAVE_AUDIO_DELAY_MS = 120;
process.env.LEX_SAVE_DELAY_AUDIO_MS = String(SAVE_AUDIO_DELAY_MS);

const log = [];
function note(step, detail = {}) {
  const line = { step, ...detail };
  log.push(line);
  if (process.env.VERBOSE) console.log(JSON.stringify(line));
}

async function serverLog(base) {
  const res = await fetch(`${base}/api/_requests`);
  const body = await res.json();
  return body.requests;
}
async function clearServerLog(base) {
  await fetch(`${base}/api/_requests`, { method: "DELETE" });
}

// Wait until the page has been quiet for `quietMs`, then clear the log. This
// keeps out browser housekeeping (e.g. the service-worker update check, which
// reloads sw.js) from landing inside a measurement window.
async function settleAndClear(base, quietMs = 700, maxMs = 5000) {
  let last = -1;
  let stableSince = Date.now();
  const started = Date.now();
  while (Date.now() - started < maxMs) {
    const count = (await serverLog(base)).length;
    if (count !== last) {
      last = count;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= quietMs) {
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  await clearServerLog(base);
}

const KIND_EMPTY = () => ({ shell: 0, reading: 0, manifest: 0, detail: 0, word: 0, sentence: 0, other: 0 });

function classifyRequestPath(p) {
  if (p === "/api/reading") return "reading";
  if (p.startsWith("/api/groups/")) return "manifest";
  if (/^\/api\/entries\/[^/]+\/reading$/.test(p)) return "reading";
  if (/^\/api\/entries\/[^/]+$/.test(p)) return "detail";
  if (p.endsWith("-word.m4a")) return "word";
  if (p.endsWith("-sentence.m4a")) return "sentence";
  if (p === "/" || p.endsWith(".html") || p.endsWith(".js") || p.endsWith(".css") || p === "/sw.js") return "shell";
  return "other";
}

// Browser housekeeping (the periodic service-worker update check) is not
// content traffic; keep it out of the offline-read counts.
function contentRequests(summary) {
  const paths = summary.paths.filter((p) => p.path !== "/sw.js");
  return { count: paths.length, bytes: paths.reduce((n, p) => n + p.bytes, 0), paths };
}

function swUpdateChecks(requests) {
  return requests.filter((r) => r.path === "/sw.js").length;
}

function summarizeRequests(requests) {
  // Keep the two lanes fully separate: byKind[<lane>] only counts that lane.
  const byLane = { browse: { requests: 0, bytes: 0 }, save: { requests: 0, bytes: 0 } };
  const byKind = { browse: KIND_EMPTY(), save: KIND_EMPTY() };
  const paths = [];
  for (const r of requests) {
    byLane[r.lane].requests += 1;
    byLane[r.lane].bytes += r.bytes;
    paths.push({ path: r.path, lane: r.lane, status: r.status, bytes: r.bytes });
    const kind = classifyRequestPath(r.path.split("?")[0]);
    byKind[r.lane][kind] += r.bytes;
  }
  return { byLane, byKind, count: requests.length, paths };
}

async function cacheUsage(page) {
  return page.evaluate(async () => {
    const result = { caches: [], totalBytes: 0, totalResources: 0, categories: null };
    const categories = {
      shell: { resources: 0, bytes: 0 },
      reading: { resources: 0, bytes: 0 },
      detail: { resources: 0, bytes: 0 },
      audio: { resources: 0, bytes: 0 },
    };
    for (const name of await caches.keys()) {
      if (!name.startsWith("lex-")) continue;
      const cache = await caches.open(name);
      const keys = await cache.keys();
      let bytes = 0;
      const files = [];
      for (const req of keys) {
        const resp = await cache.match(req);
        const len = resp ? (await resp.arrayBuffer()).byteLength : 0;
        bytes += len;
        const path = new URL(req.url).pathname;
        let cat = "shell";
        if (path === "/api/reading") cat = "reading";
        else if (path.startsWith("/api/entries/")) cat = "detail";
        else if (path.startsWith("/audio/")) cat = "audio";
        categories[cat].resources += 1;
        categories[cat].bytes += len;
        files.push({ path, bytes: len });
      }
      result.caches.push({ name, resources: keys.length, bytes, files });
      result.totalBytes += bytes;
      result.totalResources += keys.length;
    }
    result.categories = categories;
    let estimate = null;
    if (navigator.storage?.estimate) {
      const e = await navigator.storage.estimate();
      estimate = { usage: e.usage, quota: e.quota };
    }
    return { ...result, estimate };
  });
}

async function idbEntries(page) {
  return page.evaluate(async () => {
    // Do not open (and thereby create) the DB before the app does: opening at
    // version 1 on a missing DB would skip the app's upgrade and leave it
    // store-less.
    const dbs = (await indexedDB.databases?.()) || [];
    if (!dbs.some((d) => d.name === "lex-offline")) {
      return { entries: [], resources: [], groups: [] };
    }
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("lex-offline");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const storeNames = [...db.objectStoreNames];
    const read = (store) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(store);
        const req = t.objectStore(store).getAll();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    if (storeNames.length === 0) return { entries: [], resources: [], groups: [] };
    return {
      entries: await read("entries"),
      resources: await read("resources"),
      groups: await read("groups"),
    };
  });
}

async function newPage(context) {
  const page = await context.newPage();
  page.on("pageerror", (err) => note("page-error", { message: err.message }));
  return page;
}

async function waitReady(page) {
  await page.waitForFunction(() => window.__lexicon?.ready === true, null, { timeout: 15000 });
}

async function main() {
  const handle = await startServer();
  const base = handle.url;
  const browser = await chromium.launch({ executablePath: findChrome(), headless: true });
  const report = { base, startedAt: new Date().toISOString(), scenarios: {}, notes: log };

  try {
    const context = await browser.newContext();

    // ---------- 1. cold first visit -------------------------------------------
    await clearServerLog(base);
    const page = await newPage(context);
    await page.goto(`${base}/`, { waitUntil: "load" });
    await waitReady(page);
    await page.waitForFunction(() => document.querySelectorAll(".entry-row").length > 0);
    const coldMeter = await page.evaluate(() => window.__lexicon.snapshot());
    const coldRequests = await serverLog(base);
    const coldCache = await cacheUsage(page);
    const coldIdb = await idbEntries(page).catch(() => ({ entries: [], resources: [], groups: [] }));

    // The cold open goes to the reading page and may fetch nothing else. The
    // entry detail page's light size is compared below in scenario 1b.
    report.scenarios.coldVisit = {
      serverRequests: summarizeRequests(coldRequests),
      pageMeter: coldMeter.meter,
      cache: coldCache,
      indexedDbEntries: coldIdb.entries.length,
      serviceWorker: await page.evaluate(() => navigator.serviceWorker.controller?.state || null),
      audioRequested: coldRequests.some((r) => r.path.startsWith("/audio/")),
      detailRequested: coldRequests.some((r) => /^\/api\/entries\/[^/]+$/.test(r.path.split("?")[0])),
    };
    note("cold-visit", {
      browseBytes: coldMeter.meter.browse.bytes,
      saveBytes: coldMeter.meter.save.bytes,
      cacheBytes: coldCache.totalBytes,
    });

    // ---------- 2. light vs detailed entry entrance ----------------------------
    // Fresh page, open one entry's light reading only. Must not pull audio.
    await clearServerLog(base);
    await page.evaluate(() => window.__lexicon.resetMeter());
    await page.goto(`${base}/entry.html?id=abaft`, { waitUntil: "load" });
    await page.waitForFunction(() => window.__lexiconEntry?.ready === true, null, { timeout: 15000 });
    await page.waitForFunction(() => document.getElementById("light-text")?.textContent?.includes("在船尾"));
    const lightMeter = await page.evaluate(() => window.__lexiconEntry.snapshot());
    const lightRequests = await serverLog(base);
    report.scenarios.lightEntry = {
      serverRequests: summarizeRequests(lightRequests),
      pageMeter: lightMeter.meter,
      audioRequested: lightRequests.some((r) => r.path.startsWith("/audio/")),
      detailRequested: lightRequests.some((r) => /^\/api\/entries\/[^/]+$/.test(r.path.split("?")[0])),
    };
    note("light-entry", {
      browseBytes: lightMeter.meter.browse.bytes,
      audioRequested: report.scenarios.lightEntry.audioRequested,
    });

    // Opening the detailed entrance on the same page is allowed to fetch the
    // detailed record and audio descriptors (but not the audio bytes).
    await clearServerLog(base);
    await page.click("#open-detail");
    await page.waitForFunction(() => document.getElementById("full-detail")?.classList.contains("show"));
    const detailRequests = await serverLog(base);
    report.scenarios.detailedEntry = {
      serverRequests: summarizeRequests(detailRequests),
      audioBytesRequested: detailRequests.filter((r) => r.path.startsWith("/audio/")).reduce((n, r) => n + r.bytes, 0),
    };
    note("detailed-entry", { requests: detailRequests.length });

    // ---------- 3. offline save of a group ------------------------------------
    await page.goto(`${base}/`, { waitUntil: "load" });
    await waitReady(page);
    await settleAndClear(base);
    await page.evaluate(() => window.__lexicon.resetMeter());
    await page.click('[data-group-id="g1"] [data-role="save"]');
    await page.waitForFunction(
      () => document.querySelector('[data-group-id="g1"] [data-role="progress"]')?.textContent?.includes("保存完成"),
      null,
      { timeout: 30000 }
    );
    const saveMeter = await page.evaluate(() => window.__lexicon.snapshot());
    const saveRequests = await serverLog(base);
    const saveCache = await cacheUsage(page);
    const saveIdb = await idbEntries(page);

    report.scenarios.groupSave = {
      group: "g1",
      serverRequests: summarizeRequests(saveRequests),
      pageMeter: saveMeter.meter,
      lastSave: saveMeter.lastSave,
      cache: saveCache,
      indexedDb: {
        entries: saveIdb.entries.map((e) => ({ id: e.entryId, status: e.status, confirmedKinds: e.confirmedKinds })),
        resourceCount: saveIdb.resources.length,
      },
    };
    note("group-save", {
      newBytes: saveMeter.lastSave?.newBytes,
      reusedBytes: saveMeter.lastSave?.reusedBytes,
      saveLaneBytes: saveMeter.meter.save.bytes,
    });

    // ---------- 4. interrupted save + resume -----------------------------------
    await page.goto(`${base}/`, { waitUntil: "load" });
    await waitReady(page);
    await settleAndClear(base);
    await page.evaluate(() => window.__lexicon.resetMeter());

    // g2 is not saved yet. Start it and stop once a few entries are confirmed.
    await page.click('[data-group-id="g2"] [data-role="save"]');
    await page.waitForFunction(
      () => {
        const t = document.querySelector('[data-group-id="g2"] [data-role="progress"]');
        if (!t) return false;
        const d = t.querySelector(".bar > span");
        return d && parseFloat(d.style.width) >= 20;
      },
      null,
      { timeout: 20000 }
    );
    await page.click('[data-group-id="g2"] [data-role="stop"]');
    await page.waitForFunction(
      () => document.querySelector('[data-group-id="g2"] [data-role="progress"]')?.textContent?.includes("已中断"),
      null,
      { timeout: 15000 }
    ).catch(async (err) => {
      const prog = await page.evaluate(() => document.querySelector('[data-group-id="g2"] [data-role="progress"]')?.textContent);
      const save = await page.evaluate(() => window.__lexicon.snapshot().lastSave);
      throw new Error(`stop did not settle: progress=${JSON.stringify(prog)} lastSave=${JSON.stringify(save)}`);
    });
    const interruptedCache = await cacheUsage(page);
    const interruptedIdb = await idbEntries(page);
    // The re-render after stop is what turns confirmed entries green; wait for it.
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('[data-group-id="g2"] .entry-row')].some(
          (row) => row.querySelector(".entry-side .state").textContent.trim() === "可离线"
        ),
      null,
      { timeout: 10000 }
    );
    const interruptedRequests = await serverLog(base);
    const interruptedSummary = summarizeRequests(interruptedRequests);
    const g2Partial = interruptedIdb.entries.filter((e) => e.groupId === "g2");
    const g2ConfirmedResources = interruptedIdb.resources.filter((r) => r.groupId === "g2");
    const g2Complete = g2Partial.filter((e) => e.status === "complete");
    const g2PartialEntries = g2Partial.filter((e) => e.status === "partial");

    report.scenarios.interruptedSave = {
      group: "g2",
      serverRequests: interruptedSummary,
      cacheBytesAfterStop: interruptedCache.totalBytes,
      confirmedEntries: g2Complete.map((e) => e.entryId),
      partialEntries: g2PartialEntries.map((e) => ({
        id: e.entryId,
        confirmedKinds: e.confirmedKinds,
        confirmedBytes: e.confirmedBytes,
        totalBytes: e.totalBytes,
      })),
      confirmedResources: g2ConfirmedResources.map((r) => ({ entryId: r.entryId, kind: r.kind, bytes: r.bytes })),
      visibleStates: await page.evaluate(() =>
        [...document.querySelectorAll('[data-group-id="g2"] .entry-row')].map((row) => ({
          id: row.dataset.entryId,
          state: row.querySelector(".entry-side .state").textContent.trim(),
        }))
      ),
      message: await page.evaluate(
        () => document.querySelector('[data-group-id="g2"] [data-role="progress"]')?.textContent
      ),
    };
    note("interrupted-save", {
      confirmed: g2Complete.length,
      partial: g2PartialEntries.length,
      requests: interruptedSummary.count,
      bytes: interruptedSummary.byLane.save.bytes,
    });

    // Resume. Confirmed resources must not be requested again.
    const confirmedBytesBefore =
      g2ConfirmedResources.reduce((n, r) => n + r.bytes, 0);
    await settleAndClear(base);
    await page.evaluate(() => window.__lexicon.resetMeter());
    await page.click('[data-group-id="g2"] [data-role="save"]');
    await page.waitForFunction(
      () => document.querySelector('[data-group-id="g2"] [data-role="progress"]')?.textContent?.includes("保存完成"),
      null,
      { timeout: 30000 }
    );
    const resumeRequests = await serverLog(base);
    const resumeMeter = await page.evaluate(() => window.__lexicon.snapshot());
    const resumeCache = await cacheUsage(page);

    // Which of the already-confirmed URLs were re-requested?
    const confirmedUrls = new Set(
      g2ConfirmedResources.map((r) => r.url)
    );
    const reRequested = resumeRequests.filter((r) => confirmedUrls.has(r.path.split("?")[0]));

    report.scenarios.resumeSave = {
      group: "g2",
      confirmedBytesBefore,
      serverRequests: summarizeRequests(resumeRequests),
      pageMeter: resumeMeter.meter,
      lastSave: resumeMeter.lastSave,
      reRequestedConfirmedResources: reRequested.map((r) => r.path),
      cache: resumeCache,
      allEntriesComplete: (await idbEntries(page)).entries
        .filter((e) => e.groupId === "g2")
        .every((e) => e.status === "complete"),
    };
    note("resume-save", {
      reusedBytes: resumeMeter.lastSave?.reusedBytes,
      newBytes: resumeMeter.lastSave?.newBytes,
      reRequestedConfirmed: reRequested.length,
    });

    // ---------- 5. offline reload ----------------------------------------------
    await page.goto(`${base}/`, { waitUntil: "load" });
    await waitReady(page);
    await context.setOffline(true);
    await settleAndClear(base);
    await page.evaluate(() => window.__lexicon.resetMeter());
    await page.reload({ waitUntil: "load" });
    await waitReady(page);
    await page.waitForFunction(() => document.querySelectorAll(".entry-row").length > 0);
    const offlineList = await page.evaluate(() => ({
      rows: [...document.querySelectorAll(".entry-row")].map((row) => ({
        id: row.dataset.entryId,
        state: row.querySelector(".entry-side .state").textContent.trim(),
      })),
      banner: document.getElementById("net-banner").textContent,
      meter: window.__lexicon.snapshot().meter,
    }));
    const offlineRequestsWhileList = await serverLog(base);

    // Open a saved entry, then a partial/unsaved one.
    await page.goto(`${base}/entry.html?id=abaft`, { waitUntil: "load" });
    await page.waitForFunction(() => window.__lexiconEntry?.ready === true, null, { timeout: 15000 });
    await page.waitForFunction(() => document.getElementById("full-detail")?.classList.contains("show"));
    const savedEntryOffline = await page.evaluate(() => {
      const audioButtons = [...document.querySelectorAll("#audio-row .audio-item")].map((item) => ({
        label: item.querySelector(".a-label").textContent,
        size: item.querySelector(".a-size").textContent,
      }));
      return {
        word: document.getElementById("d-word").textContent,
        phonetic: document.getElementById("d-phonetic").textContent,
        example: document.getElementById("d-example").textContent,
        audioButtons,
        recoverVisible: document.getElementById("recover").classList.contains("show"),
        banner: document.getElementById("net-banner").textContent,
      };
    });

    // Play saved audio from the offline cache and confirm the element loads.
    const audioPlay = await page.evaluate(async () => {
      const cache = await caches.open("lex-offline-v1");
      const hit = await cache.match("/audio/abaft-sentence.m4a");
      if (!hit) return { played: false, reason: "missing from cache" };
      const url = URL.createObjectURL(await hit.blob());
      const audio = new Audio(url);
      audio.muted = true;
      const result = await new Promise((resolve) => {
        audio.onloadedmetadata = () => resolve({ played: true, duration: audio.duration });
        audio.onerror = () => resolve({ played: false, reason: "decode error" });
        setTimeout(() => resolve({ played: audio.readyState > 0, duration: audio.duration }), 3000);
      });
      return { ...result, source: "offline-cache" };
    });
    const savedEntryRequests = await serverLog(base);

    await page.goto(`${base}/entry.html?id=adumbrate`, { waitUntil: "load" });
    await page.waitForFunction(() => window.__lexiconEntry?.ready === true, null, { timeout: 15000 });
    await page.waitForTimeout(600);
    const unsavedOffline = await page.evaluate(() => ({
      lightText: document.getElementById("light-text").textContent.trim(),
      recoverVisible: document.getElementById("recover").classList.contains("show"),
      recoverText: document.getElementById("recover-text").textContent,
      banner: document.getElementById("net-banner").textContent,
    }));
    const unsavedRequests = await serverLog(base);

    report.scenarios.offlineRead = {
      list: offlineList,
      listRequests: { ...summarizeRequests(offlineRequestsWhileList), content: contentRequests(summarizeRequests(offlineRequestsWhileList)) },
      savedEntry: {
        ...savedEntryOffline,
        audio: audioPlay,
        requests: { ...summarizeRequests(savedEntryRequests), content: contentRequests(summarizeRequests(savedEntryRequests)) },
      },
      unsavedEntry: {
        ...unsavedOffline,
        requests: { ...summarizeRequests(unsavedRequests), content: contentRequests(summarizeRequests(unsavedRequests)) },
      },
      serviceWorkerUpdateChecks:
        swUpdateChecks(offlineRequestsWhileList) + swUpdateChecks(savedEntryRequests) + swUpdateChecks(unsavedRequests),
    };
    note("offline-read", {
      savedEntryLoads: savedEntryOffline.phonetic.length > 0 && savedEntryOffline.audioButtons.length > 0,
      audioPlayed: audioPlay.played,
      unsavedHasRecover: unsavedOffline.recoverVisible,
    });

    await context.setOffline(false);

    // ---------- final: cache occupancy by purpose ------------------------------
    const finalCache = await cacheUsage(page);
    report.scenarios.finalCache = finalCache;

    // ---------- consolidated traffic table --------------------------------------
    // Group the save lane by resource kind, across the interrupted run + resume.
    report.scenarios.offlineSaveTraffic = {
      firstGroupSave: {
        group: "g1",
        newBytes: report.scenarios.groupSave.lastSave?.newBytes,
        saveLane: report.scenarios.groupSave.serverRequests.byLane.save,
        breakdown: report.scenarios.groupSave.serverRequests.byKind.save,
      },
      resumedSave: {
        group: "g2",
        alreadyConfirmedBeforeResume: report.scenarios.resumeSave.confirmedBytesBefore,
        reusedBytes: report.scenarios.resumeSave.lastSave?.reusedBytes,
        newBytes: report.scenarios.resumeSave.lastSave?.newBytes,
        saveLane: report.scenarios.resumeSave.serverRequests.byLane.save,
        breakdown: report.scenarios.resumeSave.serverRequests.byKind.save,
        reDownloadedConfirmedResources: report.scenarios.resumeSave.reRequestedConfirmedResources,
      },
      note: "离线保存流量单独计量：只有带 x-offline-fetch 头的请求记入这一条线；已确认的资源在重试时不再请求。",
    };

    const paths = {};
    const addPaths = (summary) => {
      for (const p of summary.paths) {
        const key = p.path.split("?")[0];
        paths[key] = paths[key] || { path: key, lane: p.lane, requests: 0, bytes: 0 };
        paths[key].requests += 1;
        paths[key].bytes += p.bytes;
      }
    };
    addPaths(report.scenarios.groupSave.serverRequests);
    addPaths(report.scenarios.resumeSave.serverRequests);
    report.scenarios.perPathTraffic = Object.values(paths).sort((a, b) => a.lane.localeCompare(b.lane) || b.bytes - a.bytes);

    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
    if (!process.env.VERBOSE) {
      console.log(JSON.stringify(summary(report), null, 2));
    }
    console.log(`\nfull report: ${REPORT_PATH}`);
  } finally {
    await browser.close();
    await handle.close();
  }
}

function summary(report) {
  const s = report.scenarios;
  const pick = (scenario) => ({
    browse: scenario.serverRequests?.byLane?.browse,
    save: scenario.serverRequests?.byLane?.save,
  });
  return {
    coldVisit: {
      ...pick(s.coldVisit),
      serverBrowse: s.coldVisit.serverRequests.byLane.browse,
      audioRequested: s.coldVisit.audioRequested,
      detailRequested: s.coldVisit.detailRequested,
      cacheBytes: s.coldVisit.cache.totalBytes,
      serviceWorker: s.coldVisit.serviceWorker,
    },
    lightEntry: {
      ...pick(s.lightEntry),
      audioRequested: s.lightEntry.audioRequested,
      detailRequested: s.lightEntry.detailRequested,
    },
    detailedEntry: {
      ...pick(s.detailedEntry),
      audioBytesRequested: s.detailedEntry.audioBytesRequested,
    },
    groupSave: {
      ...pick(s.groupSave),
      saveBreakdown: s.groupSave.serverRequests.byKind.save,
      newBytes: s.groupSave.lastSave?.newBytes,
      cacheBytes: s.groupSave.cache.totalBytes,
    },
    interruptedSave: {
      ...pick(s.interruptedSave),
      confirmedEntries: s.interruptedSave.confirmedEntries.length,
      partialEntries: s.interruptedSave.partialEntries,
      message: s.interruptedSave.message,
    },
    resumeSave: {
      ...pick(s.resumeSave),
      reusedBytes: s.resumeSave.lastSave?.reusedBytes,
      newBytes: s.resumeSave.lastSave?.newBytes,
      reRequestedConfirmedResources: s.resumeSave.reRequestedConfirmedResources,
    },
    offlineRead: {
      savedEntry: {
        phonetic: s.offlineRead.savedEntry.phonetic,
        audioItems: s.offlineRead.savedEntry.audioButtons.length,
        audioPlayed: s.offlineRead.savedEntry.audio.played,
        audioDuration: s.offlineRead.savedEntry.audio.duration || null,
        serverRequests: s.offlineRead.savedEntry.requests.content.count,
      },
      unsavedEntry: {
        recoverVisible: s.offlineRead.unsavedEntry.recoverVisible,
        message: s.offlineRead.unsavedEntry.recoverText,
        serverRequests: s.offlineRead.unsavedEntry.requests.content.count,
      },
      listRequests: s.offlineRead.listRequests.content.count,
      serviceWorkerUpdateChecks: s.offlineRead.serviceWorkerUpdateChecks,
      listRows: s.offlineRead.list.rows.length,
      offlineRows: s.offlineRead.list.rows.filter((r) => r.state === "可离线").length,
    },
    offlineSaveTraffic: s.offlineSaveTraffic,
    finalCache: {
      totalBytes: s.finalCache.totalBytes,
      totalResources: s.finalCache.totalResources,
      caches: s.finalCache.caches.map((c) => ({ name: c.name, resources: c.resources, bytes: c.bytes })),
      categories: s.finalCache.categories
        ? {
            shellAndReading:
              s.finalCache.categories.shell.bytes + s.finalCache.categories.reading.bytes,
            detail: s.finalCache.categories.detail.bytes,
            audio: s.finalCache.categories.audio.bytes,
          }
        : null,
    },
    errors: report.notes.filter((n) => n.step === "page-error"),
  };
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
