// 从 dist/ 生成产物清单：逐个入口列出它静态预载/静态导入的文件，
// 并给语言相关文件打标签。测量脚本按这份清单核对浏览器实际请求。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(root, 'artifacts/manifest.json');

const ENTRIES = [
  { mode: 'full', lang: 'zh-CN', url: '/full/zh-CN/' },
  { mode: 'full', lang: 'en-US', url: '/full/en-US/' },
  { mode: 'split', lang: 'zh-CN', url: '/split/zh-CN/' },
  { mode: 'split', lang: 'en-US', url: '/split/en-US/' },
];

function classify(file) {
  const name = path.basename(file);
  if (/^lang-pack-/.test(name) || /^en-US\.js$|^zh-CN\.js$/.test(name)) return 'app-language-pack';
  if (/^date-locale-helpers-/.test(name)) return 'date-locale-core';
  if (/^date-locale-/.test(name)) return 'date-locale';
  if (/^date-core/.test(name)) return 'date-core';
  if (name.endsWith('.css')) return 'style';
  if (/^index\.html$/.test(name)) return 'html';
  return 'runtime';
}

function entryConfig(entry) {
  // 全量构建的四个入口共享 dist/full/assets；按语言构建的每个语言目录自带 assets。
  const modeRoot = path.join(root, 'dist', entry.mode);
  return {
    htmlPath: path.join(modeRoot, entry.lang, 'index.html'),
    assetPrefix: entry.mode === 'full' ? '/full/' : `/split/${entry.lang}/`,
    assetRoot: entry.mode === 'full' ? modeRoot : path.join(modeRoot, entry.lang),
  };
}

// 抽出 HTML 里的引用：脚本 src 与 preload/stylesheet href。
function staticReach(htmlPath, base) {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const refs = [];
  for (const m of html.matchAll(/<script[^>]+src="([^"]+)"/g)) refs.push(m[1]);
  for (const m of html.matchAll(/<link[^>]+href="([^"]+)"/g)) refs.push(m[1]);
  return refs
    .filter((ref) => ref.startsWith(base))
    .map((ref) => ({ rel: ref.slice(base.length), via: 'html' }))
    .filter(({ rel }) => rel.startsWith('assets/'));
}

// 顺着 JS 的静态 import 递归，得到“打开这个入口一定会加载”的闭包。
// 动态 import 不算静态到达：它只在切换语言时发生，这正是两套构建的差别所在。
function staticClosure(entryAbs, seen = new Map()) {
  if (seen.has(entryAbs)) return seen;
  if (!fs.existsSync(entryAbs)) return seen;
  const text = fs.readFileSync(entryAbs, 'utf8');
  seen.set(entryAbs, true);
  for (const m of text.matchAll(/from\s*"([^"]+)"/g)) {
    const rel = m[1];
    if (!rel.startsWith('./')) continue;
    staticClosure(path.resolve(path.dirname(entryAbs), rel), seen);
  }
  return seen;
}

function fileFacts(absPath, servedAs, via) {
  const body = fs.readFileSync(absPath);
  const gz = zlib.gzipSync(body, { level: 9 });
  return {
    file: servedAs,
    via,
    kind: classify(absPath),
    bytes: body.length,
    gzipBytes: gz.length,
  };
}

// 顺着 JS 的静态 import 递归，得到“打开这个入口一定会加载”的闭包。
// 动态 import 不算静态到达：它只在切换语言时发生，这正是两套构建的差别所在。
function scan(entry) {
  const { htmlPath, assetPrefix, assetRoot } = entryConfig(entry);
  if (!fs.existsSync(htmlPath)) throw new Error(`缺少入口 ${htmlPath}，先运行 npm run build`);

  // 入口 HTML 本身也算一次加载：浏览器冷开时它是最先到的那个文件。
  const files = new Map([[`${assetPrefix}${entry.mode === 'full' ? entry.lang + '/' : ''}index.html`, fileFacts(htmlPath, `${assetPrefix}${entry.mode === 'full' ? entry.lang + '/' : ''}index.html`, 'document')]]);
  for (const { rel, via } of staticReach(htmlPath, assetPrefix)) {
    const abs = path.join(assetRoot, rel);
    if (!fs.existsSync(abs)) continue;
    for (const [closureAbs] of staticClosure(abs)) {
      const servedAs = `${assetPrefix}${path.relative(assetRoot, closureAbs).split(path.sep).join('/')}`;
      if (!files.has(servedAs)) files.set(servedAs, fileFacts(closureAbs, servedAs, via));
    }
  }

  const list = [...files.values()].sort((a, b) => a.file.localeCompare(b.file));
  const languageFiles = list.filter(
    (f) => f.kind === 'app-language-pack' || f.kind === 'date-locale' || f.kind === 'date-locale-core',
  );
  const dateLocaleFiles = list.filter((f) => f.kind === 'date-locale');

  return {
    mode: entry.mode,
    lang: entry.lang,
    url: entry.url,
    htmlUrl: assetPrefix + (entry.mode === 'full' ? `${entry.lang}/` : ''),
    staticFiles: list,
    staticCount: list.length,
    staticBytes: list.reduce((n, f) => n + f.bytes, 0),
    staticGzipBytes: list.reduce((n, f) => n + f.gzipBytes, 0),
    languageFiles,
    languageFileCount: languageFiles.length,
    languageBytes: languageFiles.reduce((n, f) => n + f.bytes, 0),
    dateLocaleFileCount: dateLocaleFiles.length,
    dateLocaleFiles,
  };
}

const entries = ENTRIES.map(scan);

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(
  OUT,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      note:
        'staticFiles = 打开该入口一定会加载的文件闭包（HTML 引用 + 静态 import 递归；不含动态 import）。languageFiles 包含应用语言包与日期语言文件。',
      entries,
    },
    null,
    2,
  ) + '\n',
);

for (const e of entries) {
  console.log(
    `${e.mode.padEnd(5)} ${e.lang.padEnd(5)} files=${e.staticCount} bytes=${e.staticBytes} gzip=${e.staticGzipBytes} langFiles=${e.languageFileCount} dateLocales=${e.dateLocaleFileCount}`,
  );
}
console.log(`\nwrote ${OUT}`);
