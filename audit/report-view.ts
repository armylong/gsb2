/**
 * 把 AuditReport 渲染为自包含 HTML（内联 audit/web/report.css 与 report.js，
 * 无任何 CDN/外部资源，可直接 file:// 打开，也可由 dashboard 服务）。
 */
import fs from 'node:fs';
import type { AuditReport } from './types';

function readAsset(name: string): string {
  return fs.readFileSync(new URL(`./web/${name}`, import.meta.url), 'utf8');
}

function topbar(subtitle: string): string {
  return `
  <header class="topbar">
    <div class="wrap">
      <h1>医疗器械售后前端 · 源码/配置泄漏审计报告</h1>
      <p>六场景 Vite 生产构建对照 · 静态产物扫描 + 本机 Chrome 真实网络流量审计 · 全部离线运行</p>
      <div class="meta-line">${subtitle}</div>
    </div>
  </header>`;
}

/**
 * 页面骨架：extraBody 放在 #report-root 之前（仅放静态控件）；
 * scripts 放在 report.js 之后、body 末尾（所有 DOM 已就绪）。
 */
function shell(extraBody: string, scripts: string): string {
  const css = readAsset('report.css');
  const js = readAsset('report.js');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>泄漏审计 · 医疗器械售后前端对照工程</title>
<style>${css}</style>
</head>
<body>
${topbar('med-aftersales-leak-lab · audit/ · 规则见 audit/engine/rules.ts')}
<div class="wrap">
  ${extraBody}
  <div id="report-root"><div class="verdict-banner verdict-loading">正在加载审计结果…</div></div>
</div>
<script>${js}</script>
${scripts}
</body>
</html>`;
}

function safeEmbedJson(report: AuditReport): string {
  return JSON.stringify(report)
    .replace(/</g, '\\u003c')
    .replace(new RegExp(String.fromCharCode(0x2028), 'g'), '\\u2028')
    .replace(new RegExp(String.fromCharCode(0x2029), 'g'), '\\u2029');
}

/** CLI 生成的静态报告：数据内嵌，打开即看 */
export function renderStaticReport(report: AuditReport): string {
  const dataJson = safeEmbedJson(report);
  return shell('', `<script>window.__AUDIT_REPORT__ = ${dataJson};</script>`);
}

/** 本地看板：巡检模式切换 + 合规堆栈还原校验入口（脚本置于 body 末尾） */
export function renderDashboardHtml(): string {
  const dashboardBody = `
  <div class="toolbar" id="dash-toolbar">
    <div class="mode-group" id="mode-group">
      <button class="btn active" data-mode="static">静态产物巡检</button>
      <button class="btn" data-mode="live">真实浏览器流量</button>
      <button class="btn" data-mode="all">全部（静态+流量）</button>
    </div>
    <button class="btn btn-primary" id="rerun-btn">重新巡检</button>
    <div class="spacer"></div>
    <span class="muted" id="dash-status">默认加载静态结果</span>
  </div>
  <section class="scenario" id="stack-section" style="box-shadow:none">
    <div class="scenario-head" style="cursor:default">
      <span class="scenario-id">STACK</span>
      <span class="scenario-title">合规版离线堆栈 100% 还原校验</span>
      <span class="spacer" style="flex:1"></span>
      <button class="btn btn-primary" id="stack-btn">运行 verify:stack</button>
    </div>
    <div class="scenario-body" id="stack-result">
      <p class="muted">点击按钮将启动本机 Chrome，对场景 06 执行三类可控触发，并用 internal-maps 中的离线映射还原压缩堆栈、与源码标记位置逐行列比对。</p>
    </div>
  </section>`;

  const dashboardScript = `
  <script>
  (function () {
    function escapeHtml(s) {
      return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    var currentMode = 'static';
    var statusEl = document.getElementById('dash-status');
    var root = document.getElementById('report-root');
    function setLoading(text) {
      root.innerHTML = '<div class="verdict-banner verdict-loading">' + text + '</div>';
    }
    function runAudit(mode) {
      currentMode = mode;
      document.querySelectorAll('#mode-group .btn').forEach(function (b) {
        b.classList.toggle('active', b.getAttribute('data-mode') === mode);
      });
      var btn = document.getElementById('rerun-btn');
      btn.disabled = true;
      statusEl.textContent = '巡检中（live/all 会启动 Chrome，约需数十秒）…';
      setLoading('正在执行 ' + mode + ' 模式巡检…');
      fetch('/api/audit?mode=' + encodeURIComponent(mode))
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (report) {
          window.MedAuditReport.render(report);
          statusEl.textContent = '最近巡检：' + report.generatedAt + ' · 模式 ' + mode + ' · 风险场景 ' + report.totals.fail;
        })
        .catch(function (e) {
          root.innerHTML = '<div class="verdict-banner verdict-fail">巡检请求失败：' + escapeHtml(e.message || String(e)) + '</div>';
          statusEl.textContent = '巡检失败';
        })
        .finally(function () { btn.disabled = false; });
    }
    document.querySelectorAll('#mode-group .btn').forEach(function (b) {
      b.addEventListener('click', function () { runAudit(b.getAttribute('data-mode')); });
    });
    document.getElementById('rerun-btn').addEventListener('click', function () { runAudit(currentMode); });

    document.getElementById('stack-btn').addEventListener('click', function () {
      var host = document.getElementById('stack-result');
      var btn = this; btn.disabled = true;
      host.innerHTML = '<p class="muted">校验运行中，请稍候（构建产物需已存在）…</p>';
      fetch('/api/stack-verify').then(function (r) { return r.json(); }).then(function (data) {
        var frameRows = (data.frameChecks || []).map(function (c) {
          return '<div class="rc-box ' + (c.pass ? 'control' : '') + '" style="border-left-color:' + (c.pass ? 'var(--ok)' : 'var(--crit)') + '">' +
            '<strong>' + (c.pass ? '✓ ' : '✗ ') + escapeHtml(c.kind) + ' (' + escapeHtml(c.triggerCode) + ')</strong> — 期望 ' +
            escapeHtml(c.sourceFile + ':' + c.expectedLine + ':' + c.expectedColumn) +
            (c.restoredThrowFrame ? '，实际还原 ' + escapeHtml(c.restoredThrowFrame.originalFile + ':' + c.restoredThrowFrame.originalLine + ':' + c.restoredThrowFrame.originalColumn) : '') +
            '<div class="rc-snippet">' + escapeHtml(c.detail) + '</div></div>';
        }).join('');
        var netRows = (data.networkChecks || []).map(function (c) {
          return '<div class="rc-box ' + (c.pass ? 'control' : '') + '" style="border-left-color:' + (c.pass ? 'var(--ok)' : 'var(--crit)') + '">' +
            '<strong>' + (c.pass ? '✓ ' : '✗ ') + escapeHtml(c.label) + '</strong><div>' + escapeHtml(c.detail) + '</div></div>';
        }).join('');
        host.innerHTML = '<div class="verdict-banner ' + (data.pass ? 'verdict-pass' : 'verdict-fail') + '">' +
          (data.pass ? '✅ 三类压缩堆栈均 100% 还原到原始 TS 文件与行列，浏览器侧合规断言全部通过' : '⛔ 堆栈还原/合规断言未全部通过') + '</div>' +
          frameRows + netRows + '<p class="muted">完整结果：' + escapeHtml(data.reportPath || '') + '</p>';
      }).catch(function (e) {
        host.innerHTML = '<div class="verdict-banner verdict-fail">校验请求失败：' + escapeHtml(e.message || String(e)) + '</div>';
      }).finally(function () { btn.disabled = false; });
    });

    runAudit('static');
  })();
  </script>`;

  return shell(dashboardBody, dashboardScript);
}
