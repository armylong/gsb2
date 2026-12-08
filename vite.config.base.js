// 两套构建共用同一份页面源码，只有 pica 的入口解析不同：
// - before：两个功能分别解析到 pica 的两个不同产物（ESM vs CJS），复现“同一图片库打两份”；
// - after：都解析到同一个 ESM 产物，依赖去重，交给 Rollup 提升为共享 chunk。
//
// Vite 8 使用 Rolldown 作为打包器；generateBundle 里仍可拿到每个 chunk 的
// modules / imports / dynamicImports，构建审计脚本据此判断谁进了哪个包。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.dirname(fileURLToPath(import.meta.url));
export const nodeModules = path.join(repoRoot, 'node_modules');

export const picaEsm = path.join(nodeModules, 'pica/dist/pica.mjs');
export const picaCjs = path.join(nodeModules, 'pica/dist/pica.js');

export const sharedAliases = [
  { find: /^#pica$/, replacement: picaEsm },
  { find: /^#pica-export$/, replacement: picaEsm },
  { find: /^pica$/, replacement: picaEsm },
  { find: /^pica\/dist\/pica\.mjs$/, replacement: picaEsm },
  { find: /^pica\/dist\/pica\.js$/, replacement: picaEsm },
  { find: /^pica\/browser$/, replacement: picaEsm },
];

export const duplicateAliases = [
  { find: /^#pica$/, replacement: picaEsm },
  { find: /^#pica-export$/, replacement: picaCjs },
  { find: /^pica$/, replacement: picaEsm },
  { find: /^pica\/dist\/pica\.mjs$/, replacement: picaEsm },
  { find: /^pica\/dist\/pica\.js$/, replacement: picaCjs },
  { find: /^pica\/browser$/, replacement: picaCjs },
];
