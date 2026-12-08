/**
 * 构建：阅读包 + 记账区面板包（单独分块）
 *
 * 输出：
 *   dist/assets/site.js   页面阅读包（含采集、生命周期、页面交互）
 *   dist/assets/shared-*.js 首屏共享块（访问归档 + 快照逻辑）
 *   dist/assets/ledger-panel-*.js 记账区面板，只有点击开关时才被 import
 *   dist/assets/panel.css 面板样式
 */
import { build } from 'esbuild';
import { copyFile, mkdir, rm, readdir, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const outdir = join(root, 'dist', 'assets');

await rm(join(root, 'dist'), { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

const result = await build({
  entryPoints: { site: join(root, 'src', 'pages', 'site.js') },
  outdir,
  bundle: true,
  format: 'esm',
  splitting: true,
  target: ['chrome100', 'firefox100', 'safari16'],
  minify: false,
  sourcemap: false,
  metafile: true,
  logLevel: 'info',
  chunkNames: 'shared-[name]-[hash]',
  assetNames: 'asset-[name]-[hash]',
});

await copyFile(join(root, 'src', 'ledger', 'panel.css'), join(outdir, 'panel.css'));

const sizes = [];
for (const [file, info] of Object.entries(result.metafile.outputs)) {
  sizes.push({ file: file.replace(join(root, ''), ''), bytes: info.bytes });
}
sizes.sort((a, b) => b.bytes - a.bytes);
console.log(JSON.stringify(sizes, null, 2));

const files = await readdir(outdir);
for (const f of files) {
  const s = await stat(join(outdir, f));
  console.log(`${f}\t${s.size}`);
}
