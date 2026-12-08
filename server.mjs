import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, "public");
const AUDIO_DIR = path.join(PUBLIC_DIR, "audio");
const DATA_FILE = path.join(ROOT, "data", "entries.json");

const DATA = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
const ENTRY_BY_ID = new Map(DATA.entries.map((e) => [e.id, e]));

// Simulated slow link for offline-save traffic only. Cold browsing is never
// delayed, so measurements of the reading entrance stay realistic.
const saveDelayAudioMs = () => Number(process.env.LEX_SAVE_DELAY_AUDIO_MS || 0);

const AUDIO_TYPE = "audio/mp4";
const STATIC_FILES = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/entry.html", ["entry.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/entry.js", ["entry.js", "text/javascript; charset=utf-8"]],
  ["/offline-store.js", ["offline-store.js", "text/javascript; charset=utf-8"]],
  ["/meter.js", ["meter.js", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/sw.js", ["sw.js", "text/javascript; charset=utf-8"]],
]);

const fileSize = (file) => fs.statSync(file).size;

function audioInfo(entryId) {
  return {
    word: {
      url: `/audio/${entryId}-word.m4a`,
      bytes: fileSize(path.join(AUDIO_DIR, `${entryId}-word.m4a`)),
    },
    sentence: {
      url: `/audio/${entryId}-sentence.m4a`,
      bytes: fileSize(path.join(AUDIO_DIR, `${entryId}-sentence.m4a`)),
    },
  };
}

const READING_URL = (id) => `/api/entries/${id}/reading`;
const DETAIL_URL = (id) => `/api/entries/${id}`;

// Light reading: exactly what a reader needs to read this entry's title and
// gloss. The phonetic, example and audio bytes are not included. Sizes of the
// detailed resources are included as plain numbers so the detail gate can
// state its cost without fetching anything.
function readingEntryBody(entry) {
  const audio = audioInfo(entry.id);
  return {
    id: entry.id,
    title: entry.title,
    reading: entry.reading,
    readingDetail: entry.readingDetail,
    group: entry.group,
    cost: {
      detailBytes: jsonBytes(detailBody(entry)) - 0,
      wordBytes: audio.word.bytes,
      sentenceBytes: audio.sentence.bytes,
    },
  };
}

// Detailed pronunciation: full record plus audio descriptors. Separate from
// the light reading so opening the reading view never pays for it.
function detailBody(entry) {
  const audio = audioInfo(entry.id);
  return {
    id: entry.id,
    title: entry.title,
    reading: entry.reading,
    readingDetail: entry.readingDetail,
    partOfSpeech: entry.partOfSpeech,
    phonetic: entry.phonetic,
    meaning: entry.meaning,
    example: entry.example,
    translation: entry.translation,
    group: entry.group,
    audio,
  };
}

function jsonBytes(body) {
  return Buffer.byteLength(JSON.stringify(body));
}

function readingListBody() {
  return {
    title: DATA.title,
    description: DATA.description,
    groups: DATA.groups.map((g) => ({ id: g.id, name: g.name, entryIds: g.entryIds })),
    entries: DATA.entries.map((e) => ({
      id: e.id,
      title: e.title,
      reading: e.reading,
      group: e.group,
    })),
  };
}

function groupBody(group) {
  const entries = group.entryIds.map((id) => {
    const entry = ENTRY_BY_ID.get(id);
    const light = readingEntryBody(entry);
    const detail = detailBody(entry);
    const audio = audioInfo(id);
    const resources = [
      { kind: "reading", url: READING_URL(id), bytes: jsonBytes(light) },
      { kind: "detail", url: DETAIL_URL(id), bytes: jsonBytes(detail) },
      { kind: "word", url: audio.word.url, bytes: audio.word.bytes },
      { kind: "sentence", url: audio.sentence.url, bytes: audio.sentence.bytes },
    ];
    return {
      id,
      title: entry.title,
      reading: entry.reading,
      resources,
      bytes: resources.reduce((sum, r) => sum + r.bytes, 0),
    };
  });
  return {
    id: group.id,
    name: group.name,
    entries,
    totalBytes: entries.reduce((sum, e) => sum + e.bytes, 0),
  };
}

// ---- static metadata -------------------------------------------------------------
// Everything is no-store: the browser's HTTP cache must not blur the line
// between "did this page really download it" and "was it already saved into
// the explicit offline cache". The service worker + Cache Storage are the only
// offline layer.
const staticMeta = new Map();
for (const [route, [name, type]] of STATIC_FILES) {
  const body = fs.readFileSync(path.join(PUBLIC_DIR, name));
  staticMeta.set(route, {
    body,
    type,
    etag: `"${createHash("sha1").update(body).digest("hex")}"`,
  });
}

const audioMeta = new Map();
for (const entry of DATA.entries) {
  for (const suffix of ["word", "sentence"]) {
    const route = `/audio/${entry.id}-${suffix}.m4a`;
    const body = fs.readFileSync(path.join(AUDIO_DIR, `${entry.id}-${suffix}.m4a`));
    audioMeta.set(route, { body, etag: `"${createHash("sha1").update(body).digest("hex")}"` });
  }
}

// ---- request log -----------------------------------------------------------------
let logSeq = 0;
let requestLog = [];

function record(req, res, status, bytes) {
  if (req.url.startsWith("/api/_")) return;
  if (res.destroyed) return; // client aborted (e.g. user stopped an offline save)
  requestLog.push({
    seq: ++logSeq,
    method: req.method,
    path: req.url,
    status,
    bytes,
    lane: req.headers["x-offline-fetch"] === "1" ? "save" : "browse",
    at: Date.now(),
  });
}

function sendJson(req, res, status, payload, extra = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(body.length),
    "cache-control": "no-store",
    ...extra,
  });
  res.end(body);
  record(req, res, status, body.length);
  return true;
}

function sendBody(req, res, status, body, headers) {
  res.writeHead(status, { ...headers, "content-length": String(body.length) });
  res.end(req.method === "HEAD" ? undefined : body);
  record(req, res, status, req.method === "HEAD" ? 0 : body.length);
  return true;
}

function handleStatic(req, res) {
  const meta = staticMeta.get(req.url.split("?")[0]);
  if (!meta) return false;
  return sendBody(req, res, 200, meta.body, {
    "content-type": meta.type,
    "cache-control": "no-store",
    etag: meta.etag,
  });
}

function handleAudio(req, res) {
  const meta = audioMeta.get(req.url.split("?")[0]);
  if (!meta) return false;
  const base = {
    "content-type": AUDIO_TYPE,
    "accept-ranges": "bytes",
    "cache-control": "no-store",
    etag: meta.etag,
  };
  const range = req.headers["range"];
  if (range) {
    const m = /^bytes=(\d+)-(\d*)$/.exec(range);
    if (m) {
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), meta.body.length - 1) : meta.body.length - 1;
      if (start <= end && start < meta.body.length) {
        const chunk = meta.body.subarray(start, end + 1);
        res.writeHead(206, {
          ...base,
          "content-range": `bytes ${start}-${end}/${meta.body.length}`,
          "content-length": String(chunk.length),
        });
        res.end(chunk);
        record(req, res, 206, chunk.length);
        return true;
      }
    }
  }
  return sendBody(req, res, 200, meta.body, base);
}

function handleApi(req, res) {
  const url = new URL(req.url, "http://localhost");
  const p = url.pathname;

  if (p === "/api/reading") return sendJson(req, res, 200, readingListBody());

  const lightMatch = /^\/api\/entries\/([^/]+)\/reading$/.exec(p);
  if (lightMatch) {
    const entry = ENTRY_BY_ID.get(decodeURIComponent(lightMatch[1]));
    if (!entry) return sendJson(req, res, 404, { error: "entry not found" });
    return sendJson(req, res, 200, readingEntryBody(entry));
  }

  const detailMatch = /^\/api\/entries\/([^/]+)$/.exec(p);
  if (detailMatch) {
    const entry = ENTRY_BY_ID.get(decodeURIComponent(detailMatch[1]));
    if (!entry) return sendJson(req, res, 404, { error: "entry not found" });
    return sendJson(req, res, 200, detailBody(entry));
  }

  const groupMatch = /^\/api\/groups\/([^/]+)$/.exec(p);
  if (groupMatch) {
    const group = DATA.groups.find((g) => g.id === groupMatch[1]);
    if (!group) return sendJson(req, res, 404, { error: "group not found" });
    return sendJson(req, res, 200, groupBody(group));
  }

  if (p === "/api/_requests") {
    if (req.method === "DELETE") {
      requestLog = [];
      return sendJson(req, res, 200, { ok: true });
    }
    return sendJson(req, res, 200, { requests: requestLog, count: requestLog.length });
  }

  if (p === "/api/_health") return sendJson(req, res, 200, { ok: true });

  return sendJson(req, res, 404, { error: "not found" });
}

function dispatch(req, res) {
  if (req.destroyed || res.destroyed) return;
  try {
    if (req.method === "GET" || req.method === "HEAD") {
      if (handleStatic(req, res)) return;
      if (handleAudio(req, res)) return;
      handleApi(req, res);
      return;
    }
    if (req.method === "DELETE" && req.url === "/api/_requests") {
      handleApi(req, res);
      return;
    }
    sendJson(req, res, 405, { error: "method not allowed" });
  } catch (err) {
    console.error("request failed", req.method, req.url, err);
    if (!res.headersSent) sendJson(req, res, 500, { error: "internal error" });
  }
}

export function createServer() {
  return http.createServer((req, res) => {
    const saveLane = req.headers["x-offline-fetch"] === "1";
    const isAudioSave = saveLane && req.url.startsWith("/audio/");
    const delay = saveDelayAudioMs();
    if (isAudioSave && delay > 0) {
      setTimeout(() => dispatch(req, res), delay);
      return;
    }
    dispatch(req, res);
  });
}

export function startServer({ port = 0, host = "127.0.0.1" } = {}) {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const { port: actual } = server.address();
      resolve({
        server,
        port: actual,
        url: `http://${host}:${actual}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const handle = await startServer({ port: Number(process.env.PORT || 4173) });
  console.log(`lexicon server listening at ${handle.url}`);
}
