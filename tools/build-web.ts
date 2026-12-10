/**
 * 合规重构版 Web 构建（esbuild）。
 *
 *  - app：app/src/main.ts 为入口，bundle + ESM + 代码分割；
 *    查询/排序/表格在主包，导出器、统计看板、注入演练模块为按需 chunk（真实动态 import）；
 *  - audit：审计台单入口；
 *  - 拷贝 HTML / CSS / 门户 / favicon 到 dist 对应目录。
 *
 * 构建产物中不存在任何内联脚本 / 内联事件 / 内联样式块（HTML 仅引用同源外部资源）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
// 编译产物位于 <repo>/build/node/tools/，回退三级到仓库根。
const REPO_ROOT = path.resolve(here, '../../..');
const DIST = path.join(REPO_ROOT, 'dist');

async function buildApp(): Promise<void> {
  const outdir = path.join(DIST, 'app', 'assets');
  fs.rmSync(path.join(DIST, 'app'), { recursive: true, force: true });
  fs.mkdirSync(outdir, { recursive: true });

  await build({
    entryPoints: [path.join(REPO_ROOT, 'app', 'src', 'main.ts')],
    outdir,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022', 'chrome120', 'safari17'],
    splitting: true,
    sourcemap: true,
    minify: false,
    legalComments: 'none',
    entryNames: '[name]',
    chunkNames: 'chunks/[name]',
    logLevel: 'info',
    define: {
      __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    },
  });

  fs.copyFileSync(path.join(REPO_ROOT, 'app', 'index.html'), path.join(DIST, 'app', 'index.html'));
  fs.copyFileSync(path.join(REPO_ROOT, 'app', 'src', 'styles', 'main.css'), path.join(outdir, 'main.css'));
  console.log('[build:web] 合规版 app 构建完成 → dist/app（含按需 chunks/）');
}

async function buildAudit(): Promise<void> {
  const outdir = path.join(DIST, 'audit', 'assets');
  fs.rmSync(path.join(DIST, 'audit'), { recursive: true, force: true });
  fs.mkdirSync(outdir, { recursive: true });

  await build({
    entryPoints: [path.join(REPO_ROOT, 'audit', 'src', 'audit.ts')],
    outdir,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022', 'chrome120'],
    sourcemap: true,
    minify: false,
    legalComments: 'none',
    entryNames: '[name]',
    logLevel: 'info',
  });

  fs.copyFileSync(path.join(REPO_ROOT, 'audit', 'index.html'), path.join(DIST, 'audit', 'index.html'));
  fs.copyFileSync(path.join(REPO_ROOT, 'audit', 'src', 'audit.css'), path.join(outdir, 'audit.css'));
  console.log('[build:web] 审计台 audit 构建完成 → dist/audit');
}

async function buildPortal(): Promise<void> {
  const out = path.join(DIST, 'portal');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  await build({
    entryPoints: [path.join(REPO_ROOT, 'portal', 'portal.ts')],
    outdir: out,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022', 'chrome120'],
    sourcemap: true,
    minify: false,
    legalComments: 'none',
    entryNames: '[name]',
    logLevel: 'info',
  });

  // 门户 HTML / CSS 原样拷贝（HTML 仅引用 /portal/portal.js 与 /portal/portal.css）。
  fs.copyFileSync(path.join(REPO_ROOT, 'portal', 'index.html'), path.join(out, 'index.html'));
  fs.copyFileSync(path.join(REPO_ROOT, 'portal', 'portal.css'), path.join(out, 'portal.css'));
  fs.copyFileSync(path.join(REPO_ROOT, 'shared-assets', 'favicon.svg'), path.join(DIST, 'favicon.svg'));
  console.log('[build:web] 门户 portal（TS 打包）+ favicon 完成 → dist/portal、dist/favicon.svg');
}

async function main(): Promise<void> {
  await buildApp();
  await buildAudit();
  await buildPortal();
  console.log('[build:web] 全部 Web 产物构建完成。');
}

main().catch((err) => {
  console.error('[build:web] 构建失败:', err);
  process.exit(1);
});
