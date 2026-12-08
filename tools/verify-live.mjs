/**
 * 实时 CDP→SSE 桥接自检：启动服务器 + 真实无头 Chrome 打开 legacy 检视页，
 * 连接 /api/cdp/stream，再用另一个 CDP 客户端点击「开始检视」，
 * 断言面板实时通道能收到 attached 与 chunk/analysis 的 occ 事件（含 pending→done）。
 * 用法：node tools/verify-live.mjs
 */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, ROOT } from '../server/server.mjs';
import { launchChrome, waitForCdp, listPageTargets, CDPClient, findChrome, sleep } from './lib/cdp.mjs';

process.env.WQ_DELAY_SCALE = process.env.WQ_DELAY_SCALE || '0.25';
const PORT = Number(process.env.PORT || 8090);
const CDP_PORT = Number(process.env.WQ_CDP_PORT || 9337);
process.env.PORT = String(PORT);
process.env.WQ_CDP_PORT = String(CDP_PORT);

const server = createServer();
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const profileDir = path.join(ROOT, '.runtime', 'live-verify');
await mkdir(profileDir, { recursive: true });
const pageUrl = `http://127.0.0.1:${PORT}/legacy/inspect/index.html?indicator=turbidity`;
const chrome = launchChrome({ chromePath: findChrome(), port: CDP_PORT, userDataDir: profileDir, headless: true, urls: [pageUrl] });

const received = [];
let sseDone = false;
const assert = (c, m) => { console.log(`[live-check] ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) process.exitCode = 1; };

let cdp = null;
try {
  await waitForCdp(CDP_PORT, 20000);

  // 1) 建立 SSE 连接并后台消费
  const sseResp = await fetch(`http://127.0.0.1:${PORT}/api/cdp/stream`);
  assert(sseResp.ok && sseResp.headers.get('content-type').includes('text/event-stream'), 'SSE 端点返回 event-stream');
  const reader = sseResp.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  (async () => {
    while (!sseDone) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx); buf = buf.slice(idx + 2);
        const line = chunk.split('\n').find((l) => l.startsWith('data: '));
        if (!line) continue;
        try { received.push(JSON.parse(line.slice(6))); } catch { /* ignore */ }
      }
    }
  })();

  // 2) 等桥接发现并挂载目标
  const t0 = Date.now();
  while (Date.now() - t0 < 12000 && !received.some((m) => m.type === 'attached' && m.build === 'legacy')) {
    await sleep(300);
  }
  const attached = received.find((m) => m.type === 'attached' && m.build === 'legacy');
  assert(!!attached, 'SSE 收到 attached(legacy)：' + (attached ? attached.url : '超时'));

  // 3) 用独立 CDP 会话点击按钮
  const target = (await listPageTargets(CDP_PORT)).find((t) => t.url.includes('/legacy/inspect/'));
  assert(!!target, '找到 legacy 检视页 target');
  cdp = new CDPClient(target.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.evaluate(`document.querySelector('#btn-analyze').click()`);
  console.log('[live-check] 已点击开始检视，等待实时事件…');

  // 4) 收集足够事件（缩放延迟下整条链约 1.5s，给 12s）
  await sleep(12000);
  sseDone = true;
  try { await reader.cancel(); } catch {}

  const occs = received.filter((m) => m.type === 'occ' && m.build === 'legacy').map((m) => m.occ);
  assert(occs.length >= 5, `SSE 推送 occ 事件 ${occs.length} 个（>=5）`);
  const chunkOccs = occs.filter((o) => o.role === 'coreChunk' || o.name.includes('chunk-'));
  const dataOccs = occs.filter((o) => o.role === 'analysisApi' || o.url.includes('/api/wq/analysis'));
  assert(chunkOccs.length >= 1, `实时收到核心 chunk 事件 ${chunkOccs.length} 个`);
  assert(dataOccs.length >= 1 && dataOccs.some((o) => o.state === 'done'), '实时收到 analysis 完成事件');
  const pendingSeen = occs.some((o) => o.state === 'pending');
  const doneSeen = occs.some((o) => o.state === 'done' || o.status === 200);
  assert(pendingSeen || chunkOccs.some((o) => o.state !== 'done'), '能观察到等待中的请求状态');
  assert(doneSeen, '能观察到完成状态');
  const withFrames = occs.some((o) => Array.isArray(o.initiatorFrames) && o.initiatorFrames.length);
  assert(withFrames, 'occ 携带 initiator 触发栈帧');
  console.log('[live-check] 事件类型统计：', received.reduce((a, m) => (a[m.type] = (a[m.type] || 0) + 1, a), {}));
} catch (e) {
  console.error('[verify-live] 执行失败：', e);
  process.exitCode = 1;
} finally {
  sseDone = true;
  if (cdp) try { cdp.close(); } catch {}
  try { chrome.kill('SIGTERM'); } catch {}
  await sleep(1000);
  try { chrome.kill('SIGKILL'); } catch {}
  server.close();
  setTimeout(() => process.exit(process.exitCode || 0), 300);
}
