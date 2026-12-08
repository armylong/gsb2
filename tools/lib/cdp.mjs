/**
 * 极小 CDP（Chrome DevTools Protocol）客户端：只用 Node 22 内置的 fetch + WebSocket。
 * 同时供 tools/repro.mjs（离线采集生成 trace）和 server/cdp-bridge.mjs（面板实时跟随）使用。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function findChrome() {
  if (process.env.CHROME_BIN && existsSync(process.env.CHROME_BIN)) return process.env.CHROME_BIN;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ];
  return candidates.find((p) => existsSync(p)) || null;
}

export async function cdpGetJson(url, timeoutMs = 4000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function waitForCdp(port = 9222, timeoutMs = 20000) {
  const t0 = Date.now();
  let lastErr = null;
  while (Date.now() - t0 < timeoutMs) {
    try {
      return await cdpGetJson(`http://127.0.0.1:${port}/json/version`);
    } catch (e) {
      lastErr = e;
      await sleep(250);
    }
  }
  throw new Error('Chrome CDP 端口 ' + port + ' 等待超时：' + (lastErr && lastErr.message));
}

export async function listPageTargets(port = 9222) {
  const list = await cdpGetJson(`http://127.0.0.1:${port}/json`);
  return (Array.isArray(list) ? list : []).filter((t) => t && t.type === 'page' && t.webSocketDebuggerUrl);
}

export async function findTargetByUrl(port, predicate, timeoutMs = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const targets = await listPageTargets(port).catch(() => []);
    const hit = targets.find((t) => predicate(t.url || ''));
    if (hit) return hit;
    await sleep(300);
  }
  return null;
}

export function launchChrome({ chromePath, port = 9222, userDataDir, headless = true, urls = [], windowSize = '1440,900' }) {
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-popup-blocking',
    '--disable-extensions',
    '--no-service-autorun',
    '--password-store=basic',
    `--window-size=${windowSize}`,
    '--force-color-profile=srgb'
  ];
  if (headless) args.push('--headless=new', '--hide-scrollbars');
  for (const u of urls) args.push(u);
  const child = spawn(chromePath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: false
  });
  child.stderr.on('data', () => { /* Chrome 噪声忽略 */ });
  return child;
}

export class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(this));
      this.ws.addEventListener('error', (e) => reject(new Error('CDP websocket error: ' + (e.message || ''))));
    });
    this.ws.addEventListener('message', (ev) => this._onMessage(ev.data));
    this.ws.addEventListener('close', () => {
      this.closed = true;
      for (const [, p] of this.pending) p.reject(new Error('CDP websocket closed'));
      this.pending.clear();
    });
  }

  async connect() {
    return this.ready;
  }

  _onMessage(data) {
    let msg;
    try { msg = JSON.parse(typeof data === 'string' ? data : data.toString()); } catch { return; }
    if (msg.id != null && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`CDP ${msg.id} error: ${msg.error.message || JSON.stringify(msg.error)}`));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method) {
      const fns = this.listeners.get(msg.method) || [];
      for (const fn of fns) {
        try { fn(msg.params || {}, msg); } catch (e) { console.error('[cdp listener]', msg.method, e); }
      }
    }
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
    return () => {
      const arr = this.listeners.get(method) || [];
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    };
  }

  async evaluate(expression, { awaitPromise = false, returnByValue = true } = {}) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue,
      timeout: 20000
    });
    if (r.exceptionDetails) {
      const ex = r.exceptionDetails.exception;
      throw new Error('Runtime.evaluate 异常: ' + (ex && ex.description ? ex.description : JSON.stringify(r.exceptionDetails)));
    }
    return r.result ? r.result.value : undefined;
  }

  async screenshot(path, { width, height } = {}) {
    const params = { format: 'png' };
    if (width && height) params.clip = { x: 0, y: 0, width, height, scale: 1 };
    const r = await this.send('Page.captureScreenshot', params);
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path, Buffer.from(r.data, 'base64'));
  }

  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}
