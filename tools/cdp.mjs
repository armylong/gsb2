/*
 * cdp.mjs —— 极简 Chrome DevTools Protocol 客户端（零 npm 依赖）
 * 依赖 Node >= 21 的全局 WebSocket / fetch。
 * 提供：查找 Chrome、找空闲端口、启动 Chrome、连接页面 target、
 *       send/eval/截图、事件收集、JS 对话框自动接受。
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import net from 'node:net';

export const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  'google-chrome',
  'chromium'
].filter(Boolean);

export function findChrome(explicit) {
  if (explicit) return explicit;
  for (const p of CHROME_CANDIDATES) {
    if (p.includes('/')) { if (existsSync(p)) return p; }
    else {
      const which = spawnSync('which', [p], { encoding: 'utf8' });
      if (which.status === 0) return which.stdout.trim();
    }
  }
  throw new Error('未找到 Google Chrome / Chromium，请用 --chrome <路径> 指定');
}

export function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pollJson(url, tries = 80, interval = 250) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch (e) { lastErr = e; }
    await sleep(interval);
  }
  throw new Error(`轮询 CDP 端点失败 ${url}: ${lastErr?.message || 'timeout'}`);
}

export class CdpClient {
  constructor(wsUrl, onEvent) {
    this.wsUrl = wsUrl;
    this.onEvent = onEvent || null;
    this.events = [];
    this._mid = 0;
    this._pending = new Map();
    this._ws = null;
  }

  static async connect(wsUrl, onEvent) {
    const c = new CdpClient(wsUrl, onEvent);
    await c._open();
    return c;
  }

  _open() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this._ws = ws;
      ws.onopen = () => resolve(this);
      ws.onerror = (e) => reject(new Error('WebSocket 错误: ' + (e.message || e.type || 'unknown')));
      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.id && this._pending.has(msg.id)) {
          const { resolve, reject } = this._pending.get(msg.id);
          this._pending.delete(msg.id);
          if (msg.error) reject(new Error('CDP ' + msg.error.message));
          else resolve(msg.result);
          return;
        }
        if (msg.method) {
          const record = { method: msg.method, params: msg.params || {}, at: Date.now() };
          this.events.push(record);
          if (this.onEvent) {
            try { this.onEvent(record, msg); } catch { /* 监听器异常不影响采集 */ }
          }
        }
      };
    });
  }

  send(method, params = {}) {
    const id = ++this._mid;
    return new Promise((resolve, reject) => {
      this._pending.set(id, { resolve, reject });
      this._ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression, opts = {}) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: opts.returnByValue !== false,
      awaitPromise: opts.awaitPromise !== false,
      userGesture: true
    });
    if (r.exceptionDetails) {
      const ed = r.exceptionDetails;
      throw new Error('页面求值异常: ' + (ed.exception?.description || ed.text || JSON.stringify(ed)));
    }
    return r.result.value;
  }

  async evalJson(expression) {
    const v = await this.eval(expression);
    if (typeof v === 'string') return JSON.parse(v);
    return v;
  }

  async screenshot(filePath) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, Buffer.from(data, 'base64'));
  }

  close() {
    try { this._ws.close(); } catch {}
  }
}

/**
 * 启动真实 Chrome 并连上第一个 page target。
 * opts: { chromePath, port, profileDir, headless=true, args=[], url, onEvent? }
 */
export async function launchChrome(opts) {
  const chromePath = opts.chromePath || findChrome();
  mkdirSync(opts.profileDir, { recursive: true });
  const chromeArgs = [
    ...(opts.headless === false ? [] : ['--headless=new']),
    `--remote-debugging-port=${opts.port}`,
    `--user-data-dir=${opts.profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-popup-blocking',
    '--disable-default-apps',
    '--no-default-browser-check',
    ...(opts.args || []),
    opts.url
  ];

  const stderrChunks = [];
  const proc = spawn(chromePath, chromeArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stderr.on('data', (d) => { stderrChunks.push(d.toString()); });
  proc.on('exit', (code, signal) => { proc._exitInfo = { code, signal }; });

  let versionInfo = null;
  try {
    versionInfo = await pollJson(`http://127.0.0.1:${opts.port}/json/version`, 80, 250);
  } catch (e) {
    try { proc.kill('SIGKILL'); } catch {}
    throw new Error(`Chrome 启动失败（${chromePath}）：${e.message}\n${stderrChunks.join('').slice(-2000)}`);
  }

  const list = await pollJson(`http://127.0.0.1:${opts.port}/json/list`, 40, 200);
  // 优先选 URL 与启动地址一致的普通页面 target，避免误连 chrome:// 弹窗/扩展 target
  const urlOrigin = (() => { try { return new URL(opts.url).origin; } catch { return ''; } })();
  const target =
    list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && t.url === opts.url) ||
    list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && urlOrigin && t.url.startsWith(urlOrigin)) ||
    list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && !t.url.startsWith('chrome://')) ||
    list[0];
  if (!target || !target.webSocketDebuggerUrl) {
    try { proc.kill('SIGKILL'); } catch {}
    throw new Error('Chrome 没有可用的 page target: ' + JSON.stringify(list).slice(0, 500));
  }

  const cdp = await CdpClient.connect(target.webSocketDebuggerUrl, (record, rawMsg) => {
    if (record.method === 'Page.javascriptDialogOpening') {
      cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      opts.onDialog?.(record.params);
    }
    opts.onEvent?.(record, rawMsg);
  });

  return {
    proc,
    cdp,
    chromePath,
    chromeVersion: versionInfo.Browser || 'unknown',
    webSocketDebuggerUrl: versionInfo.webSocketDebuggerUrl,
    stderrText: () => stderrChunks.join(''),
    async close() {
      cdp.close();
      try { proc.kill('SIGKILL'); } catch {}
      await sleep(300);
    }
  };
}

export { sleep };
