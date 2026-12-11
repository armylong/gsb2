// Static file server for the lab, plus two bench-only hooks that are disabled
// unless the request explicitly opts in:
//
//   ?bench=1              exposes window.__checkinBench
//   ?inputYield=<ms>      how long the render loop yields between chunks
//                         (default 0; a positive value simulates a slow task
//                         that keeps the main thread busy while keys arrive)
//
// Everything else is served straight from disk. No build step, no dependencies.

import http from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT || 4321);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

// Only these paths may be served, so the lab cannot accidentally expose the
// repo root. Root-level static assets (index.html is handled separately) are
// listed explicitly.
const ALLOWED_PREFIXES = ["/src/", "/fixtures/", "/bench/"];
const ALLOWED_FILES = new Set(["/styles.css", "/favicon.ico"]);

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/") pathname = "/index.html";

    if (pathname === "/index.html") {
      return sendHtml(res, await readIndex(url));
    }
    if (!ALLOWED_FILES.has(pathname) && !ALLOWED_PREFIXES.some((p) => pathname.startsWith(p))) {
      return notFound(res);
    }
    const file = path.join(ROOT, pathname);
    const info = await stat(file).catch(() => null);
    if (!info || !info.isFile()) return notFound(res);

    res.writeHead(200, {
      "content-type": TYPES[path.extname(file)] || "application/octet-stream",
      "content-length": info.size,
      "cache-control": "no-store",
      // The map runs in a module worker; allow same-origin worker scripts.
      "cross-origin-resource-policy": "same-origin",
    });
    createReadStream(file).pipe(res);
  } catch (err) {
    res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
    res.end("server error: " + String(err && err.message ? err.message : err));
  }
});

// Inject the bench hooks into index.html for bench=1 requests only. This keeps
// production markup untouched while letting the harness time phases precisely.
async function readIndex(url) {
  const html = await new Promise((resolve, reject) => {
    const chunks = [];
    createReadStream(path.join(ROOT, "index.html"))
      .on("data", (c) => chunks.push(c))
      .on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
      .on("error", reject);
  });
  if (url.searchParams.get("bench") !== "1") return html;

  const inputYield = Number(url.searchParams.get("inputYield") || 0);
  const prelude = `<script>
window.__labConfig = { bench: true, inputYield: ${Number.isFinite(inputYield) ? inputYield : 0} };
</script>`;
  // Insert right after <head> so config exists before any module runs.
  return html.replace("<head>", "<head>" + prelude);
}

function sendHtml(res, html) {
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(html);
}

function notFound(res) {
  res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  res.end("not found");
}

server.listen(PORT, "127.0.0.1", () => {
  console.log(`seat-checkin lab on http://127.0.0.1:${PORT}/`);
});
