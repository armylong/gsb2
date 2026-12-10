// 零依赖 CDP 客户端（Node 22 内置全局 WebSocket / fetch）+ 真实 Chrome 启动器。
// 证据采集与对齐脚本共用。采集目标是系统安装的 Google Chrome（真实 Blink），
// 使用独立 user-data-dir 与固定远程调试端口。
import { spawn } from 'node:child_process';
import fs from 'node:fs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function findChrome() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {
      /* ignore */
    }
  }
  throw new Error('未找到可用的 Chrome/Chromium 可执行文件');
}

export async function waitForJson(url, timeoutMs = 20000) {
  const t0 = Date.now();
  let lastErr;
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch (e) {
      lastErr = e;
    }
    await sleep(200);
  }
  throw new Error(`DevTools 端点未就绪: ${url} (${lastErr?.message || ''})`);
}

export async function launchChrome({
  port = 9333,
  profileDir,
  headless = true,
  width = 1440,
  height = 900,
  extraArgs = [],
} = {}) {
  const exe = findChrome();
  fs.mkdirSync(profileDir, { recursive: true });
  const args = [
    `--remote-debugging-port=${port}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-popup-blocking',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-features=Translate,MediaRouter',
    headless ? '--headless=new' : '--headless=old',
    `--window-size=${width},${height}`,
    '--force-device-scale-factor=1',
    ...extraArgs,
    'about:blank',
  ];
  const proc = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => {
    stderr += d.toString();
    if (stderr.length > 6000) stderr = stderr.slice(-6000);
  });
  proc.on('exit', (code) => {
    chromeExitCode = code;
  });
  let chromeExitCode = null;

  const version = await waitForJson(`http://127.0.0.1:${port}/json/version`);

  return {
    proc,
    port,
    version,
    exe,
    getStderr: () => stderr,
    exitCode: () => chromeExitCode,
    async close() {
      try {
        proc.kill('SIGTERM');
      } catch {
        /* ignore */
      }
      await sleep(700);
      if (!proc.killed) {
        try {
          proc.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }
      await sleep(200);
    },
  };
}

export class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Map();
    this.closed = false;
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', () => reject(new Error(`WebSocket 连接失败: ${wsUrl}`)));
    });
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try {
        const data = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString();
        msg = JSON.parse(data);
      } catch {
        return;
      }
      if (msg.id != null && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) {
          p.reject(new Error(`CDP ${p.method || msg.method || ''}#${msg.id}: ${msg.error.message} ${JSON.stringify(msg.error.data || {})}`));
        } else {
          p.resolve(msg.result);
        }
      } else if (msg.method) {
        const handlers = this.eventHandlers.get(msg.method) || [];
        for (const h of handlers) {
          try {
            h(msg.params, msg);
          } catch (e) {
            console.error(`[cdp] event handler ${msg.method} 出错:`, e);
          }
        }
      }
    });
    this.ws.addEventListener('close', () => {
      this.closed = true;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('CDP WebSocket 已关闭'));
      }
      this.pending.clear();
    });
  }

  async connect() {
    await this.ready;
    return this;
  }

  send(method, params = {}, timeoutMs = 60000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP 调用超时: ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, handler) {
    if (!this.eventHandlers.has(method)) this.eventHandlers.set(method, []);
    this.eventHandlers.get(method).push(handler);
  }

  async eval(expression, { awaitPromise = true, returnByValue = true } = {}) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      const ed = r.exceptionDetails;
      throw new Error(
        `Runtime.evaluate 异常: ${ed.exception?.description || ed.text || JSON.stringify(ed)}`
      );
    }
    return r.result.value;
  }

  async evalJson(expression) {
    const v = await this.eval(expression);
    if (typeof v === 'string') return JSON.parse(v);
    return v;
  }

  async close() {
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

export async function connectPage(port) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const pages = list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!pages.length) throw new Error('Chrome 没有可用的 page target');
  // 优先连 about:blank（启动参数里的初始页），保证导航前可以挂监听
  const target = pages.find((p) => p.url === 'about:blank') || pages[0];
  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.connect();
  cdp.target = target;
  return cdp;
}

// 轮询页面表达式直到真值
export async function waitForExpr(cdp, expression, { timeout = 20000, interval = 150, label = '' } = {}) {
  const t0 = Date.now();
  let lastErr = null;
  while (Date.now() - t0 < timeout) {
    try {
      const v = await cdp.eval(expression);
      if (v) return v;
    } catch (e) {
      lastErr = e;
    }
    await sleep(interval);
  }
  throw new Error(`等待页面条件超时 ${label || expression.slice(0, 80)}: ${lastErr?.message || ''}`);
}

export async function sleepMs(ms) {
  return sleep(ms);
}
