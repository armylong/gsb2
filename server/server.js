// 会场双屏提词 · 本地同步服务
// 一个 Node 进程同时提供：
//   - 静态托管 vite build 产物 dist/（两个入口 /stage.html /backstage.html）
//   - /ws WebSocket：后台提交“最后确认状态”，服务端赋单调 revision 并广播给台前/后台
//   - /health、/api/state 供验收与排查
//   - 状态持久化到 STATE_FILE（默认 runtime/state.json），服务重启后仍恢复最后确认状态

import http from 'node:http';
import { createReadStream, existsSync, statSync, mkdirSync, writeFileSync, renameSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, resolve, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { DEFAULT_SPEECH } from '../shared/default-speech.js';
import { MSG, LIMITS, clampSpeed, normalizeDoc } from '../shared/protocol.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const DIST_DIR = resolve(REPO_ROOT, 'dist');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const STATE_FILE = process.env.STATE_FILE || resolve(REPO_ROOT, 'runtime', 'state.json');

const log = (...args) => console.log(`[prompter-server ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}]`, ...args);

/* ---------------- 权威状态 + 持久化 ---------------- */

function seedState() {
  return {
    title: DEFAULT_SPEECH.title,
    paragraphs: DEFAULT_SPEECH.paragraphs.map((p) => ({ id: p.id, text: p.text })),
    currentId: DEFAULT_SPEECH.paragraphs[0].id,
    speed: LIMITS.defaultSpeed,
    playing: true,
    revision: 0,
    updatedAt: Date.now(),
  };
}

function loadState() {
  try {
    if (!existsSync(STATE_FILE)) return seedState();
    const raw = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    const doc = normalizeDoc(raw);
    if (doc.paragraphs.length === 0) return seedState();
    const currentId = doc.paragraphs.some((p) => p.id === raw.currentId)
      ? raw.currentId
      : doc.paragraphs[0].id;
    return {
      title: doc.title || DEFAULT_SPEECH.title,
      paragraphs: doc.paragraphs,
      currentId,
      speed: clampSpeed(raw.speed ?? LIMITS.defaultSpeed),
      playing: raw.playing !== false,
      revision: Number(raw.revision) || 0,
      updatedAt: Number(raw.updatedAt) || Date.now(),
    };
  } catch (err) {
    log('状态文件读取失败，使用默认讲稿：', err.message);
    return seedState();
  }
}

let state = loadState();
let persistTimer = null;

function schedulePersist() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    try {
      mkdirSync(dirname(STATE_FILE), { recursive: true });
      const tmp = `${STATE_FILE}.tmp-${process.pid}`;
      writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      renameSync(tmp, STATE_FILE);
    } catch (err) {
      log('状态持久化失败：', err.message);
    }
  }, 120);
}

function publicState() {
  // 浅拷贝即可，客户端只读
  return { ...state, paragraphs: state.paragraphs.map((p) => ({ ...p })) };
}

/* ---------------- HTTP 静态服务 ---------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function serveStatic(req, res, pathname) {
  let rel = pathname;
  if (rel === '/') rel = '/index.html';

  let filePath = normalize(join(DIST_DIR, rel));
  if (!filePath.startsWith(DIST_DIR + sep) && filePath !== DIST_DIR) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
    // 友好：/stage -> /stage.html
    const withHtml = `${filePath}.html`;
    if (existsSync(withHtml) && statSync(withHtml).isFile()) {
      filePath = withHtml;
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`404 Not Found: ${pathname}（请先运行 npm run build 生成 dist/）`);
      return;
    }
  }

  const ext = extname(filePath).toLowerCase();
  const stat = statSync(filePath);
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
  };
  if (filePath.startsWith(join(DIST_DIR, 'assets') + sep)) {
    headers['Cache-Control'] = 'public, max-age=31536000, immutable';
  } else if (ext === '.html') {
    headers['Cache-Control'] = 'no-cache';
  } else {
    headers['Cache-Control'] = 'no-cache';
  }
  res.writeHead(200, headers);
  createReadStream(filePath).on('error', () => {
    if (!res.headersSent) res.writeHead(500);
    res.end('Internal Server Error');
  }).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  if (url.pathname === '/health') {
    return sendJson(res, 200, {
      ok: true,
      revision: state.revision,
      currentId: state.currentId,
      speed: state.speed,
      clients: presenceCounts(),
      uptimeMs: process.uptime() * 1000,
    });
  }
  if (url.pathname === '/api/state') {
    return sendJson(res, 200, { state: publicState() });
  }
  if (url.pathname === '/ws') {
    // 升级请求由 WebSocketServer 处理；落到这里说明未走升级
    res.writeHead(426);
    res.end('Upgrade Required');
    return;
  }
  serveStatic(req, res, url.pathname);
});

/* ---------------- WebSocket 同步 ---------------- */

const wss = new WebSocketServer({ server, path: '/ws' });
/** @type {Set<{ws: import('ws').WebSocket, role: string|null, id: string, joinedAt: number}>} */
const clients = new Set();

function presenceCounts() {
  let stage = 0;
  let backstage = 0;
  for (const c of clients) {
    if (c.role === ROLE_STAGE) stage += 1;
    else if (c.role === ROLE_BACKSTAGE) backstage += 1;
  }
  return { stage, backstage, total: clients.size };
}

const ROLE_STAGE = 'stage';
const ROLE_BACKSTAGE = 'backstage';

function sendTo(client, message) {
  if (client.ws.readyState === client.ws.OPEN) {
    client.ws.send(JSON.stringify(message));
  }
}

function broadcast(message) {
  const data = JSON.stringify(message);
  for (const c of clients) {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(data);
  }
}

function broadcastPresence() {
  broadcast({ type: MSG.PRESENCE, clients: presenceCounts(), at: Date.now() });
}

// 所有状态变更的唯一入口：赋单调 revision、持久化、广播权威快照
function commitState(mutator, { origin = null, ackKind = null } = {}) {
  const draft = { ...state, paragraphs: state.paragraphs.map((p) => ({ ...p })) };
  mutator(draft);

  // 不变量：currentId 必须存在于讲稿中
  if (!draft.paragraphs.some((p) => p.id === draft.currentId)) {
    draft.currentId = draft.paragraphs[0]?.id ?? null;
  }
  draft.speed = clampSpeed(draft.speed);
  draft.playing = !!draft.playing;
  draft.revision = state.revision + 1;
  draft.updatedAt = Date.now();
  state = draft;
  schedulePersist();

  const snapshot = publicState();
  broadcast({ type: MSG.STATE_UPDATE, state: snapshot });
  if (origin && ackKind) {
    sendTo(origin, { type: MSG.COMMIT_ACK, kind: ackKind, revision: snapshot.revision, at: Date.now() });
  }
  log(`commit rev=${snapshot.revision} by=${origin?.role || '?'} current=${snapshot.currentId} speed=${snapshot.speed} playing=${snapshot.playing}`);
  return snapshot;
}

wss.on('connection', (ws, req) => {
  const client = {
    ws,
    role: null,
    id: `${req.socket.remotePort}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    joinedAt: Date.now(),
  };
  clients.add(client);
  log(`连接进入（remote=${req.socket.remoteAddress}:${req.socket.remotePort}），当前连接 ${clients.size}`);

  // 全量快照在收到 hello 后发送（客户端 open 后立即握手）；
  // 晚开 / 刷新 / 重连都靠这份 welcome 恢复到最后确认状态。

  ws.on('message', (data) => {
    let message;
    try {
      message = JSON.parse(data.toString('utf8'));
    } catch {
      return;
    }
    handleMessage(client, message);
  });

  ws.on('close', () => {
    clients.delete(client);
    log(`连接离开（role=${client.role || '未握手'}），当前连接 ${clients.size}`);
    broadcastPresence();
  });

  ws.on('error', (err) => {
    log('ws error:', err.message);
  });

  // 协议层心跳，清理死连接
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });
});

const heartbeatInterval = setInterval(() => {
  for (const c of clients) {
    if (c.ws.isAlive === false) {
      c.ws.terminate();
      continue;
    }
    c.ws.isAlive = false;
    try {
      c.ws.ping();
    } catch {
      /* noop */
    }
  }
}, 15000);

function handleMessage(client, message) {
  if (!message || typeof message.type !== 'string') return;

  switch (message.type) {
    case MSG.HELLO: {
      client.role = message.role === ROLE_BACKSTAGE ? ROLE_BACKSTAGE : ROLE_STAGE;
      log(`握手 role=${client.role} clientId=${message.clientId || client.id}`);
      sendTo(client, { type: MSG.WELCOME, state: publicState(), serverTime: Date.now() });
      broadcastPresence();
      break;
    }

    case MSG.PING:
      sendTo(client, { type: MSG.PONG, at: message.at || null, serverAt: Date.now() });
      break;

    case MSG.DOC_COMMIT: {
      if (client.role !== ROLE_BACKSTAGE) {
        // 台前是只读视图，拒绝任何讲稿提交
        sendTo(client, { type: MSG.COMMIT_ACK, kind: 'doc', error: 'forbidden-role', revision: state.revision });
        return;
      }
      const doc = normalizeDoc(message.doc);
      if (doc.paragraphs.length === 0) {
        sendTo(client, { type: MSG.COMMIT_ACK, kind: 'doc', error: 'empty-doc', revision: state.revision });
        return;
      }
      commitState((draft) => {
        draft.title = doc.title || DEFAULT_SPEECH.title;
        draft.paragraphs = doc.paragraphs;
        // 若当前段仍在新稿中则保留，否则落到第一段
        if (!doc.paragraphs.some((p) => p.id === draft.currentId)) {
          draft.currentId = doc.paragraphs[0].id;
        }
      }, { origin: client, ackKind: 'doc' });
      break;
    }

    case MSG.PLAYBACK_COMMIT: {
      if (client.role !== ROLE_BACKSTAGE) return;
      const patch = message.patch || {};
      commitState((draft) => {
        if (patch.currentId != null && state.paragraphs.some((p) => p.id === patch.currentId)) {
          draft.currentId = patch.currentId;
        }
        if (patch.speed != null) draft.speed = clampSpeed(patch.speed);
        if (patch.playing != null) draft.playing = !!patch.playing;
      }, { origin: client, ackKind: 'playback' });
      break;
    }

    case MSG.SEGMENT_GOTO: {
      if (client.role !== ROLE_BACKSTAGE) return;
      const id = String(message.id || '');
      if (!state.paragraphs.some((p) => p.id === id)) {
        log(`切段被拒绝：未知 id=${id}`);
        return;
      }
      commitState((draft) => {
        draft.currentId = id;
      }, { origin: client, ackKind: 'segment' });
      break;
    }

    case MSG.SPEED_SET: {
      if (client.role !== ROLE_BACKSTAGE) return;
      const speed = clampSpeed(message.speed);
      commitState((draft) => {
        draft.speed = speed;
      }, { origin: client, ackKind: 'speed' });
      break;
    }

    default:
      // 未知消息忽略
      break;
  }
}

/* ---------------- 启动 / 退出 ---------------- */

// 注意：ws 会把底层 HTTP server 的 'error' 转发到 WebSocketServer 实例
// （addListeners 里 error: this.emit.bind(this, 'error')），
// 因此 WSS 必须有自己的 error 监听，否则端口占用等错误会变成 Unhandled error 崩溃。
wss.on('error', (err) => {
  if (err?.code === 'EADDRINUSE') {
    log(`端口 ${PORT} 已被占用（${HOST}:${PORT}）。可换端口启动：PORT=8800 npm run server`);
  } else {
    log('WebSocket 服务错误：', err?.message || err);
  }
  clearInterval(heartbeatInterval);
  process.exit(1);
});

server.on('error', (err) => {
  log('HTTP 服务错误：', err.message || err);
  clearInterval(heartbeatInterval);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  log(`同步服务已启动：http://${HOST}:${PORT}`);
  log(`  台前入口   http://${HOST}:${PORT}/stage.html`);
  log(`  后台入口   http://${HOST}:${PORT}/backstage.html`);
  log(`  状态文件   ${STATE_FILE}`);
  log(`  构建目录   ${DIST_DIR}（${existsSync(DIST_DIR) ? '存在' : '缺失，请先 npm run build'}）`);
});

function shutdown(signal) {
  log(`收到 ${signal}，关闭服务…`);
  clearInterval(heartbeatInterval);
  if (persistTimer) clearTimeout(persistTimer);
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
