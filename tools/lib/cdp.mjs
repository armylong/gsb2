// Minimal Chrome DevTools Protocol client (Node built-ins only).
// Used by the measurement harness and the local console.

import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const CHROME_BIN =
  process.env.CHROME_BIN ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export class CDPError extends Error {
  constructor(message, method, params) {
    super(message);
    this.name = 'CDPError';
    this.method = method;
    this.params = params;
  }
}

/** One WebSocket connection to one DevTools target. */
export class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
    this.ws = null;
  }

  async connect() {
    if (typeof WebSocket !== 'function') {
      throw new CDPError('Node.js global WebSocket is unavailable (need Node 22+)');
    }
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new CDPError('CDP WebSocket failed to open', 'connect', this.wsUrl)), { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new CDPError(msg.error.message, p.method, p.params));
        else p.resolve(msg.result);
        return;
      }
      if (msg.method) {
        for (const fn of this.listeners) {
          try {
            fn(msg);
          } catch (err) {
            // Listener errors must not break the protocol loop.
            console.error('cdp listener error:', err);
          }
        }
      }
    });
    return this;
  }

  onMessage(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  send(method, params = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new CDPError('CDP socket is not open', method, params));
    }
    const id = this.nextId++;
    const payload = JSON.stringify({ id, method, params });
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method, params });
      this.ws.send(payload);
    });
  }

  /** Resolve on the first protocol event whose method matches. */
  waitEvent(method, timeoutMs = 30000, predicate = null) {
    return new Promise((resolve, reject) => {
      let timer = null;
      const off = this.onMessage((msg) => {
        if (msg.method !== method) return;
        if (predicate && !predicate(msg.params)) return;
        if (timer) clearTimeout(timer);
        off();
        resolve(msg.params);
      });
      timer = setTimeout(() => {
        off();
        reject(new CDPError(`Timed out waiting for ${method}`, method, null));
      }, timeoutMs);
    });
  }

  async close() {
    try {
      this.ws?.close();
    } catch {}
    this.listeners.clear();
  }
}

/** Launch a throwaway headless Chrome and return the browser CDP endpoint. */
export async function launchChrome({ port = 0, extraArgs = [], headless = true } = {}) {
  const chosenPort = port || 9000 + Math.floor(Math.random() * 900);
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'priority-drill-chrome-'));
  const args = [
    headless ? '--headless=new' : '--headless=new',
    `--remote-debugging-port=${chosenPort}`,
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-default-apps',
    '--disable-extensions',
    '--disable-gpu',
    '--hide-scrollbars',
    '--mute-audio',
    '--window-size=1280,900',
    ...extraArgs,
    'about:blank',
  ];
  const proc = spawn(CHROME_BIN, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderrTail = '';
  proc.stderr?.on('data', (chunk) => {
    stderrTail = (stderrTail + String(chunk)).slice(-4000);
  });

  const base = `http://127.0.0.1:${chosenPort}`;
  const deadline = Date.now() + 20000;
  let version = null;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Chrome exited early (code ${proc.exitCode}): ${stderrTail}`);
    }
    try {
      const res = await fetch(`${base}/json/version`);
      if (res.ok) {
        version = await res.json();
        break;
      }
    } catch {}
    await sleep(150);
  }
  if (!version) {
    proc.kill('SIGKILL');
    throw new Error(`Chrome did not expose DevTools at ${base}: ${stderrTail}`);
  }

  return {
    base,
    port: chosenPort,
    userDataDir,
    version,
    stderrTail: () => stderrTail,
    async close() {
      try {
        proc.kill('SIGKILL');
      } catch {}
      await sleep(100);
      try {
        await fs.rm(userDataDir, { recursive: true, force: true });
      } catch {}
    },
  };
}

/** Open an about:blank page target and return its CDP connection + target id. */
export async function createPage(browserBase) {
  const res = await fetch(`${browserBase}/json/new?about:blank`, { method: 'PUT' });
  if (!res.ok) throw new Error(`Could not create page target: ${res.status}`);
  const target = await res.json();
  const cdp = await new CDP(target.webSocketDebuggerUrl).connect();
  return { cdp, targetId: target.id };
}
