// 真实 Chrome 冷开 + 跨版本回访追踪（零依赖，仅用 Node 内置 WebSocket/fetch/child_process）。
// 关键原则：缓存判定只采信 Chrome DevTools Protocol 的运行时事件
//   fromDiskCache / status 304 / status 200，绝不根据磁盘文件名是否相同推断命中。
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = process.env.PORT ?? 8123;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.env.TRACE_OUT ?? 'releases/trace.json';
const CHROME =
  process.env.CHROME_BIN ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJSON = async (url) => (await fetch(url)).json();

// 单连接 + flatten 模式：浏览器级 Target.* 与页面级 Network/Page/Runtime 复用一个 WebSocket
class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.queued = []; // sessionId -> 事件数组
  }
  async open() {
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) {
        const q = this.queued.find((x) => x.sessionId === msg.sessionId);
        if (q) q.events.push(msg);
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
  attachSession(sessionId) {
    const entry = { sessionId, events: [] };
    this.queued.push(entry);
    return {
      sessionId,
      send: (method, params) => this.send(method, params, sessionId),
      drain: (method) => {
        const out = entry.events.filter((e) => e.method === method);
        entry.events = entry.events.filter((e) => e.method !== method);
        return out;
      },
      close: () => {
        this.queued = this.queued.filter((x) => x.sessionId !== sessionId);
      },
    };
  }
}

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      await getJSON(`${BASE}/__version`);
      return;
    } catch {
      await sleep(250);
    }
  }
  throw new Error('静态服务器不可达：' + BASE);
}

async function launchChrome(profileDir, headless) {
  const args = [
    `--user-data-dir=${profileDir}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate,OptimizationHints',
    'about:blank',
  ];
  if (headless) args.unshift('--headless=new');
  const proc = spawn(CHROME, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = [];
  proc.stdout.on('data', (d) => lines.push(d.toString()));
  proc.stderr.on('data', (d) => lines.push(d.toString()));
  let wsUrl;
  for (let i = 0; i < 100; i++) {
    while (lines.length) {
      const m = lines.shift().match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        wsUrl = m[1];
        break;
      }
    }
    if (wsUrl) break;
    if (proc.exitCode !== null && proc.exitCode !== undefined) throw new Error('Chrome 提前退出');
    await sleep(100);
  }
  if (!wsUrl) throw new Error('拿不到 Chrome DevTools 端点');
  return { proc, wsUrl };
}

function classifyResponse(resp) {
  if (resp.fromDiskCache) return 'disk-cache 磁盘命中（零下载）';
  if (resp.fromServiceWorker) return 'service-worker';
  if (resp.fromPrefetchCache) return 'prefetch';
  if (resp.status === 304) return '304 重新验证（未变更，无 body 重传）';
  if (resp.status === 200) return '200 完整下载';
  return `status ${resp.status}`;
}

// Chrome 的网络栈会把“协商成功的 304”在 DevTools 事件里合成成 200（响应头完整、
// 状态码 200），但 encodedDataLength 只含头部字节。这里结合传输字节与 Content-Length
// 还原真实判定：有网络往返、无 body 重传 = 重新验证；body 实际传输 = 完整下载。
function refineVerdict(record, encodedDataLength) {
  if (!record || record.fromDiskCache || record.status !== 200) return record?.verdict;
  const headerLen = record.responseHeaderBytes ?? 0;
  const bodyLen = record.contentLengthValue ?? 0;
  const transmittedBody = encodedDataLength - headerLen;
  if (bodyLen > 0 && transmittedBody < bodyLen * 0.5) {
    return '304 重新验证（未变更，无 body 重传）';
  }
  return record.verdict;
}

const PHASES = [
  {
    id: 'p1-cold-v1-wind',
    version: 'v1',
    kind: 'cold',
    title: 'v1 冷开 · 风向故事页（全新用户目录，缓存为空）',
    route: '/wind/',
    action: 'navigate',
  },
  {
    id: 'p2-cold-v1-climate',
    version: 'v1',
    kind: 'cold',
    title: 'v1 冷开 · 气候档案路径（同一份图例的另一条路径）',
    route: '/climate/',
    action: 'navigate',
  },
  {
    id: 'p3-v1-animation-first-click',
    version: 'v1',
    kind: 'interaction',
    title: 'v1 首次点开动画（懒加载 chunk 的第一次下载）',
    route: '/wind/',
    action: 'click-animation',
  },
  {
    id: 'p4-revisit-v1-wind',
    version: 'v1',
    kind: 'revisit',
    title: 'v1 回访 · 风向故事页（同版本，关闭标签页后重开）',
    route: '/wind/',
    action: 'navigate',
  },
  // —— 此处发布 v2（只改介绍文案）——
  {
    id: 'p5-upgrade-v2-wind',
    version: 'v2',
    kind: 'upgrade',
    publishBefore: 'v2',
    title: '发布 v2（只改介绍文案）后回访 · 风向故事页',
    route: '/wind/',
    action: 'navigate',
  },
  {
    id: 'p6-v2-climate',
    version: 'v2',
    kind: 'upgrade',
    title: 'v2 回访 · 气候档案路径（验证共享图例的缓存收益保留）',
    route: '/climate/',
    action: 'navigate',
  },
  {
    id: 'p7-v2-animation-revisit',
    version: 'v2',
    kind: 'interaction',
    title: 'v2 再次点开动画（v1 已下载过、内容未变）',
    route: '/wind/',
    action: 'click-animation',
  },
  // —— 此处发布 v3（图例模块真实改动）——
  {
    id: 'p8-upgrade-v3-wind',
    version: 'v3',
    kind: 'upgrade',
    publishBefore: 'v3',
    title: '发布 v3（图例模块真实改动）后回访 · 风向故事页',
    route: '/wind/',
    action: 'navigate',
  },
  {
    id: 'p9-v3-climate',
    version: 'v3',
    kind: 'upgrade',
    title: 'v3 回访 · 气候档案路径（图例改名，必须重新下载）',
    route: '/climate/',
    action: 'navigate',
  },
];

function dirSizeKB(dir) {
  const r = spawnSync('du', ['-sk', dir], { encoding: 'utf8' });
  return r.status === 0 ? Number(r.stdout.split('\t')[0]) : null;
}

async function snapshotCache(profileDir) {
  // 记录 Chrome 真实磁盘缓存体积；命中不会让它增长，完整下载才会。
  // 不同 Chrome 大版本位置不同，常见的都探测一遍。
  const caches = {};
  for (const [name, rel] of Object.entries({
    httpCache: 'Default/HTTP Cache', // 旧版位置
    cacheData: 'Default/Cache/Cache_Data', // Chrome 158 实测的 HTTP 磁盘缓存
    codeCache: 'Default/Code Cache',
    cache: 'Default/Cache',
  })) {
    const p = join(profileDir, rel);
    if (existsSync(p)) caches[name] = { path: p, sizeKB: dirSizeKB(p) };
  }
  return caches;
}

async function run() {
  await waitForServer();
  const profileDir = await mkdtemp(join(tmpdir(), 'handoff-chrome-'));
  const headless = process.env.HEADFUL !== '1';
  console.log(`[trace] Chrome profile: ${profileDir}（headless=${headless}）`);

  const chrome = await launchChrome(profileDir, headless);
  const versionOut = spawnSync(CHROME, ['--version'], { encoding: 'utf8' });
  const trace = {
    startedAt: new Date().toISOString(),
    base: BASE,
    chrome: { profileDir, headless, version: versionOut.stdout.trim() },
    phases: [],
  };

  try {
    const cdp = new CDP(chrome.wsUrl);
    await cdp.open();
    // flatten：后续所有 attach 到页面 target 的会话都复用当前 WebSocket
    await cdp.send('Target.setDiscoverTargets', { discover: true });

    for (const phase of PHASES) {
      const cacheBefore = await snapshotCache(profileDir);
      if (phase.publishBefore) {
        const pub = await getJSON(`${BASE}/__publish?v=${phase.publishBefore}`);
        console.log(`[trace] 发布切换 → ${pub.published}`);
        await sleep(300);
      }

      // 每阶段新建标签页 → 上一页内存缓存随 target 销毁；磁盘缓存保留
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const attached = await cdp.send('Target.attachToTarget', {
        targetId,
        flatten: true,
      });
      const session = cdp.attachSession(attached.sessionId);
      await session.send('Network.enable');
      await session.send('Page.enable');
      await session.send('Runtime.enable');

      const requests = new Map();

      if (phase.action === 'navigate') {
        await session.send('Page.navigate', { url: BASE + phase.route });
        await sleep(2200);
      } else {
        await session.send('Page.navigate', { url: BASE + '/wind/' });
        await sleep(1800);
        const click = await session.send('Runtime.evaluate', {
          expression: "document.querySelector('#play-btn').click(); 'clicked'",
          returnByValue: true,
        });
        if (click.result?.value !== 'clicked') throw new Error('动画按钮点击失败：' + phase.id);
        await sleep(1500);
      }

      for (const ev of session.drain('Network.requestWillBeSent')) {
        requests.set(ev.params.requestId, {
          url: ev.params.request.url,
          method: ev.params.request.method,
          type: ev.params.type,
          initiator: ev.params.initiator.type,
          wallTime: ev.params.wallTime,
        });
      }
      for (const ev of session.drain('Network.responseReceived')) {
        const r = requests.get(ev.params.requestId);
        if (!r) continue;
        const resp = ev.params.response;
        r.status = resp.status;
        r.fromDiskCache = !!resp.fromDiskCache;
        r.cacheControl = resp.headers['cache-control'] ?? resp.headers['Cache-Control'] ?? '';
        r.etag = resp.headers['etag'] ?? resp.headers['ETag'] ?? '';
        r.contentLengthValue = Number(
          resp.headers['content-length'] ?? resp.headers['Content-Length'] ?? 0,
        );
        // 合成响应头自身的近似字节数（状态行 + 首部），用于从 encodedDataLength 扣出 body 传输量
        r.responseHeaderBytes =
          Object.entries(resp.headers).reduce(
            (n, [k, v]) => n + k.length + String(v).length + 4,
            0,
          ) + resp.statusText.length + 20;
        r.verdict = classifyResponse(resp);
      }
      for (const ev of session.drain('Network.loadingFinished')) {
        const r = requests.get(ev.params.requestId);
        if (r) {
          r.encodedDataLength = ev.params.encodedDataLength;
          r.verdict = refineVerdict(r, ev.params.encodedDataLength);
        }
      }
      for (const ev of session.drain('Network.requestServedFromCache')) {
        const r = requests.get(ev.params.requestId);
        if (r && ev.params.cacheSource === 'memory') {
          r.verdict = 'memory-cache 内存命中';
          r.fromMemoryCache = true;
        }
      }

      const records = [...requests.values()]
        .filter((r) => r.url.startsWith(BASE))
        .map((r) => ({
          path: r.url.slice(BASE.length).split('?')[0],
          method: r.method,
          type: r.type,
          status: r.status ?? null,
          verdict: r.verdict ?? 'unknown',
          fromDiskCache: !!r.fromDiskCache,
          encodedDataLength: r.encodedDataLength ?? null,
          cacheControl: r.cacheControl,
          etag: r.etag,
        }))
        .sort((a, b) => a.path.localeCompare(b.path));

      const counts = records.reduce(
        (acc, r) => ((acc[r.verdict] = (acc[r.verdict] ?? 0) + 1), acc),
        {},
      );
      const servedVersion = await getJSON(`${BASE}/__version`);
      const cacheAfter = await snapshotCache(profileDir);
      trace.phases.push({
        ...phase,
        servedFrom: servedVersion.real,
        servedVersion: servedVersion.version,
        startedAt: new Date().toISOString(),
        counts,
        cacheBefore,
        cacheAfter,
        requests: records,
      });
      console.log(
        `[trace] ${phase.id}  ${JSON.stringify(counts)}  (${records.length} 个本站请求)`,
      );

      await session.send('Page.close').catch(() => {});
      session.close();
    }

    trace.finishedAt = new Date().toISOString();
    await writeFile(OUT, JSON.stringify(trace, null, 2));
    console.log(`[trace] 追踪完成 → ${OUT}`);
    console.log(`[trace] Chrome 用户目录保留在：${profileDir}（可检查其真实磁盘缓存）`);
    cdp.ws.close();
  } finally {
    chrome.proc.kill('SIGTERM');
    await sleep(600);
    if (chrome.proc.exitCode === null) chrome.proc.kill('SIGKILL');
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
