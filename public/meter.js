// Two-lane traffic meter.
//
//  browse lane: what the page reads just to show something (list, light reading)
//  save lane:   what was fetched only because the user chose offline saving
//
// Responses served with x-lex-cache: hit came from the service worker's offline
// cache and are not counted as network traffic.
//
// Page-level files (HTML/CSS/JS) load before this module runs, so they are read
// once from the performance timeline: transferSize is 0 for cache/sw hits.

export const meterState = {
  browse: { requests: 0, bytes: 0 },
  save: {
    requests: 0,
    bytes: 0,
    byKind: { shell: 0, reading: 0, manifest: 0, detail: 0, word: 0, sentence: 0 },
  },
  cacheHits: 0,
  failures: 0,
  seeded: false,
};

const SHELL_PATHS = new Set([
  "/",
  "/index.html",
  "/entry.html",
  "/styles.css",
  "/app.js",
  "/entry.js",
  "/offline-store.js",
  "/meter.js",
  "/sw.js",
]);

export function resetMeter() {
  meterState.browse = { requests: 0, bytes: 0 };
  meterState.save = {
    requests: 0,
    bytes: 0,
    byKind: { shell: 0, reading: 0, manifest: 0, detail: 0, word: 0, sentence: 0 },
  };
  meterState.cacheHits = 0;
  meterState.failures = 0;
}

// Count the page's own shell loads (HTML/CSS/JS) as browse traffic.
export function seedFromPerformance() {
  if (meterState.seeded || typeof performance === "undefined") return;
  meterState.seeded = true;
  const seen = new Set();

  // The document itself is a navigation entry, not a resource entry.
  const nav = performance.getEntriesByType("navigation")[0];
  if (nav) {
    const bytes = Math.max(0, nav.transferSize || 0);
    if (bytes > 0) {
      seen.add(location.pathname);
      meterState.browse.requests += 1;
      meterState.browse.bytes += bytes;
    }
  }

  for (const e of performance.getEntriesByType("resource")) {
    try {
      const url = new URL(e.name);
      if (url.origin !== location.origin || !SHELL_PATHS.has(url.pathname)) continue;
      if (seen.has(url.pathname)) continue;
      seen.add(url.pathname);
      const bytes = Math.max(0, e.transferSize || 0);
      if (bytes === 0) continue; // came from cache or service worker
      meterState.browse.requests += 1;
      meterState.browse.bytes += bytes;
    } catch {
      /* ignore */
    }
  }
}

// An explicit offline-save request is the only thing allowed into the save lane.
export function isSaveRequest(init) {
  const headers = init?.headers;
  if (!headers) return false;
  const read = (k, v) => String(k).toLowerCase() === "x-offline-fetch" && String(v) === "1";
  if (headers instanceof Headers) return headers.get("x-offline-fetch") === "1";
  if (Array.isArray(headers)) return headers.some(([k, v]) => read(k, v));
  return Object.entries(headers).some(([k, v]) => read(k, v));
}

// What an offline-save request is for; drives the save-lane breakdown.
export function classify(url) {
  const path = new URL(url, location.href).pathname;
  if (path === "/api/reading") return "reading";
  if (path.startsWith("/api/groups/")) return "manifest";
  if (/^\/api\/entries\/[^/]+\/reading$/.test(path)) return "reading";
  if (/^\/api\/entries\/[^/]+$/.test(path)) return "detail";
  if (path.endsWith("-word.m4a")) return "word";
  if (path.endsWith("-sentence.m4a")) return "sentence";
  return "shell";
}

// Fetch wrapper that measures the response bytes and books them in one lane.
export async function meteredFetch(url, init) {
  const save = isSaveRequest(init);
  const lane = save ? meterState.save : meterState.browse;
  let response;
  try {
    response = await fetch(url, init);
  } catch (err) {
    if (err?.name !== "AbortError") meterState.failures += 1;
    throw err;
  }
  const fromCache = response.headers.get("x-lex-cache") === "hit";
  if (fromCache) {
    meterState.cacheHits += 1;
    return response;
  }
  if (!response.ok) {
    meterState.failures += 1;
    return response;
  }
  let bytes = 0;
  try {
    bytes = (await response.clone().arrayBuffer()).byteLength;
  } catch {
    return response;
  }
  lane.requests += 1;
  lane.bytes += bytes;
  if (save) {
    const kind = classify(url);
    meterState.save.byKind[kind] = (meterState.save.byKind[kind] || 0) + bytes;
  }
  return response;
}

export function meterSnapshot() {
  return JSON.parse(JSON.stringify(meterState));
}

export function formatBytes(n) {
  if (!n) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}
