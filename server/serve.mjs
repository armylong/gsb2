#!/usr/bin/env node
/**
 * 展馆票务嵌入演示 —— 本地双站点服务器（零依赖）
 *
 *   主站（票务说明外页）   http://127.0.0.1:8101/
 *   楼层导览站（嵌入来源） http://127.0.0.1:8102/floor.html
 *
 * 两个端口 = 两个独立 origin，用于真实模拟跨站 iframe + postMessage。
 * 内置可调节的网络延迟控制（仅绑定 127.0.0.1）：
 *   GET  http://127.0.0.1:8102/__control          查看当前延迟配置
 *   POST http://127.0.0.1:8102/__control         合并更新，例如
 *        {"entryDelayMs":1400,"floorDelays":{"1":1800,"2":220,"3":160}}
 *   POST http://127.0.0.1:8102/__control/reset   恢复默认
 *
 * 也可用环境变量设置默认延迟：
 *   ENTRY_DELAY_MS / ENTRY_ASSET_DELAY_MS / FLOOR_DELAY_MS /
 *   FLOOR1_DELAY_MS / FLOOR2_DELAY_MS / FLOOR3_DELAY_MS / MAIN_DELAY_MS
 */

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const MAIN_ROOT = path.join(REPO_ROOT, 'sites', 'main');
const FLOOR_ROOT = path.join(REPO_ROOT, 'sites', 'floor');

const HOST = process.env.HOST || '127.0.0.1';
const MAIN_PORT = Number(process.env.MAIN_PORT || 8101);
const FLOOR_PORT = Number(process.env.FLOOR_PORT || 8102);

const envInt = (name, fallback) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
};

const DEFAULTS = {
  // 嵌入入口文档 / 入口静态资源的人为延迟（模拟来源站启动慢）
  entryDelayMs: envInt('ENTRY_DELAY_MS', 250),
  entryAssetDelayMs: envInt('ENTRY_ASSET_DELAY_MS', 120),
  // 楼层详情接口的基础延迟与按楼层覆盖（用于制造旧楼层晚到竞态）
  floorDelayMs: envInt('FLOOR_DELAY_MS', 350),
  floorDelays: {
    1: envInt('FLOOR1_DELAY_MS', 900),
    2: envInt('FLOOR2_DELAY_MS', 220),
    3: envInt('FLOOR3_DELAY_MS', 160),
  },
  // 主站一般不制造延迟（首屏走主站自己的包，要求即时可读）
  mainDelayMs: envInt('MAIN_DELAY_MS', 0),
};

// 运行期可变控制状态（录制脚本每个场景前重置/覆盖）
const control = structuredClone(DEFAULTS);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const ts = () => new Date().toISOString().slice(11, 23);

function logLine(site, tag, msg) {
  console.log(`${ts()} [${site}:${tag}] ${msg}`);
}

function sendBytes(res, status, body, contentType, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendJson(res, status, obj) {
  sendBytes(res, status, JSON.stringify(obj), 'application/json; charset=utf-8');
}

function readBody(req, limit = 1 << 20) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {'main'|'floor'} site
 */
function createHandler(site) {
  const root = site === 'main' ? MAIN_ROOT : FLOOR_ROOT;
  const siteName = site === 'main' ? 'MAIN' : 'FLOOR';

  return async function handler(req, res) {
    res.on('error', () => {}); // 客户端中止（如超时后移除 iframe）时不炸进程
    const url = new URL(req.url, `http://${req.headers.host || HOST}`);
    const pathname = decodeURIComponent(url.pathname);
    const started = Date.now();

    try {
      // ---------- 楼层站：延迟控制接口 ----------
      if (site === 'floor' && pathname === '/__control' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, control: structuredClone(control), defaults: DEFAULTS });
      }
      if (site === 'floor' && pathname === '/__control/reset' && req.method === 'POST') {
        Object.keys(control).forEach((k) => delete control[k]);
        Object.assign(control, structuredClone(DEFAULTS));
        logLine(siteName, 'CONTROL', 'latency reset to defaults');
        return sendJson(res, 200, { ok: true, control: structuredClone(control) });
      }
      if (site === 'floor' && pathname === '/__control' && req.method === 'POST') {
        const raw = await readBody(req);
        const patch = raw ? JSON.parse(raw) : {};
        if (Number.isFinite(Number(patch.entryDelayMs)) && Number(patch.entryDelayMs) >= 0) {
          control.entryDelayMs = Number(patch.entryDelayMs);
        }
        if (Number.isFinite(Number(patch.entryAssetDelayMs)) && Number(patch.entryAssetDelayMs) >= 0) {
          control.entryAssetDelayMs = Number(patch.entryAssetDelayMs);
        }
        if (Number.isFinite(Number(patch.floorDelayMs)) && Number(patch.floorDelayMs) >= 0) {
          control.floorDelayMs = Number(patch.floorDelayMs);
        }
        if (patch.floorDelays && typeof patch.floorDelays === 'object') {
          for (const [k, v] of Object.entries(patch.floorDelays)) {
            if (Number.isFinite(Number(v)) && Number(v) >= 0) control.floorDelays[String(k)] = Number(v);
          }
        }
        logLine(siteName, 'CONTROL', `latency updated -> ${JSON.stringify(control)}`);
        return sendJson(res, 200, { ok: true, control: structuredClone(control) });
      }

      if (pathname === '/__health') {
        return sendJson(res, 200, { ok: true, site, port: site === 'main' ? MAIN_PORT : FLOOR_PORT, time: Date.now() });
      }

      // ---------- 楼层站：楼层详情 API（第三段网络） ----------
      if (site === 'floor' && /^\/api\/floor\/[^/]+$/.test(pathname)) {
        const id = pathname.split('/').pop();
        const waitMs = control.floorDelays[id] ?? control.floorDelayMs ?? 0;
        if (waitMs > 0) await delay(waitMs);
        if (req.destroyed || res.destroyed) return;
        const file = path.join(FLOOR_ROOT, 'data', `floor-${id}.json`);
        let body;
        try {
          body = await readFile(file);
        } catch {
          logLine(siteName, 'FLOOR', `GET ${pathname} -> 404 (${Date.now() - started}ms, delay ${waitMs}ms)`);
          return sendJson(res, 404, { error: 'floor not found', id });
        }
        logLine(siteName, 'FLOOR', `GET ${pathname} -> 200 ${body.length}B delay=${waitMs}ms total=${Date.now() - started}ms`);
        return sendBytes(res, 200, body, MIME['.json']);
      }

      // ---------- 静态资源 ----------
      let rel = pathname;
      if (rel === '/') rel = site === 'floor' ? '/floor.html' : '/index.html';
      const filePath = path.normalize(path.join(root, rel));
      if (!filePath.startsWith(root + path.sep) && filePath !== root) {
        logLine(siteName, 'STATIC', `GET ${pathname} -> 403 path traversal blocked`);
        return sendBytes(res, 403, 'Forbidden', 'text/plain; charset=utf-8');
      }

      if (!existsSync(filePath) || !statSync(filePath).isFile()) {
        logLine(siteName, 'STATIC', `GET ${pathname} -> 404`);
        return sendBytes(res, 404, 'Not Found', 'text/plain; charset=utf-8');
      }

      // 按资源类型套用延迟画像
      let waitMs = 0;
      let tag = 'STATIC';
      if (site === 'main') {
        waitMs = control.mainDelayMs;
        tag = 'MAIN';
      } else if (pathname === '/floor.html') {
        waitMs = control.entryDelayMs;
        tag = 'ENTRY';
      } else if (pathname.startsWith('/assets/')) {
        waitMs = control.entryAssetDelayMs;
        tag = 'ENTRY';
      }
      if (waitMs > 0) await delay(waitMs);
      if (req.destroyed || res.destroyed) return;

      const body = await readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      logLine(
        siteName,
        tag,
        `GET ${pathname} -> 200 ${body.length}B ${MIME[ext] || 'octet'} delay=${waitMs}ms total=${Date.now() - started}ms`,
      );
      sendBytes(res, 200, body, MIME[ext] || 'application/octet-stream');
    } catch (err) {
      logLine(siteName, 'ERROR', `${req.method} ${pathname} -> ${err?.stack || err}`);
      if (!res.headersSent) sendJson(res, 500, { error: String(err?.message || err) });
      else res.end();
    }
  };
}

function startServer(port, site) {
  const server = http.createServer(createHandler(site));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      console.log(`${ts()} [${site.toUpperCase()}] site listening on http://${HOST}:${port}  (root: ${site === 'main' ? MAIN_ROOT : FLOOR_ROOT})`);
      resolve(server);
    });
  });
}

const servers = [];
for (const [port, site] of [
  [MAIN_PORT, 'main'],
  [FLOOR_PORT, 'floor'],
]) {
  servers.push(await startServer(port, site));
}

console.log(`${ts()} 双站点就绪：主站 http://${HOST}:${MAIN_PORT}/  ｜ 楼层嵌入页 http://${HOST}:${FLOOR_PORT}/floor.html`);
console.log(`${ts()} 延迟控制：GET/POST http://${HOST}:${FLOOR_PORT}/__control`);

const shutdown = (sig) => {
  console.log(`${ts()} 收到 ${sig}，关闭站点…`);
  for (const s of servers) s.close();
  setTimeout(() => process.exit(0), 300).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
