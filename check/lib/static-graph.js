// 引擎一：构建依赖分析（静态）。
// 读 Vite manifest，从入口沿 imports 做闭包；动态 import 停在边界内，
// 不进首屏闭包，只有显式声明为「交互」的动态块才计入交互增量。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function loadManifest(distDir) {
  return JSON.parse(readFileSync(join(distDir, '.vite/manifest.json'), 'utf8'));
}

// 从 manifest 的一个 key 出发，沿静态 imports 递归收集产物文件。
// 注意 key（模块名）与 file（产物名）要分开去重：
// Vite 里 src/pages/home.js 这种 key 和 home-[hash].js 这种 file 可能同名撞车，
// 放进同一个 Set 会把页面 chunk 自己的文件吞掉。
function collectStatic(manifest, startKey, seenKeys, files) {
  const node = manifest[startKey];
  if (!node) return;
  if (node.file) files.add(node.file);
  for (const css of node.css || []) files.add(css);
  for (const imp of node.imports || []) {
    if (!seenKeys.has(imp)) {
      seenKeys.add(imp);
      collectStatic(manifest, imp, seenKeys, files);
    }
  }
}

// 解析构建产物 index.html 里的直接引用（favicon、入口脚本等）
// manifest 只描述 JS/CSS 模块图，html 里的 <link rel=icon> 要单独捞
export function parseHtmlRefs(distDir) {
  const html = readFileSync(join(distDir, 'index.html'), 'utf8');
  const refs = ['index.html'];
  const re = /(?:src|href)\s*=\s*["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(html))) {
    let url = m[1];
    if (url.startsWith('/')) url = url.slice(1);
    if (!url.startsWith('http')) refs.push(url);
  }
  return [...new Set(refs)];
}

// BFS 找「产物文件 <- 静态 import 链 <- 路由入口」的引入链，
// 返回的是 manifest key 链，展示时再转成人话
function findImporterChain(manifest, targetFile, startKeys) {
  const queue = startKeys.map((k) => [k]);
  const seen = new Set(startKeys);
  while (queue.length) {
    const chain = queue.shift();
    const node = manifest[chain[chain.length - 1]];
    if (!node) continue;
    if (node.file === targetFile) return chain;
    for (const imp of node.imports || []) {
      if (!seen.has(imp)) {
        seen.add(imp);
        queue.push([...chain, imp]);
      }
    }
  }
  return null;
}

function labelOf(manifest, key) {
  const node = manifest[key];
  if (node?.src) return node.src;
  if (node?.name) return `共享 chunk: ${node.name}`;
  return key;
}

export function analyzeStatic(distDir, routes, interactions) {
  const manifest = loadManifest(distDir);
  const htmlRefs = parseHtmlRefs(distDir);
  const ENTRY = 'index.html';

  const result = {};
  for (const route of routes) {
    // 首屏闭包 = html 直接引用 + 入口静态闭包 + 路由 chunk 静态闭包
    const seenKeys = new Set();
    const files = new Set(htmlRefs);
    collectStatic(manifest, ENTRY, seenKeys, files);
    collectStatic(manifest, route.manifestKey, seenKeys, files);

    // 交互增量：配置里声明的动态入口（manifest 的 dynamicImports 目标），
    // 减去首屏已计入的部分（共用资源同一条访问只记一次）
    const interactionFiles = new Set();
    const wantedInteractions = interactions.filter((i) => i.route === route.id);
    for (const inter of wantedInteractions) {
      collectStatic(manifest, inter.manifestKey, new Set(), interactionFiles);
    }
    const interactionOnly = [...interactionFiles].filter((f) => !files.has(f));

    // 为每个首屏资源标注引入入口链
    const startKeys = [ENTRY, route.manifestKey];
    const introducers = {};
    for (const f of files) {
      if (f === 'index.html' || htmlRefs.includes(f)) {
        introducers[f] = ['index.html 直接引用'];
        continue;
      }
      const chain = findImporterChain(manifest, f, startKeys);
      introducers[f] = chain ? chain.map((k) => labelOf(manifest, k)) : ['（未在依赖图中找到引入链）'];
    }
    for (const f of interactionOnly) {
      const inter = wantedInteractions[0];
      introducers[f] = [`交互「${inter?.label || 'dynamic'}」动态加载: ${inter?.manifestKey || ''}`];
    }

    result[route.id] = {
      firstScreen: [...files],
      interaction: interactionOnly,
      introducers,
    };
  }
  return result;
}
