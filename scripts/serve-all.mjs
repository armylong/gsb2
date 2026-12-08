/*
 * serve-all.mjs —— 同时启动三个本地发布样例服务，供人工在浏览器里点击核对。
 *
 *   好版本·根目录      http://127.0.0.1:8788/
 *   好版本·子目录      http://127.0.0.1:8789/flora/
 *   损坏样例·档案子目录 http://127.0.0.1:8790/archive/flora/
 *
 * 前置：先执行 `npm run build && npm run make:broken`（npm run verify 也会自动构建）。
 * Ctrl-C 一并停止三个服务。
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVE = path.join(ROOT, 'scripts', 'serve.mjs');

const JOBS = [
  { name: 'root  ', args: [SERVE, 'dist/root', '--port', '8788'], url: 'http://127.0.0.1:8788/' },
  { name: 'sub   ', args: [SERVE, 'dist/sub', '--mount', '/flora', '--port', '8789'], url: 'http://127.0.0.1:8789/flora/' },
  { name: 'broken', args: [SERVE, 'samples/broken-release', '--mount', '/archive/flora', '--port', '8790'], url: 'http://127.0.0.1:8790/archive/flora/' }
];

const children = [];
for (const job of JOBS) {
  const child = spawn(process.execPath, job.args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  const prefix = `\x1b[36m[${job.name}]\x1b[0m `;
  child.stdout.on('data', (d) => process.stdout.write(String(d).split('\n').filter(Boolean).map((l) => prefix + l + '\n').join('')));
  child.stderr.on('data', (d) => process.stderr.write(prefix + d));
  child.on('exit', (code) => console.log(prefix + `服务退出 code=${code}`));
  console.log(`[serve-all] ${job.name} → ${job.url}`);
}
console.log('[serve-all] 三个样例已启动，Ctrl-C 停止全部服务');

const shutdown = () => {
  for (const c of children) c.kill('SIGINT');
  setTimeout(() => process.exit(0), 300);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
