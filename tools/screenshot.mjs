// 演示证据截图：wind 页（含点击后的动画）、climate 页、对比报告页。
// 复用与追踪相同的真实 Chrome + CDP 方式，输出到 releases/shots/。
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.PORT ?? 8123;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
  }
  async open() {
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
}

const profile = await mkdtemp(join(tmpdir(), 'handoff-shot-'));
const proc = spawn(
  CHROME,
  [
    '--headless=new',
    `--user-data-dir=${profile}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    'about:blank',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);
const lines = [];
proc.stdout.on('data', (d) => lines.push(d.toString()));
proc.stderr.on('data', (d) => lines.push(d.toString()));
let wsUrl;
for (let i = 0; i < 100 && !wsUrl; i++) {
  while (lines.length) {
    const m = lines.shift().match(/DevTools listening on (ws:\/\/\S+)/);
    if (m) wsUrl = m[1];
  }
  await sleep(100);
}

const cdp = new CDP(wsUrl);
await cdp.open();
await cdp.send('Target.setDiscoverTargets', { discover: true });
const shots = join(root, 'releases/shots');
await mkdir(shots, { recursive: true });

async function shoot(name, { url, click, file }) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const S = (m, p) => cdp.send(m, p, sessionId);
  await S('Page.enable');
  await S('Runtime.enable');
  await S('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 2, mobile: false });
  await S('Page.navigate', { url });
  await sleep(1800);
  if (click) {
    await S('Runtime.evaluate', { expression: click });
    await sleep(1200);
  }
  const { data } = await S('Page.captureScreenshot', { format: 'png' });
  await writeFile(file, Buffer.from(data, 'base64'));
  console.log('[shot]', name, '→', file);
  await S('Page.close').catch(() => {});
}

try {
  await shoot('wind 页（含点击后加载的动画）', {
    url: `${BASE}/wind/`,
    click: "document.querySelector('#play-btn').click()",
    file: join(shots, 'wind-with-animation.png'),
  });
  await shoot('climate 路径（复用同一份图例）', {
    url: `${BASE}/climate/`,
    file: join(shots, 'climate.png'),
  });
  await shoot('产物缓存对比报告页', {
    url: 'file://' + join(root, 'releases/report/index.html'),
    file: join(shots, 'report.png'),
  });
} finally {
  proc.kill('SIGTERM');
  await sleep(400);
  if (proc.exitCode === null) proc.kill('SIGKILL');
}
