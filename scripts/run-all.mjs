// 一键演示：三版本构建 → 本地服务器 → 真实 Chrome 冷开与跨版本回访 → 证据落盘 → 对比报告
import { spawn, spawnSync } from 'node:child_process';
import { rm, symlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const releases = join(root, 'releases');
const current = join(releases, 'current');
const PORT = process.env.PORT ?? 8123;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((res, rej) => {
    const p = spawn(cmd, args, { stdio: 'inherit', cwd: root });
    p.on('exit', (code) => (code === 0 ? res() : rej(new Error(`${cmd} ${args.join(' ')} → ${code}`))));
  });

async function main() {
  // 1) 三版本构建
  await run('npm', ['run', 'build:all']);

  // 2) 初始发布 v1（软链；后续由服务器 /__publish 端点原子切换）
  await rm(current, { recursive: true, force: true });
  await rm(join(releases, 'server-access.ndjson'), { force: true });
  await symlink(join(releases, 'v1'), current, 'dir');

  // 3) 启动静态服务器（常驻，跨版本不重启，保证缓存键的 origin 完全一致）
  const server = spawn(process.execPath, [join(root, 'tools/server.mjs')], {
    cwd: root,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...process.env,
      PORT: String(PORT),
      SERVE_ROOT: current,
      ACCESS_LOG: join(releases, 'server-access.ndjson'),
    },
  });
  await sleep(800);

  try {
    // 4) 真实 Chrome：全新用户目录冷开 → 阶段内显式切 v2/v3 → 跨版本回访
    await new Promise((res, rej) => {
      const p = spawn(process.execPath, [join(root, 'tools/trace-cdp.mjs')], {
        cwd: root,
        stdio: 'inherit',
        env: { ...process.env, PORT: String(PORT), TRACE_OUT: join(releases, 'trace.json') },
      });
      p.on('exit', (code) => (code === 0 ? res() : rej(new Error('trace 失败 ' + code))));
    });

    // 5) 生成静态对比报告页
    await run('npm', ['run', 'report']);
  } finally {
    server.kill('SIGTERM');
    await sleep(300);
  }

  const open = spawnSync('open', [join(releases, 'report/index.html')]);
  if (open.status === 0) console.log('[done] 已在浏览器打开对比报告页');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
