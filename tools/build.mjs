/**
 * 生产包构建脚本：同一套站点源码 -> 两份可直接访问的“生产产物”。
 *
 *   builds/legacy/    串联等待构建：点击后才注入 chunk-[hash].js，
 *                     chunk 注入面板 CSS 并等待 load，再请求分析数据（串行链）。
 *   builds/improved/  改进产物：HTML 预加载核心 chunk、直接链接面板 CSS，
 *                     chunk 执行后样式与数据并行。
 *
 * 两份产物文件名都带内容哈希、JS 经过压缩并带 sourcemap，manifest.json
 * 记录“哈希文件名 -> 源码角色”的拆包映射（依赖关系本身仍以 Chrome CDP 为准）。
 *
 * 用法：npm run build
 */
import { build as esbuild } from 'esbuild';
import { rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_SITE = path.join(ROOT, 'src', 'site');
const OUT_ROOT = path.join(ROOT, 'builds');

const VARIANTS = {
  legacy: {
    label: '串联等待构建',
    strategy: {
      trigger: 'click -> inject classic chunk',
      coreChunk: 'injected on click, real network first time',
      panelCss: 'injected by chunk, load awaited before data',
      data: 'fetched after css load (serial)',
      preloadCore: false,
      parallelCssData: false
    },
    headTags: () => ''
  },
  improved: {
    label: '改进产物（预加载 + 并行）',
    strategy: {
      trigger: 'html preload core chunk + linked panel css',
      coreChunk: 'preload as=script at page load; click injection hits cache',
      panelCss: 'linked in HTML head with data-wq-panel-css',
      data: 'fetched in parallel with css readiness',
      preloadCore: true,
      parallelCssData: true
    },
    headTags: (assets, prefix) =>
      [
        `<link rel="preload" as="script" href="${prefix}${assets.coreChunk}">`,
        `<link rel="stylesheet" href="${prefix}${assets.panelCss}" data-wq-panel-css>`
      ].join('\n  ')
  }
};

async function buildEntry({ entry, outdir, entryName, define = {}, minify = true, sourcemap = true }) {
  const result = await esbuild({
    entryPoints: [entry],
    outdir,
    entryNames: entryName,
    bundle: true,
    format: 'iife',
    target: ['es2020', 'chrome120'],
    minify,
    sourcemap,
    define,
    write: false,
    legalComments: 'none',
    logLevel: 'warning'
  });
  await mkdir(outdir, { recursive: true });
  const files = [];
  for (const f of result.outputFiles) {
    const rel = path.relative(outdir, f.path).split(path.sep).join('/');
    await mkdir(path.dirname(f.path), { recursive: true });
    await writeFile(f.path, f.contents);
    files.push({ path: f.path, rel, size: f.contents.length });
  }
  const js = files.find((f) => f.rel.endsWith('.js') && !f.rel.endsWith('.js.map'));
  const css = files.find((f) => f.rel.endsWith('.css'));
  const map = files.find((f) => f.rel.endsWith('.js.map'));
  return { files, js: js ? js.rel : null, css: css ? css.rel : null, map: map ? map.rel : null };
}

function assetPrefixFor(htmlRel) {
  const dir = path.dirname(htmlRel); // '.' for root
  return dir === '.' ? '' : '../'.repeat(dir.split('/').length);
}

async function renderHtml(templateRel, outHtmlRel, tokens) {
  const src = path.join(SRC_SITE, templateRel);
  let html = await readFile(src, 'utf8');
  for (const [key, value] of Object.entries(tokens)) {
    html = html.split(key).join(value);
  }
  const outPath = path.join(OUT_ROOT, tokens.__outDir, outHtmlRel);
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, html, 'utf8');
}

async function buildVariant(variant) {
  const cfg = VARIANTS[variant];
  const outDir = path.join(OUT_ROOT, variant);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  // 1) 不依赖哈希结果的样式
  const siteCss = await buildEntry({
    entry: path.join(SRC_SITE, 'assets', 'site.css'),
    outdir: outDir,
    entryName: 'assets/site-[hash]'
  });
  const panelCss = await buildEntry({
    entry: path.join(SRC_SITE, 'inspect', 'inspect-panel.css'),
    outdir: outDir,
    entryName: 'assets/inspect-panel-[hash]'
  });

  // 2) 延迟核心 chunk（需要面板 CSS 的最终哈希名）
  //    核心只被 inspect/index.html（位于 <root>/inspect/）动态引用，
  //    所以运行时 URL 要用相对该页面的 ../assets/...，否则会解析到 inspect/assets/ 下 404。
  const core = await buildEntry({
    entry: path.join(SRC_SITE, 'inspect', 'inspect-core.js'),
    outdir: outDir,
    entryName: 'assets/chunk-[hash]',
    define: {
      __WQ_VARIANT__: JSON.stringify(variant),
      __WQ_PANEL_CSS_URL__: JSON.stringify('../' + panelCss.css)
    }
  });

  // 3) 共享公共脚本
  const common = await buildEntry({
    entry: path.join(SRC_SITE, 'assets', 'wq-common.js'),
    outdir: outDir,
    entryName: 'assets/wq-common-[hash]'
  });

  // 4) 检视页主程序（需要核心 chunk 的最终哈希名；URL 相对 inspect/index.html）
  const app = await buildEntry({
    entry: path.join(SRC_SITE, 'inspect', 'app.js'),
    outdir: outDir,
    entryName: 'assets/inspect-app-[hash]',
    define: {
      __WQ_VARIANT__: JSON.stringify(variant),
      __WQ_CORE_URL__: JSON.stringify('../' + core.js)
    }
  });

  const assets = {
    siteCss: siteCss.css,
    panelCss: panelCss.css,
    coreChunk: core.js,
    wqCommonJs: common.js,
    inspectAppJs: app.js
  };

  // 5) 改写三份 HTML
  const pages = [
    { tpl: 'index.html', out: 'index.html' },
    { tpl: path.join('explain', 'turbidity.html'), out: path.join('explain', 'turbidity.html') },
    { tpl: path.join('inspect', 'index.html'), out: path.join('inspect', 'index.html') }
  ];

  for (const page of pages) {
    const prefix = assetPrefixFor(page.out);
    const tokens = {
      __outDir: variant,
      __ASSET_SITE_CSS__: prefix + assets.siteCss,
      __ASSET_WQ_COMMON_JS__: prefix + assets.wqCommonJs
    };
    if (page.out === path.join('inspect', 'index.html')) {
      tokens.__ASSET_APP_JS__ = prefix + assets.inspectAppJs;
      tokens.__VARIANT_BUILD__ = variant;
      tokens.__VARIANT_HEAD_TAGS__ = cfg.headTags(assets, prefix);
    }
    await renderHtml(page.tpl, page.out, tokens);
  }

  // 6) manifest（拆包映射 + 策略说明）
  const manifest = {
    schema: 'wq-build-manifest/1',
    variant,
    label: cfg.label,
    builtAt: new Date().toISOString(),
    tool: 'esbuild',
    strategy: cfg.strategy,
    assets: {
      siteCss: { role: '站点公共样式', source: 'src/site/assets/site.css', path: assets.siteCss },
      wqCommonJs: {
        role: '公共脚本（说明页 + 检视页两处引用，同一哈希产物）',
        source: 'src/site/assets/wq-common.js',
        path: assets.wqCommonJs
      },
      panelCss: {
        role: '检视结果面板样式（延迟核心带来的样式）',
        source: 'src/site/inspect/inspect-panel.css',
        path: assets.panelCss
      },
      coreChunk: {
        role: '检视核心延迟 chunk（点击后由 inspect-app 动态注入；哈希文件名不体现用途）',
        source: 'src/site/inspect/inspect-core.js',
        path: assets.coreChunk,
        sourceMap: core.map
      },
      inspectAppJs: {
        role: '检视页主程序（含两个引用核心的入口：开始检视 / 高级比对）',
        source: 'src/site/inspect/app.js',
        path: assets.inspectAppJs,
        sourceMap: app.map
      }
    },
    pages: {
      home: 'index.html',
      explain: 'explain/turbidity.html',
      inspect: 'inspect/index.html'
    }
  };
  await writeFile(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  console.log(`[build] ${variant}: ${cfg.label}`);
  for (const [k, v] of Object.entries(assets)) console.log(`          ${k.padEnd(13)} ${v}`);
  return manifest;
}

async function main() {
  if (!existsSync(SRC_SITE)) throw new Error('缺少站点源码目录 ' + SRC_SITE);
  const manifests = [];
  for (const variant of Object.keys(VARIANTS)) {
    manifests.push(await buildVariant(variant));
  }
  console.log('[build] 完成：builds/legacy 与 builds/improved（两版可被 /legacy/ 与 /improved/ 访问）');
}

main().catch((err) => {
  console.error('[build] 失败：', err);
  process.exit(1);
});
