// tools/report.mjs —— 把 analysis.json 渲染为可离线打开的 artifacts/report/
// 产物：index.html（内联样式）+ report-data.js（数据）+ report-app.js（渲染器）+ SUMMARY.md
// 用法：node tools/report.mjs [--run artifacts/runs/<id>]

import { writeFile, mkdir, copyFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');
export const REPORT_DIR = path.join(ROOT, 'artifacts', 'report');

const CSS = `
:root{--ink:#172033;--soft:#475569;--muted:#64748b;--line:#e2e8f0;--bg:#f1f5f9;--card:#fff;--brand:#1d4ed8;--red:#dc2626;--amber:#b45309;--green:#15803d;--purple:#7c3aed}
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",Segoe UI,sans-serif;background:var(--bg);color:var(--ink);line-height:1.65;font-size:14.5px}
.wrap{max-width:1240px;margin:0 auto;padding:0 22px 80px}
header.report-head{background:linear-gradient(135deg,#0c2252,#1e3a8a);color:#fff;padding:30px 0 26px;margin-bottom:22px}
header.report-head .wrap{padding-bottom:0}
header.report-head h1{margin:0 0 6px;font-size:25px}
header.report-head p{margin:2px 0;color:#dbeafe;font-size:13.5px}
h2.section{font-size:19px;margin:38px 0 12px;padding-left:11px;border-left:4px solid var(--brand)}
h3.sub{font-size:15.5px;margin:22px 0 8px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px 20px;margin:14px 0;box-shadow:0 1px 2px rgba(15,23,42,.05)}
.banner{border-radius:12px;padding:16px 20px;margin:16px 0;font-size:16px;font-weight:700;border:1px solid}
.banner-pass{background:#f0fdf4;border-color:#86efac;color:#14532d}
.banner-fail{background:#fef2f2;border-color:#fca5a5;color:#7f1d1d}
.banner-meta{font-weight:400;font-size:12.5px;color:inherit;opacity:.75;margin-top:4px}
.checks{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:10px}
.check{display:flex;gap:12px;align-items:flex-start;background:#fff;border:1px solid var(--line);border-radius:10px;padding:11px 14px}
.check-icon{flex:0 0 auto;font-size:11px;font-weight:800;letter-spacing:.05em;border-radius:6px;padding:3px 8px;margin-top:2px}
.check-pass .check-icon{background:#dcfce7;color:#166534}
.check-fail .check-icon{background:#fee2e2;color:#991b1b}
.check-label{font-weight:700;font-size:13.5px}
.check-detail{color:var(--soft);font-size:12.5px;margin-top:2px;word-break:break-word}
.tabs{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}
.tabs button{font:inherit;font-size:13.5px;padding:7px 14px;border-radius:999px;border:1px solid var(--line);background:#fff;color:var(--soft);cursor:pointer}
.tabs button.active{background:var(--brand);border-color:var(--brand);color:#fff;font-weight:700}
.tabs button:hover:not(.active){border-color:#93c5fd;color:var(--brand)}
.toolbar-row{display:flex;flex-wrap:wrap;gap:18px;align-items:center;justify-content:space-between}
.toggle{display:inline-flex;align-items:center;gap:7px;font-size:13px;color:var(--soft);cursor:pointer;user-select:none}
.data-table{width:100%;border-collapse:collapse;font-size:13px;background:#fff}
.data-table th,.data-table td{border:1px solid var(--line);padding:8px 10px;text-align:left;vertical-align:top}
.data-table th{background:#f8fafc;font-size:12.5px;color:#334155;white-space:nowrap}
.data-table td.num,.num{font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.row-name{white-space:nowrap}
.muted{color:var(--muted);font-size:12px}
.cell-ok{color:var(--green);font-weight:700}
.cell-warn{color:var(--amber);font-weight:700}
.cell-bad{color:var(--red);font-weight:800;background:#fef2f2}
.timeline-svg{width:100%;height:auto;background:#fff;border:1px solid var(--line);border-radius:10px;display:block}
.axis-text{font-size:11px;fill:#64748b}
.lane-label{font-size:11.5px;fill:#334155;font-weight:700}
.bar-text{font-size:10.5px}
.legend-text{font-size:11.5px;font-weight:700}
.marker-text,.phase-text,.anomaly-text{font-size:11.5px;font-weight:700}
.timeline-legend{display:flex;flex-wrap:wrap;gap:14px;margin-top:8px;font-size:12px;color:var(--soft)}
.timeline-legend i{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:5px;vertical-align:-1px}
.phase-tag{display:inline-block;border-radius:999px;padding:1px 9px;font-size:11.5px;font-weight:700;white-space:nowrap}
.phase-initial{background:#fee2e2;color:#991b1b}
.phase-user{background:#ffedd5;color:#9a3412}
.phase-initial-settled{background:#dcfce7;color:#166534}
.empty{color:var(--muted);padding:18px;text-align:center}
.link-btn{border:0;background:none;color:var(--brand);cursor:pointer;font:inherit;padding:0;text-decoration:underline}
.node-cell{max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,Menlo,monospace;font-size:11.5px}
tr.row-prepaint{background:#f8fafc;color:var(--muted)}
tr.row-prepaint .phase-tag{background:#e2e8f0;color:#475569}
.anomaly-head{display:flex;flex-wrap:wrap;gap:6px 16px;align-items:baseline;margin-bottom:10px}
.triple{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.triple-compact{grid-template-columns:repeat(3,minmax(0,1fr))}
.action-imgs{display:grid;grid-template-columns:1fr 22px 1fr 1fr;gap:10px;align-items:start}
.arrow{text-align:center;font-size:22px;color:var(--muted);padding-top:60px}
.shot-card{margin:0;min-width:0}
.shot-img-wrap{position:relative;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:#f8fafc}
.shot-img-wrap img{display:block;width:100%;height:auto}
.shot-card figcaption{font-size:12px;color:var(--soft);padding:6px 2px}
.overlay-layer{position:absolute;inset:0;pointer-events:none}
.region-box{position:absolute;border:2px solid;border-radius:3px;box-shadow:0 0 0 1px rgba(255,255,255,.6) inset}
.film-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:12px}
.film-item{display:block;text-align:left;background:#fff;border:1px solid var(--line);border-radius:10px;padding:0;overflow:hidden;cursor:pointer;font:inherit;color:inherit}
.film-item:hover{border-color:#93c5fd;box-shadow:0 4px 14px rgba(29,78,216,.12)}
.film-img{position:relative}
.film-img img{display:block;width:100%;height:auto}
.film-meta{padding:7px 10px;display:flex;flex-direction:column;gap:1px}
.film-meta b{font-size:12.5px}
.film-meta span{font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums}
.action-card,.parity-card{border:1px solid var(--line);border-radius:12px;padding:14px;margin:12px 0;background:#fff}
.action-head,.parity-head{display:flex;justify-content:space-between;gap:10px;align-items:baseline;flex-wrap:wrap;margin-bottom:10px}
.badge{border-radius:999px;padding:2px 10px;font-size:12px;font-weight:800;font-variant-numeric:tabular-nums}
.badge-ok{background:#dcfce7;color:#166534}
.badge-warn{background:#fef3c7;color:#92400e}
.vp-group-title{margin:26px 0 6px;font-size:16px;color:#0f172a;border-bottom:2px solid var(--line);padding-bottom:6px}
.note-bad{background:#fef2f2;border:1px solid #fecaca;color:#7f1d1d;border-radius:8px;padding:10px 12px;font-size:13px}
.note-ok{background:#f0fdf4;border:1px solid #bbf7d0;color:#14532d;border-radius:8px;padding:10px 12px;font-size:13px}
/* lightbox */
#lightbox{position:fixed;inset:0;background:rgba(15,23,42,.82);display:none;z-index:50;overflow:auto;padding:26px 18px}
#lightbox.open{display:block}
.lb-panel{max-width:1180px;margin:0 auto;background:#fff;border-radius:14px;padding:16px 18px}
.lb-head{display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
.lb-nav{display:flex;gap:8px}
.btn{font:inherit;font-size:13px;padding:7px 14px;border-radius:8px;border:1px solid transparent;cursor:pointer}
.btn-primary{background:var(--brand);color:#fff}
.btn-ghost{background:#fff;border-color:var(--line);color:var(--soft)}
.lb-img-wrap{position:relative;max-height:74vh;display:flex;justify-content:center}
.lb-img-wrap img{max-width:100%;max-height:74vh;border:1px solid var(--line);border-radius:8px}
.lb-overlay{max-width:100%}
.lb-legend{display:flex;flex-wrap:wrap;gap:8px 16px;margin-top:10px;font-size:12px;color:var(--soft)}
.box-legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px}
.howto code{background:#eef2ff;border:1px solid #e0e7ff;border-radius:5px;padding:1px 6px;font-size:12.5px}
.howto pre{background:#0f172a;color:#e2e8f0;border-radius:10px;padding:14px 16px;overflow:auto;font-size:12.5px;line-height:1.7}
.howto pre code{background:none;border:0;padding:0;color:inherit}
.grid-2{display:grid;grid-template-columns:1fr 1fr;gap:16px}
@media (max-width:900px){.triple,.triple-compact{grid-template-columns:1fr}.action-imgs{grid-template-columns:1fr}.arrow{padding:0;transform:rotate(90deg)}.checks{grid-template-columns:1fr}.grid-2{grid-template-columns:1fr}}
`;

function shellHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>拆包闪动验证报告 · ${'__RUN_ID__'}</title>
<style>${CSS}</style>
</head>
<body>
<header class="report-head">
  <div class="wrap">
    <h1>工程说明页拆包 · 中途闪动验证报告</h1>
    <p>样稿：P-203 循环水泵检修作业指导书（静态检修流程文本 + 可打开零件示意）</p>
    <p>采集：真实 Google Chrome（puppeteer-core / CDP）｜ 三种构建 × 桌面/窄屏 × 同一操作脚本 ｜ 截图与页面时钟、请求、LayoutShift、区域几何采样对齐</p>
  </div>
</header>
<div class="wrap">

  <div id="verdict-banner"></div>

  <h2 class="section">一、自动判定</h2>
  <ul class="checks" id="checks"></ul>

  <h2 class="section">二、关键指标总表</h2>
  <div class="card" style="padding:0;overflow-x:auto"><div id="metrics-table"></div></div>

  <h2 class="section">三、事件对齐时间线与异常定位</h2>
  <div class="card">
    <div class="toolbar-row">
      <div class="tabs" id="vp-tabs">
        <button data-vp="desktop" class="active">桌面 1280×800</button>
        <button data-vp="narrow">窄屏 390×844</button>
      </div>
      <div class="tabs" id="variant-tabs">
        <button data-variant="baseline">① baseline</button>
        <button data-variant="split-bad" class="active">② split-bad</button>
        <button data-variant="split-fixed">③ split-fixed</button>
      </div>
      <div class="tabs" id="range-tabs">
        <button data-range="3000" class="active">首屏 0–3s</button>
        <button data-range="100000">全程含操作</button>
      </div>
      <label class="toggle"><input type="checkbox" id="toggle-boxes" checked> 截图叠加区域框</label>
    </div>
    <div id="timeline" style="margin-top:12px"></div>
    <div class="timeline-legend" id="timeline-legend"></div>
  </div>

  <div class="grid-2">
    <div class="card">
      <h3 class="sub" style="margin-top:0">异常窗口：挂载前后截图对照</h3>
      <div id="anomaly-card"></div>
    </div>
    <div class="card">
      <h3 class="sub" style="margin-top:0">布局位移事件（可按阶段过滤）</h3>
      <div class="tabs" id="phase-filter">
        <button data-phase="all" class="active">全部</button>
        <button data-phase="initial">仅首屏加载</button>
        <button data-phase="user">仅用户展开</button>
      </div>
      <div style="overflow-x:auto">
      <table class="data-table">
        <thead><tr><th>t(ms)</th><th>阶段</th><th>CLS value</th><th>近期输入</th><th>区域</th><th>变动节点</th><th>最大 dy</th><th>截图</th></tr></thead>
        <tbody id="shift-table-body"></tbody>
      </table>
      </div>
    </div>
  </div>

  <h2 class="section">四、全部对齐截图（点击放大，可看区域框与键盘翻页）</h2>
  <div class="film-grid" id="filmstrip"></div>

  <h2 class="section">五、用户主动展开造成的变化（单独归类）</h2>
  <div class="card">
    <p class="muted" style="margin-top:0">以下配对来自同一操作脚本：展开步骤 2 → 展开步骤 4 → 点击 3 号零件热点 → 全部展开。
    这些变化由用户输入触发，浏览器在 LayoutShift 中标记 <code>hadRecentInput=true</code>，采集器同时用阶段边界标记为 <code>user</code>，
    与首屏慢 chunk 到达导致的非输入位移完全分开统计。</p>
    <p id="user-geo-metric" class="muted" style="margin:0 0 10px"></p>
    <div id="action-cards"></div>
    <h3 class="sub">用户阶段 LayoutShift 记录</h3>
    <div style="overflow-x:auto">
    <table class="data-table">
      <thead><tr><th>t(ms)</th><th>CLS value</th><th>hadRecentInput</th><th>区域</th><th>最大纵向位移</th></tr></thead>
      <tbody id="user-shift-table-body"></tbody>
    </table>
    </div>
  </div>

  <h2 class="section">六、终态一致性（跨构建像素比对）</h2>
  <div id="parity-section"></div>

  <h2 class="section">七、如何复现与工具说明</h2>
  <div class="card howto">
    <div class="grid-2">
      <div>
        <h3 class="sub" style="margin-top:0">一键重放（构建 → 起服务 → Chrome 采集 → 分析 → 报告）</h3>
        <pre><code>npm install        # 仅 puppeteer-core / pngjs / pixelmatch
npm run replay     # 生成 artifacts/runs/&lt;runId&gt;/ 与 artifacts/report/
open artifacts/report/index.html

# 或分步手动回放
npm run build
npm run serve      # http://127.0.0.1:8123/ （chunk 固定延迟 1600ms）
npm run capture -- --base http://127.0.0.1:8123 --out artifacts/runs/manual
npm run analyze -- --run artifacts/runs/manual
npm run report -- --run artifacts/runs/manual</code></pre>
      </div>
      <div>
        <h3 class="sub" style="margin-top:0">三个构建的差异（只改打包/占位，不改终态）</h3>
        <ul>
          <li><b>baseline</b>：<code>tools/build.mjs</code> 把 ui / parts-diagram / main 拼成单个 <code>app.js</code>，零件图随入口同步渲染。</li>
          <li><b>split-bad</b>：原生 ESM 动态 <code>import('./parts-diagram.js')</code>；服务器对该 chunk 注入 1600ms 固定延迟；<code>#parts-slot</code> 初始为空且无预留高度，chunk 到达后整块插入 → 空行/跳动，终态正确。</li>
          <li><b>split-fixed</b>：保留同一拆包与延迟；槽内放置与终态同栅格、同 <code>aspect-ratio</code>、同行高的骨架（含 8 个零件名称），预留高度与终态严格相等，慢资源时文本仍可读。</li>
        </ul>
        <h3 class="sub">证据文件</h3>
        <ul>
          <li><code>manifest.json</code>：截图清单（含页面时钟 t）、探针事件、网络日志、阶段边界、视口、Chrome 版本。</li>
          <li><code>probe.json</code>：Resource Timing（字节/时间）、Paint、100ms 区域几何采样。</li>
          <li><code>compare/</code>：终态跨构建 diff、异常前后 diff、操作前后 diff。</li>
          <li><code>analysis.json</code>：全部归一化指标与判定。</li>
        </ul>
      </div>
    </div>
    <p class="muted">像素比对在同一台机器、同一 Chrome、同一字体栈与 1:1 设备缩放条件下进行；结构指标（CLS、几何位移、资源时间/字节）不依赖像素，可跨机器复现。</p>
  </div>

</div>

<div id="lightbox" role="dialog" aria-modal="true" aria-label="截图放大">
  <div class="lb-panel" id="lightbox-content"></div>
</div>

<script src="report-data.js"></script>
<script src="report-app.js"></script>
</body>
</html>`;
}

function summaryMarkdown(a) {
  const lines = [];
  lines.push('# 拆包闪动验证 · 摘要');
  lines.push('');
  lines.push(`- 运行：\`${a.runId}\` ｜ 分析时间：${a.analyzedAt}`);
  lines.push(`- 总体判定：**${a.pass ? 'PASS' : 'FAIL'}**（${a.checks.filter((c) => c.pass).length}/${a.checks.length} 通过）`);
  lines.push('');
  lines.push('## 判定项');
  for (const c of a.checks) lines.push(`- ${c.pass ? '✅' : '❌'} **${c.label}** — ${c.detail}`);
  lines.push('');
  lines.push('## 关键指标');
  lines.push('');
  lines.push('| 构建 | 视口 | FCP | 挂载t | 入口JS | 延后chunk | 首屏可见CLS | 首屏CLS合计 | 用户CLS | 流程区初始位移 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const vp of a.viewports) {
    for (const v of ['baseline', 'split-bad', 'split-fixed']) {
      const r = a.runs[v]?.[vp.key];
      if (!r) continue;
      const dy = r.procJump ? Math.abs(r.procJump.delta) : 0;
      lines.push(`| ${v} | ${vp.key} | ${r.fcp ?? '—'}ms | ${r.mountT ?? '—'}ms | ${r.resources.initialJsTransfer}B | ${r.resources.deferredChunkTransfer || 0}B@${r.resources.chunkArrivalT ?? '—'}ms | ${r.clsFlashInitial} | ${r.clsInitial} | ${r.clsUser} | ${dy}px |`);
    }
  }
  lines.push('');
  lines.push('## 终态像素一致性');
  for (const c of a.cross.filter((c) => c.trigger === 'settled')) {
    lines.push(`- [${c.viewport}] ${c.a} vs ${c.b}：差异率 ${(c.diff.ratio * 100).toFixed(4)}%（${c.diff.mismatchPixels} px）`);
  }
  lines.push('');
  lines.push('报告：`artifacts/report/index.html`（离线打开，图片为相对路径）。');
  return lines.join('\n') + '\n';
}

export async function writeReport(analysis, reportDir = REPORT_DIR) {
  await mkdir(reportDir, { recursive: true });
  await writeFile(path.join(reportDir, 'report-data.js'), `window.__REPORT_DATA__ = ${JSON.stringify(analysis)};\n`);
  await copyFile(path.join(__dirname, 'report-app.js'), path.join(reportDir, 'report-app.js'));
  const html = shellHtml().replace('__RUN_ID__', analysis.runId);
  await writeFile(path.join(reportDir, 'index.html'), html);
  await writeFile(path.join(reportDir, 'SUMMARY.md'), summaryMarkdown(analysis));
  return reportDir;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--run');
  let runDir;
  if (i >= 0) runDir = path.resolve(args[i + 1]);
  else {
    const latest = path.join(ROOT, 'artifacts', 'latest.json');
    if (existsSync(latest)) runDir = path.join(ROOT, 'artifacts', 'runs', JSON.parse(await readFile(latest, 'utf8')).runId);
    else throw new Error('请用 --run 指定 artifacts/runs/<id>，或先运行 npm run replay');
  }
  const analysis = JSON.parse(await readFile(path.join(runDir, 'analysis.json'), 'utf8'));
  await writeReport(analysis);
  console.log(`[report] 已生成 ${REPORT_DIR}/index.html`);
}
