// Service worker.
//
// Saved bytes are served cache-first, always: that is what makes a saved entry
// and its audio work with no network, and what keeps re-reading a saved entry
// from costing traffic. Documents and app code are network-first with a cache
// fallback, so a saved shell is only used when the network is gone.
//
// Every reply is tagged with x-lex-cache so the page can separate hits from
// real traffic.
//
// The worker is registered only when the user first saves something offline,
// so a cold browse never pays for service-worker setup.

const OFFLINE_CACHE = "lex-offline-v1";

const SAVED_FIRST = (path) => path.startsWith("/audio/") || path.startsWith("/api/entries/");

function tag(response, source) {
  if (!response) return response;
  try {
    const headers = new Headers(response.headers);
    headers.set("x-lex-cache", source);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch {
    return response;
  }
}

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

async function fromCache(url) {
  const cache = await caches.open(OFFLINE_CACHE);
  return cache.match(url);
}

async function shellFallback(request) {
  const url = new URL(request.url);
  const cache = await caches.open(OFFLINE_CACHE);
  if (request.mode === "navigate") {
    // Navigation URLs carry ?id=...; the shell page is stored without it.
    return (await cache.match(`${self.location.origin}${url.pathname}`)) ||
      (await cache.match(`${self.location.origin}/`));
  }
  return cache.match(request.url);
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const savedFirst = SAVED_FIRST(url.pathname);

  event.respondWith(
    (async () => {
      if (savedFirst) {
        const saved = await fromCache(request.url);
        if (saved) return tag(saved, "hit");
        try {
          return tag(await fetch(request), "miss");
        } catch (err) {
          return tag(new Response("offline", { status: 503 }), "miss");
        }
      }

      try {
        return tag(await fetch(request), "miss");
      } catch (err) {
        // Documents and app code fall back to the saved shell only when the
        // network is gone. Offline API reads (e.g. /api/reading) use the saved
        // copy directly so the list renders offline.
        const path = url.pathname;
        const offlineApiCopy = path === "/api/reading" ? await fromCache(request.url) : null;
        if (offlineApiCopy) return tag(offlineApiCopy, "hit");
        const shell = await shellFallback(request);
        if (shell) return tag(shell, "hit");
        return tag(new Response("offline", { status: 503 }), "miss");
      }
    })()
  );
});
