// 构建后预渲染：用 react-dom/server 把同一份正文渲染进 dist 的两个页面，
// 保证“打开链接即看到正文”不依赖 JS 下载执行。
import { build } from 'esbuild';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ssrOut = resolve(root, 'node_modules/.cache/prerender/ssr.mjs');

await build({
  entryPoints: [resolve(root, 'scripts/ssr-entry.jsx')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  jsx: 'automatic',
  // react-dom/server.node 走 CJS require，打成 ESM 会触发 dynamic require 错误，
  // 让 Node 直接从 node_modules 解析即可
  external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/*'],
  outfile: ssrOut,
  logLevel: 'warning',
});

const { renderEager, renderLazy } = await import(pathToFileURL(ssrOut).href);

const pages = [
  { html: 'dist/pages/eager/index.html', markup: renderEager() },
  { html: 'dist/pages/lazy/index.html', markup: renderLazy() },
];

for (const page of pages) {
  const file = resolve(root, page.html);
  if (!existsSync(file)) throw new Error(`构建产物缺失：${file}`);
  let html = readFileSync(file, 'utf8');
  if (!html.includes('<!--PRERENDER_ROOT-->')) {
    throw new Error(`${page.html} 中找不到占位注释 <!--PRERENDER_ROOT-->`);
  }
  html = html.replace('<!--PRERENDER_ROOT-->', page.markup);
  writeFileSync(file, html);
  console.log(`prerendered: ${page.html} (${page.markup.length} chars)`);
}
