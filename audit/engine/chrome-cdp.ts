/**
 * 极简 Chrome/Chromium CDP 客户端：
 * 使用 Node 22 内置 WebSocket + fetch 直连本机安装的 Google Chrome，
 * 无需 Playwright/Puppeteer 依赖，即可获得「真实浏览器网络流量」与真实压缩堆栈。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface ChromeSession {
  readonly port: number;
  send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  onEvent(handler: (msg: CdpMessage) => void): void;
  evaluate<T = unknown>(expression: string, awaitPromise?: boolean): Promise<T>;
  close(): Promise<void>;
}

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter((p): p is string => Boolean(p));

function findChromeBinary(): string {
  for (const candidate of CHROME_CANDIDATES) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      /* ignore */
    }
  }
  const home = os.homedir();
  const cacheRoots = [path.join(home, 'Library', 'Caches', 'ms-playwright'), path.join(home, '.cache', 'ms-playwright')];
  for (const root of cacheRoots) {
    if (!fs.existsSync(root)) continue;
    for (const dir of fs.readdirSync(root)) {
      if (!dir.startsWith('chromium')) continue;
      const candidates = [
        path.join(root, dir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        path.join(root, dir, 'chrome-mac', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(root, dir, 'chrome-headless-shell-mac', 'chrome-headless-shell'),
        path.join(root, dir, 'chrome-linux', 'chrome'),
        path.join(root, dir, 'chrome-linux', 'headless_shell'),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  throw new Error('未找到可用的 Chrome/Chromium，请设置环境变量 CHROME_BIN 指向浏览器可执行文件');
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`CDP HTTP ${res.status} for ${url}`);
  return (await res.json()) as T;
}

async function waitForDevToolsPort(portFile: string, proc: ChildProcess, timeoutMs = 20000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Chrome 进程提前退出（code=${proc.exitCode}）`);
    }
    try {
      const text = fs.readFileSync(portFile, 'utf8').trim();
      const port = Number(text.split('\n')[0]);
      if (Number.isInteger(port) && port > 0) return port;
    } catch {
      /* 文件尚未写出 */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('等待 Chrome DevTools 调试端口超时');
}

function connectWebSocket(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('CDP WebSocket 连接超时'));
    }, 10000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('CDP WebSocket 连接失败'));
    });
  });
}

export async function launchChrome(): Promise<ChromeSession> {
  const binary = findChromeBinary();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'med-lab-chrome-'));
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ];
  const proc = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderrTail = '';
  proc.stderr?.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-800);
  });

  let port: number;
  try {
    port = await waitForDevToolsPort(path.join(userDataDir, 'DevToolsActivePort'), proc);
  } catch (err) {
    proc.kill('SIGKILL');
    fs.rmSync(userDataDir, { recursive: true, force: true });
    throw new Error(`${(err as Error).message}; stderr: ${stderrTail}`);
  }

  // 找到初始 page 目标并连接其调试 WS
  let target: { webSocketDebuggerUrl?: string } | undefined;
  const listDeadline = Date.now() + 10000;
  do {
    try {
      const list = await fetchJson<Array<{ type: string; webSocketDebuggerUrl?: string; url?: string }>>(
        `http://127.0.0.1:${port}/json/list`,
      );
      target = list.find((t) => t.type === 'page' && Boolean(t.webSocketDebuggerUrl)) ?? list[0];
      if (target?.webSocketDebuggerUrl) break;
    } catch {
      /* 调试端点尚未就绪 */
    }
    await new Promise((r) => setTimeout(r, 150));
  } while (Date.now() < listDeadline);

  if (!target?.webSocketDebuggerUrl) {
    proc.kill('SIGKILL');
    fs.rmSync(userDataDir, { recursive: true, force: true });
    throw new Error('未找到 Chrome page 调试目标');
  }

  const ws = await connectWebSocket(target.webSocketDebuggerUrl);
  let nextId = 0;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const eventHandlers = new Set<(msg: CdpMessage) => void>();

  ws.addEventListener('message', (event) => {
    const raw = typeof event.data === 'string' ? event.data : Buffer.from(event.data as ArrayBuffer).toString();
    let msg: CdpMessage;
    try {
      msg = JSON.parse(raw) as CdpMessage;
    } catch {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const waiter = pending.get(msg.id)!;
      pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(`CDP ${msg.error.message} (${msg.error.code})`));
      else waiter.resolve(msg.result);
    } else if (msg.method) {
      eventHandlers.forEach((handler) => {
        try {
          handler(msg);
        } catch {
          /* 事件处理器异常不影响采集 */
        }
      });
    }
  });

  const send = <T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`CDP 调用超时: ${method}`));
        }
      }, 30000);
    });

  const evaluate = async <T = unknown>(expression: string, awaitPromise = true): Promise<T> => {
    const result = await send<{ result?: { value?: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise },
    );
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    return result.result?.value as T;
  };

  const session: ChromeSession = {
    port,
    send,
    onEvent(handler) {
      eventHandlers.add(handler);
    },
    evaluate,
    async close() {
      try {
        await send('Browser.close').catch(() => undefined);
      } finally {
        try {
          ws.close();
        } catch {
          /* noop */
        }
        proc.kill('SIGTERM');
        // 等待进程退出并释放用户目录文件句柄，再重试清理临时目录
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 1500);
          proc.once('exit', () => {
            clearTimeout(timer);
            resolve(undefined);
          });
        });
        proc.kill('SIGKILL');
        for (let attempt = 0; attempt < 4; attempt += 1) {
          try {
            fs.rmSync(userDataDir, { recursive: true, force: true });
            break;
          } catch {
            await new Promise((r) => setTimeout(r, 250));
          }
        }
      }
    },
  };

  return session;
}

/** 导航并等待 load 事件 */
export async function navigateAndWait(session: ChromeSession, url: string): Promise<void> {
  await session.send('Page.enable');
  await session.send('Runtime.enable');
  await session.send('Network.enable');
  await session.send('Network.setCacheDisabled', { cacheDisabled: true });
  const loaded = new Promise<void>((resolve) => {
    session.onEvent((msg) => {
      if (msg.method === 'Page.loadEventFired') resolve();
    });
  });
  await session.send('Page.navigate', { url });
  await Promise.race([
    loaded,
    new Promise<void>((resolve) => setTimeout(resolve, 15000)),
  ]);
  // 等待业务渲染与模块执行
  await new Promise((r) => setTimeout(r, 800));
}
