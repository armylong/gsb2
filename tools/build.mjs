// tools/build.mjs —— 可复现构建器
//
// 产出 dist/<variant>/ 三个静态站点：
//   baseline     拆包前：main + ui + parts-diagram 被极小打包器拼成单个 app.js，
//                零件模块随入口一起执行，没有独立 chunk 请求。
//   split-bad    拆包（缺陷复现）：原生 ESM 动态 import 独立 parts-diagram.js，
//                #parts-slot 初始为空、无预留高度；慢资源到达后整块插入 -> 布局位移。
//   split-fixed  拆包（修复）：同样的 chunk 拆分，但 #parts-slot 内放置与终态
//                同栅格、同行高的骨架（含可读零件名称），预留高度与终态严格相等。
//
// 用法：node tools/build.mjs [--clean]

import { rm, mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PARTS } from '../sample/src/parts-diagram.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'sample', 'src');
export const DIST = path.join(ROOT, 'dist');

const read = (name) => readFile(path.join(SRC, name), 'utf8');
const write = (file, content) => writeFile(file, content);

// split-fixed 的骨架：行结构/行高/栅格类名与真实模块一致，保证等高、零位移；
// 同时直接写出 8 个零件名称，使慢 chunk 期间页面仍可读。
function skeletonHtml() {
  const rows = PARTS.map(
    (p) => `              <li class="part-row" aria-hidden="true">
                <span class="p-no">${p.id}</span>
                <span class="p-name">${p.name}</span>
              </li>`
  ).join('\n');
  return `
        <div class="parts-skeleton">
          <div class="parts-grid">
            <div class="sk-figure" aria-hidden="true">
              <div class="sk-shimmer"></div>
              <span class="sk-caption">图 2 零件示意图加载中…（${PARTS.length} 个编号件）</span>
            </div>
            <div class="sk-legend">
              <div class="sk-legend-head"><strong>零件清单</strong><span>名称已就绪，图示加载中</span></div>
              <ol class="parts-list">
${rows}
              </ol>
            </div>
          </div>
        </div>`;
}

function renderIndexHtml({ buildMode, entryTag, slotContent }) {
  return read('index.html').then((tpl) =>
    tpl
      .replaceAll('__BUILD_MODE__', buildMode)
      .replaceAll('__ENTRY_TAG__', entryTag)
      .replaceAll('__PARTS_SLOT_CONTENT__', slotContent)
  );
}

// 极小的专用打包器：只处理本样稿的 ESM 子集
// （单行相对 import、`export function/const`；动态 import 接缝由调用方替换）。
async function buildBaselineBundle() {
  const mainSrc = await read('main.js');
  const uiSrc = await read('ui.js');
  const partsSrc = await read('parts-diagram.js');

  const stripExports = (src) => src.replace(/^export\s+(function|const|let|class)\s+/gm, '$1 ');
  const stripImports = (src) =>
    src.replace(/^\s*import\s+[^;]+;\s*$/gm, '');

  // baseline：整块异步拆包引导替换为同步初始化（零件模块已内联到同一 bundle，
  // 在模块求值阶段、首次绘制前完成渲染，因此首帧即终态、无挂载位移）
  const bootReplaced = mainSrc.replace(
    /\/\* @@PARTS_BOOT:START@@ \*\/[\s\S]*?\/\* @@PARTS_BOOT:END@@ \*\//,
    `// baseline 拆包前单包：零件模块已内联，同步渲染\ninitPartsDiagram(partsSlot);`
  );

  const banner =
    '/* app.js — baseline 拆包前单包构建（由 tools/build.mjs 生成，勿手改）\n' +
    ' * 模块顺序：ui.js -> parts-diagram.js -> main.js；零件模块已内联，无独立 chunk。\n' +
    ' */\n';

  const bundle = [
    banner,
    '/* ===== ui.js ===== */',
    stripImports(stripExports(uiSrc)).trim(),
    '',
    '/* ===== parts-diagram.js ===== */',
    stripImports(stripExports(partsSrc)).trim(),
    '',
    '/* ===== main.js ===== */',
    stripImports(bootReplaced).trim(),
    '',
  ].join('\n');

  return bundle;
}

async function copySharedSplitAssets(dir) {
  await write(path.join(dir, 'styles.css'), await read('styles.css'));
  await write(path.join(dir, 'ui.js'), await read('ui.js'));
  await write(path.join(dir, 'main.js'), await read('main.js'));
  await write(path.join(dir, 'parts-diagram.js'), await read('parts-diagram.js'));
}

async function buildVariant(name) {
  const dir = path.join(DIST, name);
  await mkdir(dir, { recursive: true });

  if (name === 'baseline') {
    const html = await renderIndexHtml({
      buildMode: 'baseline',
      // 拆包前：去 import/export 后的单包作为末尾经典脚本同步执行，
      // 在首次绘制前完成零件渲染（首帧即终态）。
      entryTag: '<script src="./app.js"></script>',
      slotContent: '',
    });
    await write(path.join(dir, 'index.html'), html);
    await write(path.join(dir, 'styles.css'), await read('styles.css'));
    await write(path.join(dir, 'app.js'), await buildBaselineBundle());
    return;
  }

  if (name === 'split-bad') {
    const html = await renderIndexHtml({
      buildMode: 'split-bad',
      entryTag: '<script type="module" src="./main.js"></script>',
      slotContent: '', // 缺陷：空挂载点，无骨架、无预留高度
    });
    await write(path.join(dir, 'index.html'), html);
    await copySharedSplitAssets(dir);
    return;
  }

  if (name === 'split-fixed') {
    const html = await renderIndexHtml({
      buildMode: 'split-fixed',
      entryTag: '<script type="module" src="./main.js"></script>',
      slotContent: skeletonHtml(),
    });
    await write(path.join(dir, 'index.html'), html);
    await copySharedSplitAssets(dir);
    return;
  }

  throw new Error(`unknown variant: ${name}`);
}

export async function buildAll({ clean = true } = {}) {
  if (clean && existsSync(DIST)) {
    await rm(DIST, { recursive: true, force: true });
  }
  await mkdir(DIST, { recursive: true });
  const variants = ['baseline', 'split-bad', 'split-fixed'];
  const info = { builtAt: new Date().toISOString(), variants: {} };

  for (const v of variants) {
    await buildVariant(v);
    const files = await readdir(path.join(DIST, v));
    const sizes = {};
    for (const f of files) {
      const stat = await (await import('node:fs/promises')).stat(path.join(DIST, v, f));
      sizes[f] = stat.size;
    }
    info.variants[v] = { files, sizes };
  }

  await write(path.join(DIST, 'build-info.json'), JSON.stringify(info, null, 2));

  const total = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  console.log('[build] dist/ 已生成三个构建：');
  for (const v of variants) {
    console.log(`  - ${v.padEnd(12)} ${total(info.variants[v].sizes).toString().padStart(6)} B  ${Object.keys(info.variants[v].sizes).join(', ')}`);
  }
  return info;
}

// 允许直接 `node tools/build.mjs`
if (import.meta.url === `file://${process.argv[1]}`) {
  buildAll({ clean: process.argv.includes('--clean') || !existsSync(DIST) })
    .then(() => console.log('[build] 完成。可用 `npm run serve` 手动回放，或 `npm run replay` 一键采集+报告。'))
    .catch((err) => { console.error('[build] 失败：', err); process.exit(1); });
}
