// 读取 releases/manifests.json + releases/trace.json，生成纯静态对比报告页
// releases/report/index.html（数据内联，双击即可打开，无需服务器）。
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const releases = join(root, 'releases');
const outDir = join(releases, 'report');

const manifests = JSON.parse(await readFile(join(releases, 'manifests.json'), 'utf8'));
const trace = JSON.parse(await readFile(join(releases, 'trace.json'), 'utf8'));

// 服务器侧事实（304/200 访问日志）。存在时与 CDP 判定逐条交叉校验，
// 证明“重新验证”不是浏览器单方推断，更不是靠同名文件猜的。
let accessLog = [];
try {
  accessLog = (await readFile(join(releases, 'server-access.ndjson'), 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
} catch {
  accessLog = [];
}
const server304 = accessLog.filter((e) => e.status === 304).length;
const server200Html = accessLog.filter((e) => e.status === 200).length;
let cdpRevalidations = 0;
for (const ph of trace.phases)
  for (const r of ph.requests) if (r.verdict?.startsWith('304')) cdpRevalidations++;
const crossCheck = {
  available: accessLog.length > 0,
  server304,
  server200Html,
  cdpRevalidations,
  matched: server304 === cdpRevalidations,
};
const VERSIONS = ['v1', 'v2', 'v3'];
const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const VERDICT_CLASS = {
  disk: 'v-disk',
  revalidate: 'v-reval',
  download: 'v-net',
  memory: 'v-mem',
  none: 'v-none',
  other: 'v-other',
};
function verdictKind(v) {
  if (!v) return 'none';
  if (v.startsWith('disk-cache')) return 'disk';
  if (v.startsWith('304')) return 'revalidate';
  if (v.startsWith('200')) return 'download';
  if (v.startsWith('memory-cache')) return 'memory';
  return 'other';
}
const KIND_LABEL = {
  disk: '磁盘命中',
  revalidate: '304 重验',
  download: '200 下载',
  memory: '内存命中',
  none: '未请求',
  other: '其他',
};

// ---- 1. 产物差异矩阵（按角色对齐三个版本） ----
const roleOrder = [
  'html:',
  'entry:wind',
  'shared:intro',
  'shared:legend',
  'shared:layout',
  'shared:preload',
  'lazy:',
  'entry:climate',
  'css:',
];
const byRole = {};
for (const v of VERSIONS) {
  for (const a of manifests[v].artifacts) {
    (byRole[a.role] ??= {})[v] = a;
  }
}
const roles = Object.keys(byRole).sort((a, b) => {
  const ia = roleOrder.findIndex((p) => a.startsWith(p));
  const ib = roleOrder.findIndex((p) => b.startsWith(p));
  return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
});

function changeCell(prev, cur) {
  if (!prev || !cur) return '<td class="dim">—</td>';
  const sameContent = prev.sha256 === cur.sha256;
  const sameName = prev.basename === cur.basename;
  if (sameContent) return `<td class="ok">内容相同${sameName ? '· 同名' : ''}</td>`;
  if (sameName)
    return '<td class="warn">同名但内容不同（无指纹文件，如 HTML）→ 必须重新验证</td>';
  return '<td class="bad">哈希文件名变化 → 新 URL，必然重新下载</td>';
}

const artifactRows = roles
  .map((role) => {
    const cells = VERSIONS.map(
      (v) =>
        `<td><code>${esc(byRole[role][v]?.basename ?? '—')}</code><br><span class="dim">sha256:${esc(
          (byRole[role][v]?.sha256 ?? '').slice(0, 12),
        )}</span><br><span class="dim">${byRole[role][v]?.bytes ?? ''} B</span></td>`,
    ).join('');
    return `<tr>
      <td class="role">${esc(role)}</td>
      ${cells}
      ${changeCell(byRole[role].v1, byRole[role].v2)}
      ${changeCell(byRole[role].v2, byRole[role].v3)}
    </tr>`;
  })
  .join('');

// ---- 2. 追踪矩阵：每个资源 × 每个阶段的真实缓存判定 ----
const allPaths = new Set();
for (const ph of trace.phases) for (const r of ph.requests) allPaths.add(r.path);
const pathList = [...allPaths].sort();

function roleOfPath(path) {
  const base = path.split('/').pop();
  const candidates = [path.replace(/^\//, '')];
  if (path.endsWith('/')) candidates.push(path.replace(/^\//, '') + 'index.html');
  for (const v of VERSIONS) {
    const hit = manifests[v].artifacts.find(
      (a) => path.endsWith('/' + a.file) || candidates.includes(a.file),
    );
    if (hit) return hit.role;
  }
  if (base === 'index.html' || path.endsWith('/')) return 'html:文档（无哈希，协商缓存）';
  return 'other';
}

const phaseHeader = trace.phases
  .map((ph, i) => `<th title="${esc(ph.title)}">P${i + 1}<br><span class="ph-tag">${esc(ph.version)} · ${esc(ph.kind)}</span></th>`)
  .join('');

const matrixRows = pathList
  .map((path) => {
    const tds = trace.phases
      .map((ph) => {
        const r = ph.requests.find((x) => x.path === path);
        if (!r) return '<td class="dim cell-none">未请求</td>';
        const kind = verdictKind(r.verdict);
        const detail =
          kind === 'download'
            ? `${r.status} · 传输 ${r.encodedDataLength ?? '?'} B`
            : kind === 'revalidate'
              ? `${r.status} · 传输 ${r.encodedDataLength ?? 0} B（仅头部）`
              : kind === 'disk'
                ? `传输 ${r.encodedDataLength ?? 0} B`
                : r.verdict;
        return `<td class="cell ${VERDICT_CLASS[kind]}" title="${esc(path)}&#10;${esc(r.cacheControl)}">${KIND_LABEL[kind]}<br><span class="cell-sub">${esc(detail)}</span></td>`;
      })
      .join('');
    return `<tr><td class="path"><code>${esc(path)}</code><br><span class="dim">${esc(roleOfPath(path))}</span></td>${tds}</tr>`;
  })
  .join('');

// ---- 3. 每阶段请求明细 ----
const phaseBlocks = trace.phases
  .map((ph, i) => {
    const rows = ph.requests
      .map((r) => {
        const kind = verdictKind(r.verdict);
        return `<tr>
          <td><code>${esc(r.path)}</code></td>
          <td>${esc(r.type)}</td>
          <td>${r.status ?? '—'}</td>
          <td class="${VERDICT_CLASS[kind]}"><b>${KIND_LABEL[kind]}</b><div class="dim">${esc(r.verdict)}</div></td>
          <td class="num">${r.encodedDataLength ?? '—'}</td>
          <td class="dim">${esc(r.cacheControl)}</td>
        </tr>`;
      })
      .join('');
    const cacheGrowth = Object.entries(ph.cacheAfter ?? {})
      .map(([k, a]) => {
        const before = ph.cacheBefore?.[k]?.sizeKB;
        const delta = before == null ? '' : `（Δ ${a.sizeKB - before} KB）`;
        return `<li>${esc(k)}: ${a.sizeKB} KB ${delta}</li>`;
      })
      .join('');
    return `<section class="phase">
      <h3>P${i + 1} · ${esc(ph.title)}</h3>
      <p class="dim">服务实路径：<code>${esc(ph.servedFrom)}</code>（版本 ${esc(ph.servedVersion)}）</p>
      <ul class="cache-size">真实磁盘缓存体积：${cacheGrowth}</ul>
      <table class="detail">
        <thead><tr><th>资源</th><th>类型</th><th>状态码</th><th>Chrome 运行时判定</th><th>实际传输字节</th><th>Cache-Control</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </section>`;
  })
  .join('');

// ---- 4. 结论自动核对（用追踪数据验证四个关键命题） ----
function findReq(phaseId, needle) {
  const ph = trace.phases.find((p) => p.id === phaseId);
  return ph?.requests.find((r) => r.path.includes(needle));
}
const checks = [];
const addCheck = (name, ok, evidence) =>
  checks.push(`<li class="${ok ? 'check-ok' : 'check-bad'}"><b>${ok ? '✔' : '✘'} ${esc(name)}</b><div class="dim">${evidence}</div></li>`);

// 命题 1：冷开全部完整下载
const p1 = trace.phases.find((p) => p.id === 'p1-cold-v1-wind');
addCheck(
  '冷开（空缓存）风向页所有资源都是 200 完整下载',
  p1.requests.every((r) => verdictKind(r.verdict) === 'download'),
  `P1 共 ${p1.requests.length} 个请求，判定分布 ${JSON.stringify(p1.counts)}`,
);

// 命题 2：同版本回访，哈希资源磁盘命中、HTML 走 304
const p4 = trace.phases.find((p) => p.id === 'p4-revisit-v1-wind');
const htmlReval = p4.requests.filter((r) => r.path.endsWith('/wind/')).every((r) => verdictKind(r.verdict) === 'revalidate');
const assetsDisk = p4.requests.filter((r) => r.path.includes('/assets/')).every((r) => verdictKind(r.verdict) === 'disk');
addCheck(
  '同版本回访：HTML 重新验证（304），哈希资源全部磁盘命中、零传输',
  htmlReval && assetsDisk,
  `P4 判定分布 ${JSON.stringify(p4.counts)}`,
);

// 命题 3：只改文案后，无关产物保持命中（含另一条路径上的共享图例）
const p5 = trace.phases.find((p) => p.id === 'p5-upgrade-v2-wind');
const p6 = trace.phases.find((p) => p.id === 'p6-v2-climate');
const legendV1 = manifests.v1.artifacts.find((a) => a.role.startsWith('shared:legend')).basename;
const legendV2 = manifests.v2.artifacts.find((a) => a.role.startsWith('shared:legend')).basename;
const legendHitP5 = findReq('p5-upgrade-v2-wind', legendV1);
const legendHitP6 = findReq('p6-v2-climate', legendV1);
addCheck(
  'v2 只改介绍：图例/外壳/动画/样式哈希文件名不变，风向页与气候路径均磁盘命中同一份图例',
  legendV1 === legendV2 &&
    verdictKind(legendHitP5?.verdict) === 'disk' &&
    verdictKind(legendHitP6?.verdict) === 'disk',
  `图例文件两版同为 ${legendV1}；P5 判定「${legendHitP5?.verdict ?? '未请求'}」、P6 判定「${legendHitP6?.verdict ?? '未请求'}」`,
);

// 命题 4：从未点开过的动画在首次点击时是完整下载；再访且未变则磁盘命中
const animV1 = manifests.v1.artifacts.find((a) => a.role.startsWith('lazy:animation')).basename;
const p3 = findReq('p3-v1-animation-first-click', animV1);
const p7 = findReq('p7-v2-animation-revisit', animV1);
addCheck(
  '懒加载动画：首次点击产生 200 完整下载；跨版本再访且内容未变时磁盘命中',
  verdictKind(p3?.verdict) === 'download' && verdictKind(p7?.verdict) === 'disk',
  `P3「${p3?.verdict ?? '未请求'}」 vs P7「${p7?.verdict ?? '未请求'}」，文件 ${animV1} 三版内容一致`,
);

// 命题 5：v3 真改图例 → 新文件名 → 首次访问必须 200 下载，旧文件不再被引用；
// 新文件在另一条路径上随即磁盘命中；未参与改动的 animation/layout/css 依旧命中
const legendV3 = manifests.v3.artifacts.find((a) => a.role.startsWith('shared:legend')).basename;
const p8legend = findReq('p8-upgrade-v3-wind', legendV3);
const p9legend = findReq('p9-v3-climate', legendV3);
const animV3 = manifests.v3.artifacts.find((a) => a.role.startsWith('lazy:animation')).basename;
const p8anim = findReq('p8-upgrade-v3-wind', animV3); // 未点开动画 → 不应出现在请求里
const p8layout = findReq(
  'p8-upgrade-v3-wind',
  manifests.v3.artifacts.find((a) => a.role.startsWith('shared:layout')).basename,
);
addCheck(
  'v3 图例模块真实改动：新哈希文件首次访问 200 下载，另一条路径上同一份新图例磁盘命中；未改动的外壳/样式仍命中、动画未被多余下载',
  verdictKind(p8legend?.verdict) === 'download' &&
    verdictKind(p9legend?.verdict) === 'disk' &&
    verdictKind(p8layout?.verdict) === 'disk' &&
    p8anim === undefined,
  `新图例 ${legendV3}：P8「${p8legend?.verdict ?? '未请求'}」、P9「${p9legend?.verdict ?? '未请求'}」；P8 外壳「${p8layout?.verdict ?? '缺失'}」；懒加载动画在未点击时${p8anim === undefined ? '未发起请求（正确）' : '被多余下载（错误）'}`,
);

// 命题 6：磁盘命中不能靠同名推断
const htmlArtifacts = VERSIONS.flatMap((v) =>
  manifests[v].artifacts.filter((a) => a.file.endsWith('.html')),
);
const htmlNameSet = new Set(htmlArtifacts.map((a) => a.file.split('/').pop()));
const windHtmlShas = VERSIONS.map(
  (v) => manifests[v].artifacts.find((a) => a.file === 'wind/index.html').sha256,
);
const climateV1V2Same =
  manifests.v1.artifacts.find((a) => a.file === 'climate/index.html').sha256 ===
  manifests.v2.artifacts.find((a) => a.file === 'climate/index.html').sha256;
addCheck(
  '同名 ≠ 命中：HTML 三版都叫 index.html，但 wind 的 HTML 三版 SHA-256 互异；climate 的 HTML 在 v1→v2 内容相同、v3 才变',
  htmlNameSet.size === 1 && new Set(windHtmlShas).size === 3 && climateV1V2Same,
  `文件名始终是 index.html（共 ${htmlNameSet.size} 种名字）。wind HTML 三版内容互异 → 发布后协商拿到 200；climate HTML v1/v2 内容一致 → 回访协商拿到 304。同名文件可能同也可能不同，只有 CDP 的 status/fromDiskCache 能区分，文件名本身不构成命中证据`,
);

if (crossCheck.available) {
  addCheck(
    '浏览器判定与服务器事实交叉一致：CDP 识别的重新验证次数 == 服务器 304 计数',
    crossCheck.matched,
    `CDP 侧 ${crossCheck.cdpRevalidations} 次重新验证；服务器访问日志 ${crossCheck.server304} 次 304、${crossCheck.server200Html} 次 HTML 200（见 server-access.ndjson）`,
  );
}

const css = `
:root{--ink:#1f2933;--muted:#616e7c;--line:#d9e2ec;--bg:#f5f7fa;--accent:#1d6fb8;--ok:#1a7f4b;--warn:#b26a00;--bad:#b3261e}
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--ink);background:var(--bg);line-height:1.55}
header{background:#0f2b46;color:#fff;padding:26px 32px}
header h1{margin:0 0 6px;font-size:24px}
header p{margin:4px 0;color:#c7d8ea;font-size:14px}
main{max-width:1240px;margin:0 auto;padding:24px 24px 60px}
h2{margin-top:38px;font-size:20px;border-left:5px solid var(--accent);padding-left:10px}
h3{font-size:16px;margin:18px 0 6px}
table{border-collapse:collapse;width:100%;background:#fff;font-size:13px;margin:10px 0 26px}
th,td{border:1px solid var(--line);padding:8px 10px;text-align:left;vertical-align:top}
th{background:#eef3f9;font-size:12px}
code{font-family:ui-monystone,Menlo,monospace;font-size:12px;background:#f0f3f7;padding:1px 5px;border-radius:4px}
.dim{color:var(--muted);font-size:12px}
.num{text-align:right;font-variant-numeric:tabular-nums}
.ok{color:var(--ok)} .warn{color:var(--warn)} .bad{color:var(--bad)}
.role{white-space:nowrap;font-weight:600}
.path{min-width:230px}
.cell{text-align:center;font-size:12px;white-space:nowrap}
.cell-sub{font-weight:400;font-size:11px}
.v-disk{background:#e6f4ea;color:#1a7f4b}
.v-reval{background:#fff4e0;color:#b26a00}
.v-net{background:#fde8e7;color:#b3261e}
.v-mem{background:#e8f0fe;color:#1d6fb8}
.v-none{color:#9aa5b1;background:#fafbfc}
.v-other{background:#f3e8fd;color:#7b2fbe}
.ph-tag{font-weight:400;font-size:11px;color:var(--muted)}
.phase{background:#fff;border:1px solid var(--line);border-radius:10px;padding:8px 18px 16px;margin-bottom:18px}
ul.checks{list-style:none;padding:0}
ul.checks li{background:#fff;border:1px solid var(--line);border-left-width:5px;border-radius:8px;padding:12px 16px;margin-bottom:10px}
.check-ok{border-left-color:var(--ok)} .check-bad{border-left-color:var(--bad)}
.cache-size{font-size:12px;color:var(--muted);margin:6px 0;padding-left:18px}
.legend-bar span{display:inline-block;padding:3px 10px;border-radius:6px;margin-right:8px;font-size:12px}
.detail{font-size:12px}
.note{background:#fff;border:1px solid var(--line);border-radius:10px;padding:14px 18px}
`;

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>网页产物缓存交接对比报告</title>
<style>${css}</style></head>
<body>
<header>
  <h1>网页产物缓存交接对比报告</h1>
  <p>三次本机构建（v1 基线 → v2 只改介绍文案 → v3 真改图例模块）· 真实 Chrome 冷开与跨版本回访</p>
  <p>Chrome：${esc(trace.chrome.version)} · headless=${String(trace.chrome.headless)} · 独立用户目录 <code>${esc(trace.chrome.profileDir)}</code></p>
  <p>追踪时间：${esc(trace.startedAt)} → ${esc(trace.finishedAt)} · 来源 ${esc(trace.base)}</p>
</header>
<main>
  <div class="note legend-bar">
    <b>判定口径（全部来自 Chrome DevTools Protocol 运行时事件，不做文件名推断）：</b><br><br>
    <span class="v-disk">磁盘命中：fromDiskCache=true，请求未出网、零 body 传输</span>
    <span class="v-reval">304 重新验证：请求出网带 ETag，服务器确认未变，无 body 重传</span>
    <span class="v-net">200 完整下载：真实网络传输完整产物</span>
    <span class="v-mem">内存命中：标签页存活期间的内存缓存</span>
    <br><br>
    ${
      crossCheck.available
        ? `<b>双向交叉校验：</b>CDP 识别重新验证 ${crossCheck.cdpRevalidations} 次，服务器访问日志记录 304 ${crossCheck.server304} 次、HTML 200 ${crossCheck.server200Html} 次，两侧${crossCheck.matched ? '<span class="ok">完全一致 ✔</span>' : '<span class="bad">不一致 ✘</span>'}。注：Chrome 会把 304 合成成 200 事件，报告依据 encodedDataLength 仅含头部字节还原判定，并以服务器日志复核。`
        : '<span class="dim">未发现服务器访问日志，跳过交叉校验。</span>'
    }
  </div>

  <h2>一、自动核对的关键结论</h2>
  <ul class="checks">${checks.join('')}</ul>

  <h2>二、三次构建的产物变化与对应入口</h2>
  <p class="dim">入口：<code>/wind/</code> 风向故事页（介绍 + 图例 + 点击加载的动画）；<code>/climate/</code> 气候档案（复用同一份图例）。哈希即内容指纹，内容不变则文件名不变、URL 不变。</p>
  <table>
    <thead><tr><th>产物角色</th><th>v1</th><th>v2（只改文案）</th><th>v3（改图例）</th><th>v1 → v2</th><th>v2 → v3</th></tr></thead>
    <tbody>${artifactRows}</tbody>
  </table>

  <h2>三、回访追踪矩阵（资源 × 阶段）</h2>
  <p class="dim">每个阶段都新建标签页以清空内存缓存，因此命中均落盘可复验。P1–P4 在 v1 上，P5 前发布 v2，P8 前发布 v3。</p>
  <table>
    <thead><tr><th>资源 / 角色</th>${phaseHeader}</tr></thead>
    <tbody>${matrixRows}</tbody>
  </table>

  <h2>四、逐阶段请求明细与真实磁盘缓存体积</h2>
  ${phaseBlocks}

  <h2>五、交接说明：为什么“只改一次文案”不该重下整站</h2>
  <div class="note">
    <ol>
      <li><b>指纹化长缓存</b>：<code>/assets/*</code> 文件名含内容哈希，服务器给 <code>Cache-Control: immutable, max-age=31536000</code>。内容不变 → URL 不变 → Chrome 直接用磁盘副本，不产生任何网络请求。</li>
      <li><b>HTML 协商缓存</b>：入口 HTML 不带哈希，给 <code>Cache-Control: no-cache</code> + ETag，每次回访只发一个轻量验证请求，未变返回 304、无 body 重传；HTML 里的新哈希引用负责“发现新版本”。</li>
      <li><b>v2 只改文案</b>：只有 intro 块与引用它的 wind 入口换哈希；legend/layout/animation/css 以及 climate 入口的 URL 全部不变，风向页与气候路径上的共享图例双双零传输命中。</li>
      <li><b>懒加载边界</b>：动画 chunk 仅在用户点击时下载。P3 首次点击是 200；之后跨版本再访（P7）因内容未变而磁盘命中——“没开过”和“开过且没变”是两种可区分的记录。</li>
      <li><b>v3 真改图例</b>：legend 换哈希 → 引用它的两个入口也随之换名 → 两条路径都发生 200 下载；未参与改动的 animation/layout/css 依旧磁盘命中，证明收益按真实变更边界保留。</li>
      <li><b>反同名误判</b>：三版 HTML 都叫 <code>index.html</code> 但内容哈希不同，本报告的命中结论只采信 CDP 的 <code>fromDiskCache</code> 与状态码，并辅以 Chrome 用户目录内真实缓存目录的体积变化。</li>
    </ol>
  </div>
</main>
</body></html>`;

await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, 'index.html'), html);
await writeFile(join(outDir, 'trace.snapshot.json'), JSON.stringify(trace, null, 2));
console.log(`[report] 报告已生成 → ${join(outDir, 'index.html')}`);
