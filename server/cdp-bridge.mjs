/**
 * CDP -> SSE 桥接：面板「实时跟随」模式使用。
 * 面板连接 /api/cdp/stream 后，本桥接发现本机 9222 端口上的真实 Chrome，
 * 自动挂到 URL 含 /legacy/ 或 /improved/ 的页面目标，用 TraceRecorder
 * 归一化 Network 事件并通过 SSE 推给面板（等待中的请求会先以 pending 出现）。
 */
import { CDPClient, listPageTargets, sleep } from '../tools/lib/cdp.mjs';
import { TraceRecorder, compactOcc } from '../tools/lib/trace.mjs';

const SITE_RE = /\/(legacy|improved)\//;

export function attachCdpStream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 2000\n\n');

  const send = (type, payload) => {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify({ type, ...payload })}\n\n`);
  };
  send('hello', { ts: new Date().toISOString(), message: 'CDP 实时桥接已连接，正在寻找真实 Chrome 页面…' });

  const keepAlive = setInterval(() => {
    if (!res.writableEnded) res.write(': ping\n\n');
  }, 15000);

  const connections = []; // { targetId, cdp, recorder, build }
  let stopped = false;
  let discoveryTimer = null;

  async function attachTarget(target) {
    const m = target.url.match(SITE_RE);
    const build = m ? m[1] : 'unknown';
    const cdp = new CDPClient(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Network.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable').catch(() => {});

    const recorder = new TraceRecorder({ build, buildLabel: 'live-' + build });
    recorder.attach(cdp);
    recorder.on('occ', (occ) => send('occ', { build, occ: compactOcc(occ) }));
    recorder.on('marker', (marker) => send('marker', { build, marker }));

    connections.push({ targetId: target.id, cdp, recorder, build, url: target.url });
    send('attached', { build, url: target.url, targetId: target.id });
  }

  async function discover() {
    if (stopped) return;
    let targets = [];
    try {
      targets = await listPageTargets(Number(process.env.WQ_CDP_PORT || 9222));
      send('cdp-status', { available: true, pageCount: targets.length });
    } catch {
      send('cdp-status', { available: false, message: '未发现 Chrome CDP（请运行 npm run live）' });
      return;
    }
    for (const t of targets) {
      if (!SITE_RE.test(t.url || '')) continue;
      if (connections.some((c) => c.targetId === t.id)) continue;
      try {
        await attachTarget(t);
      } catch (e) {
        send('cdp-error', { message: '挂载目标失败: ' + (e.message || e) });
      }
    }
  }

  discover();
  discoveryTimer = setInterval(discover, 2000);

  const cleanup = () => {
    stopped = true;
    clearInterval(keepAlive);
    clearInterval(discoveryTimer);
    for (const c of connections) {
      try { c.cdp.close(); } catch { /* ignore */ }
    }
    connections.length = 0;
    try { res.end(); } catch { /* ignore */ }
  };
  req.on('close', cleanup);
  req.on('error', cleanup);
}
