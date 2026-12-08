// 生成一张总览预览图（账本首页 + 产物比较 + 证据页），用于 README / 交付检查
import { launchChrome } from './cdp.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';

const port = 4190;
const root = path.resolve(process.cwd(), 'ledger');
const capturesRoot = path.resolve(process.cwd(), 'captures');
const server = http.createServer(async (req, res) => {
  const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let candidates = [path.join(root, rel === '/' ? '/public/index.html' : rel), path.join(root, 'public', rel)];
  if (rel.startsWith('/captures/')) candidates.push(path.join(capturesRoot, rel.slice('/captures/'.length)));
  let file = null;
  for (const c of candidates) { try { if ((await fs.stat(c)).isFile()) { file = c; break; } } catch {} }
  if (!file) return res.writeHead(404).end('nf');
  res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.json') ? 'application/json' : file.endsWith('.jpg') ? 'image/jpeg' : 'text/html; charset=utf-8' });
  res.end(await fs.readFile(file));
});
await new Promise((r) => server.listen(port, '127.0.0.1', r));

const chrome = await launchChrome(9341);
const { client } = chrome;
async function grab(name, actions) {
  const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });
  await client.send('Page.enable', {}, sessionId);
  await client.send('Runtime.enable', {}, sessionId);
  await client.send('Emulation.setDeviceMetricsOverride', { width: 1380, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  await client.send('Page.navigate', { url: `http://127.0.0.1:${port}/` }, sessionId);
  await new Promise((r) => setTimeout(r, 1200));
  for (const expr of actions || []) {
    await client.send('Runtime.evaluate', { expression: expr, awaitPromise: true }, sessionId);
    await new Promise((r) => setTimeout(r, 500));
  }
  const m = await client.send('Page.getLayoutMetrics', {}, sessionId);
  await client.send('Emulation.setDeviceMetricsOverride', { width: 1380, height: Math.min(m.cssContentSize.height, 4200), deviceScaleFactor: 1, mobile: false }, sessionId);
  await new Promise((r) => setTimeout(r, 350));
  const shot = await client.send('Page.captureScreenshot', { format: 'jpeg', quality: 85, captureBeyondViewport: true }, sessionId);
  await fs.writeFile(path.join(root, 'public', name), Buffer.from(shot.data, 'base64'));
  await client.send('Target.closeTarget', { targetId });
}
await grab('preview-ledger.jpg', []);
await grab('preview-compare.jpg', [`document.querySelectorAll('#tabs .tab')[1].click()`]);
await grab('preview-evidence.jpg', [`document.querySelectorAll('.seg-btn')[0].click()`, `document.querySelectorAll('#tabs .tab')[2].click()`]);
await chrome.close();
server.close();
console.log('previews written');
