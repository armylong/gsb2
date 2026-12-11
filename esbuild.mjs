import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';

// 总览为入口;对照细看(detail.ts)通过动态 import 拆成独立 chunk,
// 冷开时浏览器只取总览相关代码。
await build({
  entryPoints: ['src/app/overview.ts'],
  bundle: true,
  splitting: true,
  format: 'esm',
  minify: true,
  target: 'es2022',
  outdir: 'public/app',
  sourcemap: false,
});
mkdirSync('public/app', { recursive: true });
copyFileSync('src/app/index.html', 'public/index.html');
copyFileSync('src/app/style.css', 'public/app/style.css');
console.log('build ok');
