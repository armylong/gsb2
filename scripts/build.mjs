/*
 * build.mjs —— 植物志静态站参数化构建
 *
 * 用法：
 *   node scripts/build.mjs                         构建两种发布产物
 *     → dist/root  挂载基线 base=/        （办公室根目录）
 *     → dist/sub   挂载基线 base=/flora/  （档案网站一层子目录示例）
 *   node scripts/build.mjs --base=/archive/flora/ --out=dist/archive-flora
 *
 * 构建只做：复制 src/assets 原样资源 + 用 flora.json 渲染 HTML 模板，
 * 并把发布基线写入每个页面的 window.FLORA_BASE 与所有 URL 前缀。
 * 不打包、不压缩，按需模块保持原生 ESM，便于检查器与人工核对。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

export function normalizeBase(raw) {
  if (!raw) return '/';
  let b = String(raw);
  if (!b.startsWith('/')) b = '/' + b;
  if (!b.endsWith('/')) b = b + '/';
  return b;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderTemplate(tpl, vars) {
  return tpl.replace(/{{\s*([A-Z0-9_]+)\s*}}/g, (_, key) => {
    if (!(key in vars)) throw new Error(`模板缺少变量 {{${key}}}`);
    return vars[key];
  });
}

const NAV_LABELS = { fern: '蕨类', moss: '苔藓', conifer: '裸子', orchid: '兰科' };

function buildNav(base, categories) {
  const home = `<a href="${base}" data-nav="home">首页</a>`;
  const cats = categories
    .map((c) => `<a href="${base}categories/${c.slug}/" data-nav="${c.slug}">${escapeHtml(NAV_LABELS[c.slug] || c.name)}</a>`)
    .join('\n        ');
  return `${home}\n        ${cats}`;
}

function buildCategoryCards(base, categories) {
  return categories
    .map(
      (c) => `
      <a class="cat-card" href="${base}categories/${c.slug}/">
        <div class="cat-thumb">
          <img src="${base}${c.illustration}" alt="${escapeHtml(c.name)}插图" width="200" height="125" loading="lazy">
        </div>
        <div class="cat-card-body">
          <h3>${escapeHtml(c.name)}</h3>
          <p class="latin">${escapeHtml(c.latin)}</p>
          <p class="summary">${escapeHtml(c.summary)}</p>
          <span class="cat-meta">${c.specimens.length} 种标本 · 图解 / 测量工具</span>
        </div>
      </a>`
    )
    .join('\n');
}

function buildSpecimenRows(base, category) {
  return category.specimens
    .map(
      (s) => `
      <article class="specimen-row" data-specimen="${escapeHtml(s.id)}">
        <div class="specimen-thumb">
          <img src="${base}${category.illustration}" alt="${escapeHtml(category.name)}小图" width="92" height="92" loading="lazy">
        </div>
        <div class="specimen-info">
          <h3>${escapeHtml(s.name)} <span class="latin">${escapeHtml(s.latin)}</span></h3>
          <p class="habitat">生境：${escapeHtml(s.habitat)}</p>
          <p class="desc">${escapeHtml(s.description)}</p>
          <div class="specimen-actions">
            <button type="button" class="btn btn-primary" data-action="open-diagram"
                    data-category="${escapeHtml(category.slug)}" data-spec="${escapeHtml(s.id)}">查看图解</button>
            <button type="button" class="btn" data-action="open-measure"
                    data-category="${escapeHtml(category.slug)}" data-spec="${escapeHtml(s.id)}">测量工具</button>
            <a class="btn btn-ghost" href="${base}categories/${category.slug}/diagram.html?spec=${encodeURIComponent(s.id)}">例图单独页</a>
            <a class="btn btn-ghost" href="${base}categories/${category.slug}/measure.html?spec=${encodeURIComponent(s.id)}">测量单独页</a>
          </div>
        </div>
      </article>`
    )
    .join('\n');
}

const FEATURE_PAGES = [
  {
    key: 'diagram',
    entry: 'diagram-page',
    slot: 'diagram-slot',
    label: '图解',
    heading: (c) => `${c.name} · 形态图解独立页`,
    description: (c, s) =>
      `本页是可收藏、可直接刷新的图解深链接（categories/${c.slug}/diagram.html?spec=${s}）。` +
      '打开时按需加载 diagram.js、diagram.css 与 diagrams.json，并用基路径解析全部资源。'
  },
  {
    key: 'measure',
    entry: 'measure-page',
    slot: 'measure-slot',
    label: '测量工具',
    heading: (c) => `${c.name} · 标本测量工具独立页`,
    description: (c, s) =>
      `本页是可收藏、可直接刷新的测量工具深链接（categories/${c.slug}/measure.html?spec=${s}）。` +
      '打开时按需加载 measure.js、tool.css 与 measure-presets.json；在图上点击两个端点即可按比例尺换算长度。'
  }
];

export function buildSite({ base: rawBase = '/', outDir }) {
  const base = normalizeBase(rawBase);
  const data = JSON.parse(fs.readFileSync(path.join(SRC, 'data', 'flora.json'), 'utf8'));
  const { site, categories } = data;

  // 1) 干净输出目录 + 复制静态资源；src/data 的 JSON 是运行时按需辅助数据，
  //    发布路径统一为 assets/data/（与 JS 中 asset('assets/data/...') 对应）
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  fs.cpSync(path.join(SRC, 'assets'), path.join(outDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'assets', 'data'), { recursive: true });
  fs.cpSync(path.join(SRC, 'data'), path.join(outDir, 'assets', 'data'), { recursive: true });

  const readPage = (name) => fs.readFileSync(path.join(SRC, 'pages', name), 'utf8');
  const navLinks = buildNav(base, categories);
  const common = {
    SITE_TITLE: site.title,
    SITE_SUBTITLE: site.subtitle,
    SITE_DESCRIPTION: site.description,
    BASE: base,
    NAV_LINKS: navLinks
  };

  const written = [];
  const writeHtml = (relPath, html) => {
    const target = path.join(outDir, relPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, html, 'utf8');
    written.push(relPath);
  };

  // 2) 首页
  writeHtml(
    'index.html',
    renderTemplate(readPage('home.html'), {
      ...common,
      CATEGORY_CARDS: buildCategoryCards(base, categories)
    })
  );

  // 3) 每个分类：分类页 + 两个独立功能页
  for (const c of categories) {
    writeHtml(
      path.join('categories', c.slug, 'index.html'),
      renderTemplate(readPage('category.html'), {
        ...common,
        CATEGORY_NAME: c.name,
        CATEGORY_LATIN: c.latin,
        CATEGORY_SUMMARY: c.summary,
        CATEGORY_SLUG: c.slug,
        CATEGORY_ILLUSTRATION: c.illustration,
        SPECIMEN_ROWS: buildSpecimenRows(base, c)
      })
    );

    for (const fp of FEATURE_PAGES) {
      // 功能页本身不绑定单个标本（spec 由查询参数给出），描述里用第一个标本示例 URL
      const exampleSpec = c.specimens[0].id;
      writeHtml(
        path.join('categories', c.slug, `${fp.key}.html`),
        renderTemplate(readPage('feature.html'), {
          ...common,
          PAGE_TITLE: `${c.name}${fp.label}`,
          FEATURE_KEY: fp.key,
          FEATURE_ENTRY: fp.entry,
          SLOT_ID: fp.slot,
          FEATURE_LABEL: fp.label,
          FEATURE_HEADING: fp.heading(c),
          FEATURE_DESCRIPTION: fp.description(c, exampleSpec),
          CATEGORY_SLUG: c.slug,
          CATEGORY_NAME: c.name,
          BACK_HREF: `${base}categories/${c.slug}/`
        })
      );
    }
  }

  // 4) 构建清单（便于检查器/人工核对产物）
  const assetFiles = [];
  const walk = (dir, rel = '') => {
    for (const name of fs.readdirSync(dir)) {
      const abs = path.join(dir, name);
      const r = path.join(rel, name);
      if (fs.statSync(abs).isDirectory()) walk(abs, r);
      else assetFiles.push(r.split(path.sep).join('/'));
    }
  };
  walk(path.join(outDir, 'assets'), 'assets');
  fs.writeFileSync(
    path.join(outDir, 'BUILD_MANIFEST.json'),
    JSON.stringify(
      {
        site: site.title,
        base,
        builtBy: 'scripts/build.mjs',
        pages: written.sort(),
        assets: assetFiles.sort()
      },
      null,
      2
    ) + '\n',
    'utf8'
  );

  return { base, outDir, pages: written, assets: assetFiles };
}

function parseArgs(argv) {
  const opts = {};
  for (const arg of argv) {
    const m = arg.match(/^--([a-zA-Z-]+)=(.*)$/);
    if (m) opts[m[1]] = m[2];
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.out) {
    const result = buildSite({ base: opts.base || '/', outDir: path.resolve(opts.out) });
    console.log(`[build] 单产物 base=${result.base} → ${path.relative(ROOT, result.outDir)}（${result.pages.length} 页 / ${result.assets.length} 资源）`);
    return;
  }
  const root = buildSite({ base: '/', outDir: path.join(ROOT, 'dist', 'root') });
  const sub = buildSite({ base: '/flora/', outDir: path.join(ROOT, 'dist', 'sub') });
  console.log(`[build] 根目录产物 base=${root.base} → dist/root（${root.pages.length} 页 / ${root.assets.length} 资源）`);
  console.log(`[build] 子目录产物 base=${sub.base} → dist/sub（${sub.pages.length} 页 / ${sub.assets.length} 资源）`);
}

// 仅在直接执行时运行 CLI（被 verify.mjs import 时不执行）
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  main();
}
