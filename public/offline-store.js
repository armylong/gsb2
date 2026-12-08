// Offline store.
//
// Two layers:
//  - Cache Storage ("lex-offline-v1") holds the actual bytes.
//  - IndexedDB ("lex-offline") holds a record per resource/entry/group.
//
// A resource is "confirmed" only when its record exists AND its URL is present
// in Cache Storage. Save retries skip confirmed resources entirely, so an
// interrupted run never re-downloads what already landed.
//
// Nothing here is called on a cold open. Cold browsing reads only
// /api/reading plus the small page shell.

import { meteredFetch } from "./meter.js";

export const OFFLINE_CACHE = "lex-offline-v1";
export const DB_NAME = "lex-offline";
export const DB_VERSION = 1;

const SAVE_HEADERS = { "x-offline-fetch": "1", "x-phase": "save" };


// Bytes needed to open /entry.html and read saved entries while offline.
// /api/reading is seeded here too so the offline list renders.
export const SHELL_URLS = [
  "/",
  "/entry.html",
  "/styles.css",
  "/app.js",
  "/entry.js",
  "/offline-store.js",
  "/meter.js",
  "/api/reading",
];

let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("resources")) {
        db.createObjectStore("resources", { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains("entries")) {
        db.createObjectStore("entries", { keyPath: "entryId" });
      }
      if (!db.objectStoreNames.contains("groups")) {
        db.createObjectStore("groups", { keyPath: "groupId" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function request(storeName, mode, fn) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(storeName, mode);
        const store = t.objectStore(storeName);
        let req;
        try {
          req = fn(store);
        } catch (err) {
          reject(err);
          return;
        }
        t.oncomplete = () => resolve(req?.result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      })
  );
}

export const getEntryRecord = (entryId) => request("entries", "readonly", (s) => s.get(entryId));
export const getAllEntryRecords = () => request("entries", "readonly", (s) => s.getAll());
export const getAllGroupRecords = () => request("groups", "readonly", (s) => s.getAll());
export const getResourcesForEntry = (entryId) =>
  request("resources", "readonly", (s) => s.getAll()).then((all) =>
    (all || []).filter((r) => r.entryId === entryId)
  );
export const putResourceRecord = (record) => request("resources", "readwrite", (s) => s.put(record));
export const putEntryRecord = (record) => request("entries", "readwrite", (s) => s.put(record));
export const putGroupRecord = (record) => request("groups", "readwrite", (s) => s.put(record));

export async function clearGroupData(groupId) {
  const db = await openDb();
  const urlsToEvict = [];
  await new Promise((resolve, reject) => {
    const t = db.transaction(["resources", "entries", "groups"], "readwrite");
    const resStore = t.objectStore("resources");
    const entStore = t.objectStore("entries");
    const grpStore = t.objectStore("groups");
    const allReq = resStore.getAll();
    allReq.onsuccess = () => {
      for (const rec of allReq.result) {
        if (rec.groupId !== groupId) continue;
        urlsToEvict.push(rec.url);
        resStore.delete(rec.key);
      }
    };
    const entReq = entStore.getAll();
    entReq.onsuccess = () => {
      for (const rec of entReq.result) if (rec.groupId === groupId) entStore.delete(rec.entryId);
    };
    grpStore.delete(groupId);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
  // Drop the bytes too; otherwise the cache keeps occupying space for records
  // that no longer exist.
  const cache = await caches.open(OFFLINE_CACHE);
  for (const url of urlsToEvict) await cache.delete(url);
}

export async function clearAllOffline() {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const t = db.transaction(["resources", "entries", "groups"], "readwrite");
    t.objectStore("resources").clear();
    t.objectStore("entries").clear();
    t.objectStore("groups").clear();
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
  for (const name of await caches.keys()) {
    if (name.startsWith("lex-")) await caches.delete(name);
  }
}

export function resourceKey(entryId, kind) {
  return `${entryId}::${kind}`;
}

async function cacheHas(url) {
  const cache = await caches.open(OFFLINE_CACHE);
  return Boolean(await cache.match(url));
}

async function cacheStore(url, buffer, contentType) {
  const cache = await caches.open(OFFLINE_CACHE);
  await cache.put(
    url,
    new Response(buffer, {
      status: 200,
      headers: {
        "content-type": contentType || "application/octet-stream",
        "content-length": String(buffer.byteLength),
      },
    })
  );
}

// An entry is offline-usable only when every one of its resources is both
// recorded and still present in the cache. This check is local (never hits
// the network), so it works while offline.
export async function entryState(entryId) {
  const entryRec = await getEntryRecord(entryId);
  if (!entryRec) return { status: "none", confirmed: [], missing: [], entryRec: null };
  const resources = await getResourcesForEntry(entryId);
  const confirmed = [];
  const missing = [];
  for (const res of entryRec.resources || []) {
    const rec = resources.find((r) => r.kind === res.kind);
    if (rec?.confirmed && (await cacheHas(res.url))) confirmed.push(res.kind);
    else missing.push(res.kind);
  }
  const status =
    missing.length === 0 && confirmed.length > 0 ? "complete" : confirmed.length ? "partial" : "none";
  return { status, confirmed, missing, entryRec };
}

export async function offlineSummary() {
  const records = await getAllEntryRecords();
  const states = {};
  for (const rec of records) {
    const state = await entryState(rec.entryId);
    states[rec.entryId] = {
      status: state.status,
      confirmed: state.confirmed,
      missing: state.missing,
      groupId: rec.groupId,
      title: rec.title,
      totalBytes: rec.totalBytes || 0,
      confirmedBytes: (rec.resources || [])
        .filter((r) => state.confirmed.includes(r.kind))
        .reduce((sum, r) => sum + (r.bytes || 0), 0),
    };
  }
  return states;
}

// Cache the bytes needed to open the app offline (documents, code, list).
// Safe to call repeatedly; nothing that is already cached is fetched again.
export async function ensureShell(signal, onProgress) {
  for (const url of SHELL_URLS) {
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    if (await cacheHas(url)) continue;
    // The document itself is already in the browser's document cache; only
    // fetch it if a local cache copy is truly missing.
    const res = await meteredFetch(url, { headers: SAVE_HEADERS, signal });
    if (!res.ok) throw new Error(`shell ${url} -> ${res.status}`);
    const buffer = await res.arrayBuffer();
    await cacheStore(url, buffer, res.headers.get("content-type") || "");
    onProgress?.({ type: "shell", url, bytes: buffer.byteLength });
  }
}

export async function saveEntry(entry, groupId, { signal, onProgress } = {}) {
  const cache = await caches.open(OFFLINE_CACHE);
  const prior = await getResourcesForEntry(entry.id);
  const confirmedKinds = [];
  for (const res of entry.resources) {
    const rec = prior.find((r) => r.kind === res.kind);
    if (rec?.confirmed && (await cache.match(res.url))) confirmedKinds.push(res.kind);
  }
  const reusedBytes = entry.resources
    .filter((r) => confirmedKinds.includes(r.kind))
    .reduce((sum, r) => sum + (r.bytes || 0), 0);

  let newBytes = 0;
  try {
    for (const res of entry.resources) {
      if (confirmedKinds.includes(res.kind)) continue;
      if (signal?.aborted) throw new DOMException("aborted", "AbortError");
      const response = await meteredFetch(res.url, { headers: SAVE_HEADERS, signal });
      if (!response.ok) throw new Error(`save ${res.url} -> ${response.status}`);
      const buffer = await response.arrayBuffer();
      await cacheStore(res.url, buffer, response.headers.get("content-type") || "");
      await putResourceRecord({
        key: resourceKey(entry.id, res.kind),
        entryId: entry.id,
        groupId,
        kind: res.kind,
        url: res.url,
        expectedBytes: res.bytes,
        bytes: buffer.byteLength,
        confirmed: true,
        confirmedAt: Date.now(),
      });
      confirmedKinds.push(res.kind);
      newBytes += buffer.byteLength;
      onProgress?.({
        type: "resource",
        entryId: entry.id,
        title: entry.title,
        kind: res.kind,
        bytes: buffer.byteLength,
        confirmedKinds: [...confirmedKinds],
        totalResources: entry.resources.length,
      });
    }
  } catch (err) {
    // Interrupted part-way through this entry: record what did land as a
    // partial entry, so the list can show it as usable and a retry can skip
    // these confirmed resources.
    if (confirmedKinds.length > 0) {
      const confirmedBytes = entry.resources
        .filter((r) => confirmedKinds.includes(r.kind))
        .reduce((sum, r) => sum + (r.bytes || 0), 0);
      await putEntryRecord({
        entryId: entry.id,
        groupId,
        title: entry.title,
        status: "partial",
        resources: entry.resources,
        confirmedKinds,
        totalBytes: entry.bytes,
        confirmedBytes,
        updatedAt: Date.now(),
      });
      onProgress?.({
        type: "entry",
        entryId: entry.id,
        title: entry.title,
        status: "partial",
        confirmedKinds: [...confirmedKinds],
        confirmedBytes,
        totalBytes: entry.bytes,
        newBytes,
        reusedBytes,
      });
    }
    throw err;
  }

  const confirmedBytes = entry.resources
    .filter((r) => confirmedKinds.includes(r.kind))
    .reduce((sum, r) => sum + (r.bytes || 0), 0);
  const status = confirmedKinds.length === entry.resources.length ? "complete" : "partial";
  await putEntryRecord({
    entryId: entry.id,
    groupId,
    title: entry.title,
    status,
    resources: entry.resources,
    confirmedKinds,
    totalBytes: entry.bytes,
    confirmedBytes,
    updatedAt: Date.now(),
  });
  const result = {
    entryId: entry.id,
    title: entry.title,
    status,
    confirmedKinds,
    confirmedBytes,
    totalBytes: entry.bytes,
    newBytes,
    reusedBytes,
  };
  onProgress?.({ type: "entry", ...result });
  return result;
}

export async function fetchGroupManifest(groupId, { signal, onProgress } = {}) {
  const res = await meteredFetch(`/api/groups/${groupId}`, { headers: SAVE_HEADERS, signal });
  if (!res.ok) throw new Error(`group manifest -> ${res.status}`);
  const buffer = await res.arrayBuffer();
  onProgress?.({ type: "manifest", bytes: buffer.byteLength });
  return JSON.parse(new TextDecoder().decode(buffer));
}

// Save a whole group. Interruption (stop button or network failure) leaves
// completed entries and every confirmed resource of the in-flight entry in
// place; calling again resumes from exactly that state.
export async function saveGroup(groupId, { signal, onProgress } = {}) {
  await ensureShell(signal, onProgress);
  const manifest = await fetchGroupManifest(groupId, { signal, onProgress });
  await putGroupRecord({
    groupId,
    name: manifest.name,
    entryIds: manifest.entries.map((e) => e.id),
    totalBytes: manifest.totalBytes,
    startedAt: Date.now(),
  });
  onProgress?.({ type: "group-start", groupId, manifest });

  const results = [];
  for (const entry of manifest.entries) {
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    onProgress?.({ type: "entry-start", entryId: entry.id, title: entry.title, groupId });
    results.push(await saveEntry(entry, groupId, { signal, onProgress }));
  }
  const completed = {
    groupId,
    name: manifest.name,
    entryIds: manifest.entries.map((e) => e.id),
    totalBytes: manifest.totalBytes,
    completedAt: Date.now(),
  };
  await putGroupRecord(completed);
  const payload = {
    type: "group-complete",
    groupId,
    manifest,
    results,
    newBytes: results.reduce((n, r) => n + r.newBytes, 0),
    reusedBytes: results.reduce((n, r) => n + r.reusedBytes, 0),
  };
  onProgress?.(payload);
  return payload;
}

// Actual bytes held in Cache Storage, grouped by purpose.
export async function measureCache() {
  const categories = {
    shell: { resources: 0, bytes: 0, files: [] },
    reading: { resources: 0, bytes: 0, files: [] },
    detail: { resources: 0, bytes: 0, files: [] },
    audio: { resources: 0, bytes: 0, files: [] },
  };
  const cachesReport = [];
  for (const name of [OFFLINE_CACHE]) {
    const cache = await caches.open(name);
    const keys = await cache.keys();
    let bytes = 0;
    const files = [];
    for (const req of keys) {
      const response = await cache.match(req);
      const len = response ? (await response.arrayBuffer()).byteLength : 0;
      bytes += len;
      const path = new URL(req.url).pathname;
      let category = "shell";
      if (path === "/api/reading") category = "reading";
      else if (path.startsWith("/api/entries/")) category = "detail";
      else if (path.startsWith("/audio/")) category = "audio";
      categories[category].resources += 1;
      categories[category].bytes += len;
      categories[category].files.push({ path, bytes: len });
      files.push({ path, bytes: len });
    }
    cachesReport.push({ name, resources: keys.length, bytes, files });
  }
  let estimate = null;
  if (navigator.storage?.estimate) {
    const e = await navigator.storage.estimate();
    estimate = { usage: e.usage, quota: e.quota };
  }
  return {
    totalResources: cachesReport.reduce((n, c) => n + c.resources, 0),
    totalBytes: cachesReport.reduce((n, c) => n + c.bytes, 0),
    categories,
    caches: cachesReport,
    estimate,
  };
}
