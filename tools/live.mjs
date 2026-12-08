/**
 * 实时复现/演示入口：启动本地慢请求服务 + 本机真实 Chrome（带 CDP 调试端口、独立配置目录），
 * 并打开三个标签页：面板（实时模式）、legacy 检视页、improved 检视页。
 *
 * 用法：npm run live   （Ctrl-C 退出，会关闭自己启动的 Chrome 与服务）
 * 然后在任一检视页点「开始检视」「高级比对」、选择故障样本、刷新重开，
 * 面板「实时 Chrome」页签会按 CDP 事件实时画出依赖与瀑布（等待中/失败/缓存可见）。
 */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, ROOT } from '../server/server.mjs';
import { launchChrome, findChrome, waitForCdp } from './lib/cdp.mjs';

const PORT = Number(process.env.PORT || 8090);
const CDP_PORT = Number(process.env.WQ_CDP_PORT || 9222);
process.env.PORT = String(PORT);
process.env.WQ_CDP_PORT = String(CDP_PORT);

const server = createServer();
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const chromePath = findChrome();
if (!chromePath) {
  console.error('未找到本机 Chrome，可用 CHROME_BIN=/path/to/Chrome npm run live');
  server.close();
  process.exit(1);
}

const profileDir = path.join(ROOT, '.runtime', 'live-profile');
await mkdir(profileDir, { recursive: true });

const chrome = launchChrome({
  chromePath,
  port: CDP_PORT,
  userDataDir: profileDir,
  headless: false,
  windowSize: '1440,940',
  urls: [
    `http://127.0.0.1:${PORT}/panel/index.html?build=legacy&mode=live`,
    `http://127.0.0.1:${PORT}/legacy/inspect/index.html?indicator=turbidity`,
    `http://127.0.0.1:${PORT}/improved/inspect/index.html?indicator=turbidity`
  ]
});

waitForCdp(CDP_PORT, 20000)
  .then((v) => console.log(`[live] Chrome CDP 就绪：${v.Browser || ''} @ ${CDP_PORT}`))
  .catch((e) => console.warn('[live] CDP 等待失败（桥接会持续重试）：', e.message));

console.log('');
console.log('  实时演示已启动：');
console.log(`  面板(实时)  http://127.0.0.1:${PORT}/panel/index.html?build=legacy&mode=live`);
console.log(`  串联构建    http://127.0.0.1:${PORT}/legacy/inspect/index.html?indicator=turbidity`);
console.log(`  改进产物    http://127.0.0.1:${PORT}/improved/inspect/index.html?indicator=turbidity`);
console.log('  在检视页点击按钮即可在面板看到实时触发链；Ctrl-C 退出。');
console.log('');

let shutting = false;
function shutdown() {
  if (shutting) return;
  shutting = true;
  try { chrome.kill('SIGTERM'); } catch { /* ignore */ }
  setTimeout(() => { try { chrome.kill('SIGKILL'); } catch { /* ignore */ } }, 3000);
  server.close();
  setTimeout(() => process.exit(0), 500);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
