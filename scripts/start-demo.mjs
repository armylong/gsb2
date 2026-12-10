#!/usr/bin/env node
/**
 * 一键启动本地演示环境（两个源）：
 *   - 主应用 + 子窗体：Vite 开发服务器 http://localhost:5173
 *   - 模拟跨源攻击者站：http://localhost:4179/attacker.html
 *
 * 用法:
 *   node scripts/start-demo.mjs            # dev 模式（vite dev，源码热更新）
 *   node scripts/start-demo.mjs --preview  # 先构建，再用 vite preview（4173）
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const usePreview = process.argv.includes('--preview');

const children = [];

function run(name, cmd, args, opts = {}) {
  const child = spawn(cmd, args, {
    cwd: repoRoot,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: process.env,
    ...opts,
  });
  child.on('exit', (code) => {
    shutdown(code ?? 0);
  });
  children.push(child);
  return child;
}

function shutdown(code) {
  for (const c of children) {
    if (!c.killed) c.kill('SIGTERM');
  }
  setTimeout(() => process.exit(code), 300);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

// 跨源攻击者站点（始终直接服务 public/，attacker.html 为纯静态演示页）
run('attacker', process.execPath, [path.join(repoRoot, 'scripts/attacker-server.mjs'), '4179', 'public']);

if (usePreview) {
  // 预览模式要求 dist 已构建；若不存在则先构建
  const { existsSync } = await import('node:fs');
  if (!existsSync(path.join(repoRoot, 'dist/index.html'))) {
    console.log('[demo] 未发现 dist/，先执行 npm run build ...');
    const build = spawn('npm', ['run', 'build'], { cwd: repoRoot, stdio: 'inherit' });
    build.on('exit', (code) => {
      if (code !== 0) process.exit(code ?? 1);
      run('preview', 'npm', ['run', 'preview']);
    });
  } else {
    run('preview', 'npm', ['run', 'preview']);
  }
  console.log('[demo] 主应用(预览): http://localhost:4173/  安全模式默认开启');
} else {
  run('vite', path.join(repoRoot, 'node_modules/.bin/vite'), []);
  console.log('[demo] 主应用(开发): http://localhost:5173/  安全模式默认开启');
}
console.log('[demo] 跨源攻击站:   http://localhost:4179/attacker.html');
console.log('[demo] 提示: 主页面右上角可切换「漏洞对照模式」，右侧「攻击演练台」可一键执行全部对抗输入');
