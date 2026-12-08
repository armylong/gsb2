// 由产物清单生成 dist/index.html：一张“发布结果”总览，四个入口直达。
// 数字全部来自 artifacts/manifest.json，与浏览器实测互相对照。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(root, 'artifacts/manifest.json');
if (!fs.existsSync(manifestPath)) throw new Error('缺少 artifacts/manifest.json，先运行 npm run build');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

const kb = (n) => `${(n / 1000).toFixed(1)} KB`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const rows = manifest.entries
  .map(
    (e) => `
      <tr>
        <td><a href="${esc(e.url)}">${esc(e.mode)} / ${esc(e.lang)}</a></td>
        <td class="num">${e.staticCount}</td>
        <td class="num">${kb(e.staticGzipBytes)}</td>
        <td class="num">${e.languageFileCount}</td>
        <td class="num">${e.dateLocaleFileCount}</td>
      </tr>`,
  )
  .join('');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>纸品库存价签 · 发布对照</title>
<style>
  :root { color-scheme: light; --ink:#1e242b; --muted:#5b6672; --line:#d5dbe2; --accent:#0f6b5f; }
  body { margin:0; padding:40px 20px; font-family:"Inter","PingFang SC",system-ui,sans-serif; background:#fbfaf7; color:var(--ink); }
  main { max-width: 820px; margin:0 auto; }
  h1 { font-size: 26px; margin:0 0 6px; }
  p.lede { color:var(--muted); margin:0 0 26px; font-size:14px; line-height:1.6; }
  table { width:100%; border-collapse:collapse; background:#fff; border:1px solid var(--line); border-radius:12px; overflow:hidden; font-size:13.5px; }
  th, td { padding:11px 12px; border-bottom:1px solid #edf0f3; text-align:left; }
  th { font-size:11px; letter-spacing:.08em; text-transform:uppercase; color:var(--muted); background:#fafbfc; }
  td.num, th.num { text-align:right; font-variant-numeric:tabular-nums; }
  a { color:var(--accent); text-decoration:none; border-bottom:1px solid rgba(15,107,95,.3); }
  .foot { margin-top:22px; font-size:12.5px; color:var(--muted); line-height:1.7; }
  .foot code { background:#eef2f5; padding:1px 5px; border-radius:4px; }
</style>
</head>
<body>
<main>
  <h1>纸品库存价签 · 发布对照</h1>
  <p class="lede">
    同一张价签、两种应用语言、两套构建方式。任一入口都能直接排出价签；
    数字是打开该入口时一定会加载的文件闭包（HTML 引用 + 静态 import，含 gzip 后传输大小）。
  </p>
  <table>
    <thead>
      <tr><th>入口</th><th class="num">文件</th><th class="num">gzip 传输</th><th class="num">语言资源</th><th class="num">日期语言</th></tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>
  <p class="foot">
    “语言资源”= 应用语言包 + 日期语言文件。“日期语言”= date-fns 的 locale 模块数量。<br />
    全量构建把 95 份日期语言全部静态预载；按语言构建每个入口只带 1 份，切到另一语言时才取 2 个文件。<br />
    split / en-US 静态 6 个文件 + 冷开时为回退额外取 1 份中文包 = 实测 7 个请求。<br />
    明细：<code>artifacts/manifest.json</code>（产物清单）、<code>artifacts/measurements.json</code>（真实浏览器实测）。
  </p>
</main>
</body>
</html>
`;

fs.writeFileSync(path.join(root, 'dist/index.html'), html);
console.log('wrote dist/index.html');
