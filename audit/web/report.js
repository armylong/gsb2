/* 审计报告前端渲染（纯原生 JS，无外部依赖，可 file:// 直接打开） */
(function () {
  'use strict';

  var RULE_LABELS = {
    SM_MAP_FILE_PUBLIC: '公开 .map 文件',
    SM_REFERENCE_COMMENT: 'sourceMappingURL 引用',
    SM_INLINE_DATA_URI: '内联 base64 映射',
    SM_SOURCES_CONTENT: 'sourcesContent 全量源码',
    SM_SOURCE_TREE_EXPOSED: '原始目录结构',
    SM_ABSOLUTE_PATH: '本机绝对路径',
    SM_DEPENDENCY_MAP_RESIDUAL: '第三方 map 残留',
    NET_SOURCE_MAP_HEADER: '响应头指向映射',
    NET_MAP_FETCHED: '浏览器实际拉取 map',
    NET_BODY_LEAK: '网络响应体泄漏',
    SECRET_BUNDLED: '密钥误打包',
    PATH_ABSOLUTE_BUNDLE: '包内绝对路径字符串',
    COMPLIANT_CLEAN: '合规基线通过',
    BUILD_MISSING: '产物缺失',
    AUDIT_LIVE_ERROR: '浏览器审计失败'
  };
  var RULE_ORDER = Object.keys(RULE_LABELS);
  var SEV_LABEL = { critical: '严重', high: '高危', medium: '中危', low: '低危', info: '通过/信息' };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function ruleLabel(id) { return RULE_LABELS[id] || id; }
  function locOf(f) {
    if (f.url && f.source === 'network') return f.url;
    if (f.file) return f.file + (f.line ? ':' + f.line : '');
    return '';
  }

  function verdictBanner(r) {
    if (r.hasRisk) {
      var c = r.totals.critical, h = r.totals.high, m = r.totals.medium;
      return '<div class="verdict-banner verdict-fail">⛔ 巡检未通过：共 ' + r.totals.fail +
        ' 个场景存在风险（严重 ' + c + ' / 高危 ' + h + ' / 中危 ' + m +
        '）。CLI 退出码为 1，需按根因建议修复后重新发版。</div>';
    }
    return '<div class="verdict-banner verdict-pass">✅ 巡检通过：全部场景未发现中危及以上泄漏风险。</div>';
  }

  function stats(r) {
    var t = r.totals;
    return '<div class="stat-row">' +
      stat(t.scenarios, '审计场景', '') +
      stat(t.pass, '通过', 'num-pass') +
      stat(t.fail, '失败', 'num-fail') +
      stat(t.critical, '严重', 'num-critical') +
      stat(t.high, '高危', 'num-high') +
      stat(t.medium, '中危', 'num-medium') +
      stat(t.low + t.info, '低危/信息', '') +
      '</div>';
  }
  function stat(n, label, cls) {
    return '<div class="stat-card"><div class="num ' + cls + '">' + n + '</div><div class="lbl">' + label + '</div></div>';
  }

  function matrix(r) {
    var ruleSet = {};
    r.results.forEach(function (s) {
      s.findings.forEach(function (f) {
        if (f.ruleId === 'COMPLIANT_CLEAN' || f.ruleId === 'AUDIT_LIVE_ERROR') return;
        ruleSet[f.ruleId] = true;
      });
    });
    var rules = RULE_ORDER.filter(function (id) { return ruleSet[id]; })
      .concat(Object.keys(ruleSet).filter(function (id) { return !RULE_LABELS[id]; }));

    var html = '<h2 style="font-size:19px;margin:0 0 12px">规则 × 场景 命中矩阵</h2>';
    html += '<div class="legend"><span><i class="hit hit-static">静</i> 静态产物命中</span>' +
      '<span><i class="hit hit-net">网</i> 真实流量命中</span><span><i class="hit hit-both">双</i> 两条证据链均命中</span></div>';
    html += '<table class="matrix"><thead><tr><th class="rule-name">审计规则</th>';
    r.results.forEach(function (s) { html += '<th>' + esc(s.scenarioId.replace(/^(\d+)-.*/, '$1')) + '</th>'; });
    html += '</tr></thead><tbody>';
    rules.forEach(function (rule) {
      html += '<tr><td class="rule-name"><code>' + esc(rule) + '</code><br><span class="muted">' + esc(ruleLabel(rule)) + '</span></td>';
      r.results.forEach(function (s) {
        var fs = s.findings.filter(function (f) { return f.ruleId === rule; });
        var sources = {};
        fs.forEach(function (f) { sources[f.source] = true; });
        if (!fs.length) { html += '<td><span class="miss">—</span></td>'; return; }
        var cls = sources.static && sources.network ? 'hit-both' : sources.network ? 'hit-net' : 'hit-static';
        var txt = sources.static && sources.network ? '双' : sources.network ? '网' : '静';
        html += '<td><span class="hit ' + cls + '" title="' + esc(fs.map(function (f) { return f.title; }).join('；')) + '">' + txt + '×' + fs.length + '</span></td>';
      });
      html += '</tr>';
    });
    html += '</tbody></table>';
    return html;
  }

  function rootCausesHtml(f) {
    if (!f.rootCauses || !f.rootCauses.length) return '';
    return '<div class="rc-list"><strong style="font-size:12.5px;color:var(--ink-2)">触发泄漏的配置根因：</strong>' +
      f.rootCauses.map(function (rc) {
        return '<div class="rc-box ' + (rc.level === 'control' ? 'control' : '') + '">' +
          '<div><span class="rc-kind">' + esc(rc.kind) + '</span> ' +
          '<span class="rc-file">@ ' + esc(rc.file) + (rc.line ? ':' + rc.line : '') + '</span></div>' +
          (rc.snippet ? '<code class="rc-snippet">' + esc(rc.snippet) + '</code>' : '') +
          '<div>' + esc(rc.description) + '</div>' +
          '<div class="rc-rec">🛠 修复：' + esc(rc.recommendation) + '</div>' +
          '</div>';
      }).join('') + '</div>';
  }

  function findingHtml(f, sevFilter) {
    if (sevFilter !== 'all' && f.severity !== sevFilter) return '';
    var loc = locOf(f);
    return '<div class="finding" data-sev="' + f.severity + '">' +
      '<div class="finding-head">' +
      '<span class="sev-dot sev-' + f.severity + '" title="' + SEV_LABEL[f.severity] + '"></span>' +
      '<span class="rule-tag">' + esc(f.ruleId) + '</span>' +
      '<span class="src-tag ' + (f.source === 'network' ? 'src-network' : 'src-static') + '">' + (f.source === 'network' ? '真实流量' : '静态产物') + '</span>' +
      '<span class="finding-title">' + esc(f.title) + '</span>' +
      (loc ? '<span class="finding-loc">' + esc(loc) + '</span>' : '') +
      '</div>' +
      '<div class="finding-body">' +
      '<p>' + esc(f.detail) + '</p>' +
      (f.evidence ? '<pre class="evidence">' + esc(f.evidence) + '</pre>' : '') +
      (f.remediation ? '<div class="remediation">🛠 ' + esc(f.remediation) + '</div>' : '') +
      rootCausesHtml(f) +
      '</div></div>';
  }

  function networkHtml(s) {
    if (!s.network) return '';
    var n = s.network;
    var mapReqs = n.requests.filter(function (r) { return /\.map(\?|$)/i.test(r.url) || r.responseHeaders.sourcemap || r.responseHeaders['x-sourcemap']; });
    var rows = n.requests.filter(function (r) {
      return /\.(js|map|css|json|html?)(\?|$)/i.test(r.url) || r.responseHeaders.sourcemap || r.responseHeaders['x-sourcemap'];
    }).map(function (r) {
      var hdr = r.responseHeaders.sourcemap || r.responseHeaders['x-sourcemap'] || '';
      return '<tr><td>' + esc(r.method) + '</td><td>' + esc(r.status || '—') + '</td><td>' + esc(r.url) + '</td><td>' + esc(hdr) + '</td></tr>';
    }).join('');
    var stacks = (n.capturedStacks || []).map(function (st) {
      return '<div><strong>' + esc(st.kind) + '：</strong>' + esc(st.message) +
        '<pre class="stack-mini">' + esc(st.stack) + '</pre></div>';
    }).join('');
    return '<details class="net-details"><summary>真实浏览器网络流量（' + n.requests.length + ' 个请求' +
      (mapReqs.length ? '，其中映射相关 ' + mapReqs.length : '') + '，浏览器 ' + esc(n.browser || 'Chrome') + '，耗时 ' + n.durationMs + 'ms）</summary>' +
      '<table class="net-table"><thead><tr><th>方法</th><th>状态</th><th>URL</th><th>SourceMap 头</th></tr></thead><tbody>' +
      rows + '</tbody></table>' +
      '<h4 style="margin:14px 0 4px;font-size:13px">浏览器可控触发捕获的压缩堆栈</h4>' + stacks +
      '<p class="muted">探针场景徽章：' + esc(n.scenarioBadge || '—') + '；采集入口 ' + esc(n.url) + '</p>' +
      '</details>';
  }

  function scenarioHtml(s, sevFilter) {
    var visible = s.findings.filter(function (f) { return sevFilter === 'all' || f.severity === sevFilter; });
    var checks = (s.checks || []).map(function (c) {
      return '<span class="check ' + (c.ok ? 'ok' : 'bad') + '" title="' + esc(c.detail) + '">' + (c.ok ? '✓ ' : '✗ ') + esc(c.label) + '</span>';
    }).join('');
    var rcControls = (s.controls || []).map(function (rc) {
      return '<div class="rc-box control"><span class="rc-kind">' + esc(rc.kind) + '</span> <span class="rc-file">@ ' + esc(rc.file) + (rc.line ? ':' + rc.line : '') + '</span><div>' + esc(rc.description) + '</div></div>';
    }).join('');

    var body = '<div class="checks">' + checks + '</div>';
    if (s.error) body += '<div class="rc-box" style="border-left-color:var(--crit)"><strong>审计执行错误：</strong>' + esc(s.error) + '</div>';
    body += visible.length ? visible.map(function (f) { return findingHtml(f, sevFilter); }).join('') :
      '<div class="check ok" style="display:block;text-align:center;padding:18px">当前过滤条件下无发现项</div>';
    body += networkHtml(s);
    if (s.controls && s.controls.length) {
      body += '<details class="net-details"><summary>已识别的合规控制措施（' + s.controls.length + '）</summary>' + rcControls + '</details>';
    }

    return '<section class="scenario" data-id="' + esc(s.scenarioId) + '">' +
      '<div class="scenario-head" data-toggle>' +
      '<span class="scenario-id">' + esc(s.scenarioId.split('-').slice(0, 2).join('-')) + '</span>' +
      '<span class="scenario-title">' + esc(s.scenarioTitle) + '</span>' +
      '<span class="status-pill status-' + s.status + '">' + (s.status === 'pass' ? '✓ 通过' : s.status === 'error' ? '审计错误' : '✗ 存在风险') + '</span>' +
      '<span class="scenario-counts">' +
        (s.counts.critical ? '<span class="cnt cnt-critical">crit ' + s.counts.critical + '</span>' : '') +
        (s.counts.high ? '<span class="cnt cnt-high">high ' + s.counts.high + '</span>' : '') +
        (s.counts.medium ? '<span class="cnt cnt-medium">med ' + s.counts.medium + '</span>' : '') +
        (s.counts.low ? '<span class="cnt cnt-low">low ' + s.counts.low + '</span>' : '') +
        (s.counts.info ? '<span class="cnt cnt-info">info ' + s.counts.info + '</span>' : '') +
      '</span>' +
      '<span class="muted">发现 ' + s.findings.length + ' · ' + s.durationMs + 'ms</span>' +
      '<span class="chev">▾</span>' +
      '</div><div class="scenario-body">' + body + '</div></section>';
  }

  var state = { sev: 'all' };

  function render(report) {
    var root = document.getElementById('report-root');
    if (!root || !report) return;
    var html = verdictBanner(report) + stats(report) + matrix(report);
    html += '<div class="toolbar"><strong>场景明细</strong><div class="spacer"></div><div class="filter-group" id="sev-filters">' +
      ['all', 'critical', 'high', 'medium', 'low', 'info'].map(function (sev) {
        return '<button class="filter-chip ' + (state.sev === sev ? 'active' : '') + '" data-sev="' + sev + '">' +
          (sev === 'all' ? '全部级别' : SEV_LABEL[sev]) + '</button>';
      }).join('') + '</div></div>';
    html += report.results.map(function (s) { return scenarioHtml(s, state.sev); }).join('');
    html += '<div class="footer-note">本报告由 med-aftersales-leak-lab 审计器离线生成 · 静态规则见 audit/engine/rules.ts · ' +
      '网络流量通过本机 Chrome CDP 采集 · 生成时间 ' + esc(report.generatedAt) + ' · 模式 ' + esc(report.mode) + '</div>';
    root.innerHTML = html;

    root.querySelectorAll('[data-toggle]').forEach(function (head) {
      head.addEventListener('click', function () { head.parentElement.classList.toggle('collapsed'); });
    });
    root.querySelectorAll('#sev-filters .filter-chip').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.sev = btn.getAttribute('data-sev');
        render(report);
      });
    });
  }

  window.MedAuditReport = { render: render };

  document.addEventListener('DOMContentLoaded', function () {
    if (window.__AUDIT_REPORT__) render(window.__AUDIT_REPORT__);
  });
})();
