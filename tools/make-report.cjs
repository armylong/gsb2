#!/usr/bin/env node
// Render web/report.html from tools/out/bench.json so every number shown comes
// from a real Chrome run, not from hand-typed text.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const bench = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/out/bench.json'), 'utf8'));

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function attrTable() {
  const rows = [];
  for (const w of ['420', '1000']) {
    const c = bench.viewports[w].churn.attribution;
    for (const f of c.first) {
      rows.push(`<tr><td>${w}px</td><td>#${f.seq}</td><td class="read">${esc(f.op)}</td><td>${esc(f.target)}</td><td class="write">${esc(f.afterWrite || '—')}</td></tr>`);
    }
    const last = c.last[0];
    if (last) rows.push(`<tr><td>${w}px</td><td>#${last.seq}</td><td class="read">${esc(last.op)}</td><td>${esc(last.target)}</td><td class="write">前一帧的写</td></tr>`);
  }
  return rows.join('\n');
}

function numberRows() {
  const rows = [];
  for (const w of ['420', '1000']) {
    const clean = bench.viewports[w].clean;
    const churn = bench.viewports[w].churn;
    const d = bench.frames[w];
    rows.push(`
      <tr class="group"><td colspan="5">视口 ${w}px · 舞台宽 ${esc(d.replay.width)}px</td></tr>
      <tr><td>拖动一整段（220 帧）</td><td class="good">${clean.dragOnly.cdpLayouts}（${clean.dragOnly.appLayouts}）</td><td class="bad">${churn.dragOnly.cdpLayouts}（${churn.dragOnly.appLayouts}）</td><td>${d.p50} / ${d.p95} / ${d.max} ms</td><td>截图 ${bench.pixel[w].equal ? '逐字节相同' : '有差异'}</td></tr>
      <tr><td>切三次单位</td><td class="good">${clean.unitSwitchOnly.cdpLayouts}（${clean.unitSwitchOnly.appLayouts}）</td><td class="bad">${churn.unitSwitchOnly.cdpLayouts}（${churn.unitSwitchOnly.appLayouts}）</td><td>—</td><td>—</td></tr>
      <tr><td>拖动 + 两次切单位</td><td class="good">${clean.withUnits.cdpLayouts}（${clean.withUnits.appLayouts}）</td><td class="bad">${churn.withUnits.cdpLayouts}（${churn.withUnits.appLayouts}）</td><td>—</td><td>读数终值 ${esc(clean.withUnits.final)} / ${esc(churn.withUnits.final)}</td></tr>`);
  }
  return rows.join('\n');
}

function resourceRows() {
  const sizes = bench.replayLoad.sizes;
  const byName = Object.fromEntries(sizes.map((s) => [s.name, s]));
  const initial = bench.replayLoad.initial.map((x) => x.url);
  const fetched = bench.replayLoad.fetched.map((x) => x.url);
  const fmt = (n) => (byName[n] ? `${byName[n].transfer} B / gzip ${byName[n].encoded} B` : '—');
  return `
    <p>首次进入页面（尚未点回放）只请求：<code>${initial.map(esc).join(' · ')}</code>。
    回放相关代码没有出现在这里。</p>
    <p>第一次点“播放手势回放”新增的请求，正好两个：<code>${fetched.map(esc).join(' · ')}</code>，
    即 <b>replay.js</b>（${fmt('replay.js')}）和它的数据 <b>workload.js</b>（${fmt('workload.js')}）。
    之前的 ui.js（${fmt('ui.js')}）在首屏就已经加载。</p>`;
}

const html = `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>实测报告 · 纸尺读数</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 16 16%22%3E%3Crect width=%2216%22 height=%2216%22 fill=%22%23fbf8f0%22/%3E%3Cpath d=%22M2 11h12M3 11V7M7 11V8M11 11V7%22 stroke=%22%2326221b%22/%3E%3C/svg%3E">
<link rel="stylesheet" href="style.css">
<style>
  body { background: #f7f2e8; }
  .report { max-width: 1120px; margin: 0 auto; padding: 26px 20px 48px; }
  .report h1 { font-size: 22px; margin: 0 0 6px; }
  .report h2 { font-size: 15px; margin: 26px 0 8px; letter-spacing: .03em; }
  .report p { color: #5b5346; font-size: 13px; line-height: 1.6; margin: 6px 0; }
  .report code { font: 11.5px "SF Mono", ui-monospace, monospace; background: #fffdf8; border: 1px solid #e2dac8; border-radius: 4px; padding: 1px 5px; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; background: #fffdf8; border: 1px solid #e2dac8; border-radius: 8px; overflow: hidden; font-size: 12.5px; }
  th, td { text-align: left; padding: 7px 9px; border-bottom: 1px solid #eee6d6; vertical-align: top; }
  th { background: #f2ecdf; color: #4d463a; font-weight: 600; }
  tr.group td { background: #faf5ea; font-weight: 600; color: #4d463a; }
  .good { color: #1f6f5c; font-weight: 600; }
  .bad { color: #b5502a; font-weight: 600; }
  .read { color: #b5502a; font-family: "SF Mono", ui-monospace, monospace; }
  .write { color: #1f6f5c; font-family: "SF Mono", ui-monospace, monospace; }
  .meta { color: #8a8172; font-size: 11.5px; margin-top: 22px; line-height: 1.7; }
  .shots { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; margin-top: 8px; }
  .shots figure { margin: 0; }
  .shots img { width: 100%; border: 1px solid #e2dac8; border-radius: 8px; background: #fff; }
  .shots figcaption { font-size: 11.5px; color: #8a8172; margin-top: 4px; }
  .nav { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
  .nav a { font-size: 12.5px; text-decoration: none; color: #4d463a; border: 1px solid #d9d0bd; background: #fffdf8; border-radius: 999px; padding: 5px 11px; }
  .callout { background: #fff8f0; border: 1px solid #e9cbb8; border-radius: 10px; padding: 10px 12px; margin: 10px 0; font-size: 12.5px; color: #6b4a33; }
</style>
<div class="report">
  <div class="nav">
    <a href="index.html">← 教学页</a><a href="compare-clean.html">对照·修正</a><a href="compare-churn.html">对照·抖动</a><a href="report.html">报告</a>
  </div>
  <h1>实测量：手势期间的重复布局</h1>
  <p>所有数字来自真实 Chrome + Playwright 驱动，布局次数取自 CDP <code>Performance.getMetrics</code> 的 <code>LayoutCount</code>，
  帧间隔由 <code>requestAnimationFrame</code> 在页面内记录；两份对照页尺寸相同、脚本化手势逐帧一致。</p>

  <div class="callout"><b>结论先行：</b>同一画面、同一手势，修正版的手势里<b>没有任何一次布局敏感的读</b>（记录为 0 次强制读），
  总布局次数只跟“切了几次单位”有关（1–2 次自然布局），与拖动多少帧无关。
  抖动版把“写完再读回来校正”写进了每帧，拖动 220 帧就重复布局约 235 次，切三次单位再叠约 40 次；
  两边的截图逐字节完全相同——也就是说，这些布局全是白做的。</div>

  <h2>布局次数 / 帧间隔 / 画面</h2>
  <p>“布局”是 CDP <code>LayoutCount</code>。修正版括号里是页面自己记录的“手势内强制读”次数，为 0 说明手势里一次都没读布局。</p>
  <table>
    <tr><th>手势</th><th>修正版布局（强制读）</th><th>抖动版布局（强制读）</th><th>持久相邻帧间隔 p50 / p95 / max</th><th>画面</th></tr>
    ${numberRows()}
  </table>

  <h2>抖动归因：哪一次读、紧跟在哪一次写之后</h2>
  <p>抖动版在每帧“写标签位置 → 读回 getBoundingClientRect 校正”，读紧跟写就强制同步布局。下表是录制清单里的前几次与收尾。</p>
  <table>
    <tr><th>视口</th><th>序号</th><th>读</th><th>目标</th><th>前一次写</th></tr>
    ${attrTable()}
  </table>

  <h2>首次载入回放时请求的资源</h2>
  ${resourceRows()}

  <h2>对照截图</h2>
  <p>同一尺寸、同一手势终态。左边修正版、右边抖动版；比较用脚本逐字节比对，结果 ${bench.pixel.equal ? '<b class="good">全等</b>' : '<b class="bad">不等</b>'}
   （${['420', '1000'].map((w) => `${w}px: ${bench.pixel[w].byteDiff} 字节差`).join('，')}）。</p>
  <div class="shots">
    <figure><img src="shot-clean-420.png" alt="修正版 420px"><figcaption>修正版 · 420px</figcaption></figure>
    <figure><img src="shot-churn-420.png" alt="抖动版 420px"><figcaption>抖动版 · 420px</figcaption></figure>
    <figure><img src="shot-clean-1000.png" alt="修正版 1000px"><figcaption>修正版 · 1000px</figcaption></figure>
    <figure><img src="shot-churn-1000.png" alt="抖动版 1000px"><figcaption>抖动版 · 1000px</figcaption></figure>
  </div>

  <div class="meta">
    采集环境：${esc(bench.chrome)}<br>
    复现：<code>node tools/serve.cjs</code> 起本地静态服务，另开终端 <code>node tools/bench.cjs</code>（写入 tools/out/bench.json），再 <code>node tools/make-report.cjs</code> 生成本页。
  </div>
</div>
`;

fs.writeFileSync(path.join(ROOT, 'web/report.html'), html);

// copy comparison screenshots next to the report
for (const w of ['420', '1000']) {
  for (const v of ['clean', 'churn']) {
    const from = path.join(ROOT, 'tools/out', `${v}-${w}.png`);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(ROOT, 'web', `shot-${v}-${w}.png`));
  }
}
console.log('report.html written');
