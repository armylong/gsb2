/* report-app.js —— 验证报告渲染（纯原生 JS，由 tools/report.mjs 复制到 artifacts/report/）
   数据来自同目录 report-data.js 的 window.__REPORT_DATA__。
   图片路径相对报告目录：../runs/<runId>/... */
(function () {
  'use strict';
  const D = window.__REPORT_DATA__;
  if (!D) { document.body.innerHTML = '<p style="padding:40px">缺少 report-data.js，请先运行 npm run replay。</p>'; return; }

  const BASE = '../runs/' + D.runId + '/';
  const VLABEL = {
    baseline: '① baseline 拆包前',
    'split-bad': '② split-bad 朴素拆包',
    'split-fixed': '③ split-fixed 预留修复',
  };
  const VP_LABEL = {};
  (D.viewports || []).forEach((v) => { VP_LABEL[v.key] = (v.key === 'desktop' ? '桌面' : '窄屏') + ' ' + v.width + '×' + v.height; });

  const state = { vp: 'desktop', variant: 'split-bad', range: 3000, phase: 'all', boxes: true, lightboxSeq: null };
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmtBytes = (n) => n == null ? '—' : n >= 1024 ? (n / 1024).toFixed(1) + ' KB' : n + ' B';
  const pct = (r) => r == null ? '—' : (r * 100).toFixed(3) + '%';
  const imgUrl = (rel) => BASE + rel;
  const run = () => D.runs[state.variant][state.vp];
  const shotImg = (s) => `${state.variant}/${state.vp}/shots/${s.file}`;

  const REGION_COLORS = {
    '#parts-slot': '#7c3aed',
    '#parts-section': '#a855f7',
    '#procedure-section': '#2563eb',
    '#acceptance-section': '#0891b2',
    'header.site-header': '#64748b',
    '.controls-bar': '#0d9488',
    'details.step[data-step="2"]': '#16a34a',
    'details.step[data-step="4"]': '#65a30d',
    '#part-detail': '#d97706',
  };
  const REGION_NAMES = {
    '#parts-slot': '零件槽 #parts-slot',
    '#parts-section': '零件示意区',
    '#procedure-section': '检修流程区',
    '#acceptance-section': '验收区',
    'header.site-header': '页头',
    '.controls-bar': '展开控制条',
    'details.step[data-step="2"]': '步骤2',
    'details.step[data-step="4"]': '步骤4',
    '#part-detail': '零件说明卡',
  };

  /* ---------------- 顶部结论与 checks ---------------- */
  function renderBanner() {
    const banner = $('#verdict-banner');
    const pass = D.pass;
    banner.className = 'banner ' + (pass ? 'banner-pass' : 'banner-fail');
    banner.innerHTML =
      '<div class="banner-title">' + (pass ? '✔ 验证通过：缺陷可复现、修复有效、终态一致' : '✘ 存在未通过的判定项') + '</div>' +
      '<div class="banner-meta">运行 ' + esc(D.runId) + ' ｜ 分析时间 ' + esc(D.analyzedAt) +
      ' ｜ 浏览器 ' + esc((Object.values(D.runs).flatMap((v) => Object.values(v))[0] || {}).chromeVersion || '—') + '</div>';

    $('#checks').innerHTML = D.checks.map((c) =>
      '<li class="check ' + (c.pass ? 'check-pass' : 'check-fail') + '">' +
      '<span class="check-icon">' + (c.pass ? 'PASS' : 'FAIL') + '</span>' +
      '<div><div class="check-label">' + esc(c.label) + '</div><div class="check-detail">' + esc(c.detail) + '</div></div></li>'
    ).join('');
  }

  /* ---------------- 总指标表 ---------------- */
  function renderMetricsTable() {
    const rows = [];
    for (const vp of D.viewports) {
      for (const v of ['baseline', 'split-bad', 'split-fixed']) {
        const r = D.runs[v][vp.key];
        if (!r) continue;
        const procDy = r.procJump ? Math.abs(r.procJump.delta) : 0;
        const dyCls = procDy >= 80 ? 'cell-bad' : procDy > 4 ? 'cell-warn' : 'cell-ok';
        const clsCls = r.clsFlashInitial >= 0.05 ? 'cell-bad' : r.clsFlashInitial > 0.02 ? 'cell-warn' : 'cell-ok';
        rows.push(
          '<tr>' +
          '<td class="row-name"><b>' + VLABEL[v] + '</b><br><span class="muted">' + VP_LABEL[vp.key] + '</span></td>' +
          '<td>' + (r.fcp != null ? r.fcp.toFixed(0) + ' ms' : '—') + '</td>' +
          '<td>' + (r.loadEnd != null ? r.loadEnd.toFixed(0) + ' ms' : '—') + '</td>' +
          '<td>' + (r.mountT != null ? Math.round(r.mountT) + ' ms' : '—') + '</td>' +
          '<td>' + fmtBytes(r.resources.initialJsTransfer) + '</td>' +
          '<td>' + (r.resources.deferredChunkTransfer ? fmtBytes(r.resources.deferredChunkTransfer) + '<br><span class="muted">到达 ' + r.resources.chunkArrivalT + ' ms</span>' : '无独立 chunk') + '</td>' +
          '<td class="' + clsCls + '" title="FCP 之后、用户操作之前的可见位移 CLS；括号为全部首屏 LayoutShift 合计">' + r.clsFlashInitial.toFixed(3) + '<br><span class="muted">可见 ' + r.flashShiftCount + ' 次 / 合计 ' + r.clsInitial.toFixed(3) + '</span></td>' +
          '<td>' + r.clsUser.toFixed(3) + '<br><span class="muted">' + r.userShiftCount + ' 次</span></td>' +
          '<td class="' + dyCls + '">' + procDy + ' px' + (r.procJump ? '<br><span class="muted">@' + r.procJump.t + 'ms</span>' : '') + '</td>' +
          '</tr>'
        );
      }
    }
    $('#metrics-table').innerHTML =
      '<table class="data-table"><thead><tr>' +
      '<th>构建 / 视口</th><th>FCP</th><th>load</th><th>零件模块挂载</th><th>首屏入口 JS</th><th>延后 chunk</th>' +
      '<th>首屏可见 CLS</th><th>用户阶段 CLS</th><th>流程区最大纵向位移</th>' +
      '</tr></thead><tbody>' + rows.join('') + '</tbody></table>';
  }

  /* ---------------- 时间线 SVG ---------------- */
  function renderTimeline() {
    const r = run();
    const box = $('#timeline');
    const tFull = Math.max(
      3000,
      ...r.shots.map((s) => s.tPage),
      ...r.shifts.map((s) => s.t),
      ...Object.values(r.resources.byKind).flat().map((x) => x.responseEnd || 0),
      r.userStartT || 0
    ) + 250;
    const tMax = state.range === 3000 ? 3000 : Math.ceil(tFull / 100) * 100;

    const W = 980, H = 400, L = 60, R = 18, T = 16, B = 38;
    const pw = W - L - R;
    const x = (t) => L + Math.max(0, Math.min(t, tMax)) / tMax * pw;

    // 几何曲线（analysis 的 geoSeries 为 100ms 连续采样）；按当前时间范围过滤，
    // 避免首屏视图把用户阶段的点夹到右边界形成尖刺。
    const geoAll = r.geoSeries || { proc: [], slot: [] };
    const geo = {
      proc: (geoAll.proc || []).filter((p) => p.t <= tMax),
      slot: (geoAll.slot || []).filter((p) => p.t <= tMax),
    };

    const yRes = 44;
    const yGeo0 = 92, yGeoH = 96;
    const yShiftBase = 268;
    const yShot0 = 300, yShot1 = 318;
    const yAxis = 344;

    let svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" class="timeline-svg" role="img" aria-label="事件对齐时间线">';

    // 网格 + 时间轴刻度
    const step = tMax <= 3000 ? 500 : Math.ceil(tMax / 10 / 100) * 100;
    for (let t = 0; t <= tMax + 1; t += step) {
      const xx = x(t);
      svg += '<line x1="' + xx + '" y1="' + T + '" x2="' + xx + '" y2="' + yAxis + '" stroke="#eef2f7" stroke-width="1"/>';
      svg += '<text x="' + xx + '" y="' + (yAxis + 16) + '" class="axis-text" text-anchor="middle">' + t + '</text>';
    }
    svg += '<text x="' + L + '" y="' + (yAxis + 32) + '" class="axis-text">页面时钟 t (ms，以导航起点为 0)</text>';

    // 阶段背景
    if (r.userStartT != null && r.userStartT < tMax) {
      svg += '<rect x="' + x(r.userStartT) + '" y="' + T + '" width="' + (W - R - x(r.userStartT)) + '" height="' + (yAxis - T) + '" fill="rgba(217,119,6,.07)"/>';
      svg += '<text x="' + (x(r.userStartT) + 6) + '" y="' + (T + 14) + '" class="phase-text" fill="#b45309">用户操作阶段</text>';
    }

    // 异常窗口
    if (r.anomaly) {
      const c = state.variant === 'split-fixed' ? '22,163,74' : '220,38,38';
      const a0 = x(r.anomaly.mountT - 260), a1 = x(r.anomaly.mountT + 260);
      svg += '<rect x="' + a0 + '" y="' + T + '" width="' + Math.max(2, a1 - a0) + '" height="' + (yAxis - T) + '" fill="rgba(' + c + ',.08)"/>';
      svg += '<text x="' + (a0 + 7) + '" y="' + (T + 15) + '" class="anomaly-text" fill="rgb(' + c + ')" text-anchor="start">异常窗口 ±260ms</text>';
    }

    // 泳道标签与分隔
    svg += '<text x="8" y="' + (yRes + 5) + '" class="lane-label">请求</text>';
    svg += '<line x1="' + L + '" y1="' + (yRes + 14) + '" x2="' + (W - R) + '" y2="' + (yRes + 14) + '" stroke="#f1f5f9"/>';
    svg += '<text x="8" y="' + (yGeo0 + 20) + '" class="lane-label">布局</text>';
    svg += '<line x1="' + L + '" y1="' + (yGeo0 + yGeoH + 8) + '" x2="' + (W - R) + '" y2="' + (yGeo0 + yGeoH + 8) + '" stroke="#f1f5f9"/>';
    svg += '<text x="8" y="' + (yShiftBase - 30) + '" class="lane-label">位移事件</text>';
    svg += '<text x="8" y="' + (yShot0 + 14) + '" class="lane-label">截图</text>';

    // 请求条
    const kindColor = { bundle: '#7c3aed', entry: '#2563eb', chunk: '#f59e0b', css: '#94a3b8', other: '#cbd5e1' };
    const kindName = { bundle: '单包 app.js', entry: '入口 main/ui', chunk: '延后 parts-diagram', css: '样式', other: '其他' };
    Object.entries(r.resources.byKind).forEach(([kind, list]) => {
      list.forEach((res) => {
        const bx = x(res.startTime);
        const bw = Math.max(2.5, x(res.responseEnd) - bx);
        const base = res.name.split('/').pop().split('?')[0];
        svg += '<rect x="' + bx.toFixed(1) + '" y="' + (yRes - 12) + '" width="' + bw.toFixed(1) + '" height="18" rx="4" fill="' + (kindColor[kind] || '#cbd5e1') + '" opacity="0.9">' +
          '<title>' + esc(base) + ' [' + (kindName[kind] || kind) + ']&#10;start=' + res.startTime + 'ms responseEnd=' + res.responseEnd + 'ms&#10;transferSize=' + res.transferSize + ' B</title></rect>';
        if (bw > 46) svg += '<text x="' + (bx + 5) + '" y="' + (yRes + 1) + '" class="bar-text" fill="#fff">' + esc(base.length > 22 ? base.slice(0, 21) + '…' : base) + '</text>';
      });
    });

    // 几何曲线：流程区下移量（相对最早稳定值）
    if (geo.proc && geo.proc.length > 1) {
      const y0v = geo.proc[0].y;
      const dys = geo.proc.map((p) => p.y - y0v);
      const maxDy = Math.max(20, ...dys.map((d) => Math.abs(d)));
      const yp = (d) => yGeo0 + yGeoH - (Math.max(0, d) / maxDy) * yGeoH;
      const path = geo.proc.map((p, i) => (i ? 'L' : 'M') + x(p.t).toFixed(1) + ',' + yp(p.y - y0v).toFixed(1)).join(' ');
      for (const gv of [0, 0.5, 1]) {
        const yy = yGeo0 + yGeoH - gv * yGeoH;
        svg += '<line x1="' + L + '" y1="' + yy + '" x2="' + (W - R) + '" y2="' + yy + '" stroke="#e2e8f0" stroke-dasharray="3 4"/>';
        svg += '<text x="' + (L - 6) + '" y="' + (yy + 4) + '" class="axis-text" text-anchor="end">' + Math.round(gv * maxDy) + 'px</text>';
      }
      svg += '<path d="' + path + '" fill="none" stroke="#dc2626" stroke-width="2.2"/>';
      svg += '<text x="' + (W - R) + '" y="' + (yGeo0 - 2) + '" class="legend-text" fill="#dc2626" text-anchor="end">流程区 top 下移（最大 ' + (r.procJump ? Math.abs(r.procJump.delta) : '—') + ' px）</text>';
    }
    if (geo.slot && geo.slot.length > 1) {
      const maxH = Math.max(40, ...geo.slot.map((p) => p.h));
      const ys = (h) => yGeo0 + yGeoH - (h / maxH) * yGeoH;
      const path = geo.slot.map((p, i) => (i ? 'L' : 'M') + x(p.t).toFixed(1) + ',' + ys(p.h).toFixed(1)).join(' ');
      svg += '<path d="' + path + '" fill="none" stroke="#16a34a" stroke-width="1.8" stroke-dasharray="6 3"/>';
      svg += '<text x="' + L + '" y="' + (yGeo0 - 2) + '" class="legend-text" fill="#16a34a">零件槽高度（最大 ' + (r.slotHJump ? Math.abs(r.slotHJump.delta) : '—') + ' px）</text>';
    }

    // 位移事件条（首帧前记账用灰色，真实可见闪动用红色，用户阶段用琥珀色）
    r.shifts.forEach((s) => {
      if (s.t > tMax) return;
      const h = Math.max(5, Math.min(46, s.value * 170));
      const xx = x(s.t);
      const color = s.phase === 'user' ? '#d97706' : (s.visible === false ? '#cbd5e1' : '#dc2626');
      svg += '<rect x="' + (xx - 5) + '" y="' + (yShiftBase - h) + '" width="10" height="' + h + '" rx="2" fill="' + color + '" opacity="0.85">' +
        '<title>' + (s.phase === 'initial' ? (s.visible === false ? '首帧前布局记账（无可见空帧）' : '首屏可见位移') : '用户阶段位移') +
        ' t=' + s.t + 'ms value=' + s.value +
        ' hadRecentInput=' + s.hadRecentInput + ' region=' + (s.region || '?') + ' maxDy=' + s.maxDy + 'px</title></rect>';
    });

    // 截图刻度
    r.shots.forEach((s) => {
      if (s.tPage > tMax) return;
      const xx = x(s.tPage);
      const color = s.phase === 'user' || s.phase === 'user-final' ? '#d97706'
        : s.phase === 'initial-settled' ? '#16a34a' : '#94a3b8';
      svg += '<line x1="' + xx.toFixed(1) + '" y1="' + yShot0 + '" x2="' + xx.toFixed(1) + '" y2="' + yShot1 + '" stroke="' + color + '" stroke-width="2">' +
        '<title>#' + s.seq + ' ' + esc(s.trigger) + ' t=' + s.tPage + 'ms' + (s.scrollY ? ' scrollY=' + s.scrollY : '') + '</title></line>';
    });

    // 挂载标记线（标签放在轴线上方，避免与顶部请求条/异常标签重叠）
    if (r.mountT != null && r.mountT <= tMax) {
      const xx = x(r.mountT);
      svg += '<line x1="' + xx + '" y1="' + T + '" x2="' + xx + '" y2="' + yAxis + '" stroke="#7c3aed" stroke-width="1.4" stroke-dasharray="5 4"/>';
      svg += '<text x="' + (xx + 5) + '" y="' + (yAxis - 7) + '" class="marker-text" fill="#7c3aed">parts:mounted ' + Math.round(r.mountT) + 'ms</text>';
    }

    svg += '</svg>';
    box.innerHTML = svg;

    $('#timeline-legend').innerHTML =
      '<span><i style="background:#7c3aed"></i>单包 app.js</span>' +
      '<span><i style="background:#2563eb"></i>入口 main/ui</span>' +
      '<span><i style="background:#f59e0b"></i>延后 chunk</span>' +
      '<span><i style="background:#dc2626"></i>首屏位移</span>' +
      '<span><i style="background:#d97706"></i>用户阶段位移/截图</span>' +
      '<span><i style="background:#16a34a"></i>几何曲线/终态截图</span>' +
      '<span><i style="background:#94a3b8"></i>时间轴截图</span>';
  }

  /* ---------------- 位移事件表 ---------------- */
  function renderShiftTable() {
    const r = run();
    const list = r.shifts.filter((s) => state.phase === 'all' || s.phase === state.phase);
    const body = $('#shift-table-body');
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="7" class="empty">该阶段没有记录到 LayoutShift（修复/基线构建的预期结果）。</td></tr>';
      return;
    }
    body.innerHTML = list.map((s) => {
      const node = s.node ? (s.node.tag + (s.node.id ? '#' + s.node.id : '') + (s.node.cls ? '.' + String(s.node.cls).split(/\s+/).slice(0, 2).join('.') : '')) : '—';
      const nearShot = r.shots.slice().sort((a, b) => Math.abs(a.tPage - s.t) - Math.abs(b.tPage - s.t))[0];
      return '<tr' + (s.visible === false ? ' class="row-prepaint"' : '') + '>' +
        '<td class="num">' + s.t + '</td>' +
        '<td><span class="phase-tag phase-' + s.phase + '">' + (s.phase === 'initial' ? '首屏加载' : '用户展开') +
        (s.visible === false ? ' · 首帧前记账' : '') + '</span></td>' +
        '<td class="num">' + s.value.toFixed(4) + '</td>' +
        '<td>' + (s.hadRecentInput ? '是' : '否') + '</td>' +
        '<td>' + esc(s.region || '—') + '</td>' +
        '<td class="node-cell" title="' + esc(s.node && s.node.text || '') + '">' + esc(node) + '</td>' +
        '<td class="num">' + s.maxDy + ' px</td>' +
        '<td><button class="link-btn" data-shot-seq="' + (nearShot ? nearShot.seq : '') + '">查看截图 #' + (nearShot ? nearShot.seq : '—') + '</button></td>' +
        '</tr>';
    }).join('');
  }

  /* ---------------- 异常配对卡片 ---------------- */
  function renderAnomaly() {
    const r = run();
    const box = $('#anomaly-card');
    if (!r.anomaly) {
      box.innerHTML = '<p class="empty">baseline 的零件模块在首帧前已内联挂载，没有“挂载前后”异常窗口。</p>';
      return;
    }
    const a = r.anomaly;
    const d = a.diff;
    const verdict = state.variant === 'split-fixed'
      ? '骨架与终态等高等栅格：几何跳变 ≈ 0；两图差异来自骨架→真实模块的内容替换（预期）。'
      : '空挂载点在 chunk 到达后整块插入：下方流程区被推下，形成可见空行/跳动；终态图与其他构建一致。';
    box.innerHTML =
      '<div class="anomaly-head"><b>挂载前后最近时点对照</b>' +
      '<span class="muted">mount=' + a.mountT + 'ms ｜ pre t=' + a.pre.tPage + 'ms ｜ post t=' + a.post.tPage + 'ms</span></div>' +
      '<div class="triple">' +
      shotCard(a.pre, '挂载前最后一张（#' + a.pre.seq + '）') +
      shotCard(a.post, '挂载后第一张（#' + a.post.seq + '）') +
      diffCard(d, '像素差异（红框为差异聚集区）') +
      '</div>' +
      '<p class="anomaly-note ' + (state.variant === 'split-fixed' ? 'note-ok' : 'note-bad') + '">' + esc(verdict) + '</p>' +
      (d.comparable ? '<p class="muted">像素差异 ' + d.mismatchPixels + ' / ' + (d.width * d.height) +
        '（' + pct(d.ratio) + '）；差异包围盒 x[' + d.bbox.x0 + ',' + d.bbox.x1 + '] y[' + d.bbox.y0 + ',' + d.bbox.y1 + ']（视口像素）。</p>' : '');
  }

  function shotCard(shot, caption) {
    return '<figure class="shot-card"><div class="shot-img-wrap">' +
      '<img loading="lazy" src="' + imgUrl(shot.img || shotImg(shot)) + '" alt="' + esc(caption) + '">' +
      overlayHtml(shot) +
      '</div><figcaption>' + esc(caption) + '</figcaption></figure>';
  }

  function diffCard(d, caption) {
    if (!d || !d.diffImg) return '<figure class="shot-card"><figcaption>' + esc(caption) + '（无）</figcaption></figure>';
    return '<figure class="shot-card"><div class="shot-img-wrap"><img loading="lazy" src="' + imgUrl(d.diffImg) + '" alt="' + esc(caption) + '"></div><figcaption>' + esc(caption) + '<br><span class="muted">差异率 ' + pct(d.ratio) + '</span></figcaption></figure>';
  }

  function overlayHtml(shot) {
    if (!state.boxes || !shot.boxes) return '';
    const vw = shot.viewport && shot.viewport.w || 1280;
    const vh = shot.viewport && shot.viewport.h || 800;
    return '<div class="overlay-layer">' + Object.entries(shot.boxes).map(([sel, b]) => {
      const c = REGION_COLORS[sel] || '#ef4444';
      return '<div class="region-box" style="left:' + (b.x / vw * 100) + '%;top:' + (b.y / vh * 100) +
        '%;width:' + (b.w / vw * 100) + '%;height:' + (b.h / vh * 100) + '%;border-color:' + c + '" title="' +
        esc(REGION_NAMES[sel] || sel) + ' ' + b.w + '×' + b.h + '@(' + b.x + ',' + b.y + ')"></div>';
    }).join('') + '</div>';
  }

  /* ---------------- 截图胶片 + 灯箱 ---------------- */
  function renderFilmstrip() {
    const r = run();
    $('#filmstrip').innerHTML = r.shots.map((s) =>
      '<button type="button" class="film-item" data-seq="' + s.seq + '">' +
      '<div class="film-img"><img loading="lazy" src="' + imgUrl(shotImg(s)) + '" alt="截图 #' + s.seq + ' ' + esc(s.trigger) + '">' + overlayHtml(s) + '</div>' +
      '<div class="film-meta"><b>#' + s.seq + ' ' + esc(s.trigger) + '</b><span>t=' + s.tPage + 'ms · ' + phaseShort(s.phase) +
      (s.scrollY ? ' · y=' + s.scrollY : '') + '</span></div></button>'
    ).join('');
  }

  function phaseShort(p) {
    return p === 'user' || p === 'user-final' ? '用户' : p === 'initial-settled' ? '初始终态' : '首屏';
  }

  function openLightbox(seq) {
    state.lightboxSeq = seq;
    renderLightbox();
    $('#lightbox').classList.add('open');
  }
  function closeLightbox() {
    state.lightboxSeq = null;
    $('#lightbox').classList.remove('open');
  }
  function renderLightbox() {
    const r = run();
    const s = r.shots.find((x) => x.seq === state.lightboxSeq) || r.shots[0];
    if (!s) return;
    state.lightboxSeq = s.seq;
    const idx = r.shots.findIndex((x) => x.seq === s.seq);
    const boxes = Object.entries(s.boxes || {}).map(([sel, b]) =>
      '<span class="box-legend"><i style="background:' + (REGION_COLORS[sel] || '#ef4444') + '"></i>' +
      esc(REGION_NAMES[sel] || sel) + ' ' + b.w + '×' + b.h + ' @(' + b.x + ',' + b.y + ')</span>').join('');
    $('#lightbox-content').innerHTML =
      '<div class="lb-head"><div><b>#' + s.seq + ' · ' + esc(s.trigger) + '</b> ' +
      '<span class="muted">t=' + s.tPage + 'ms ｜ 阶段 ' + phaseShort(s.phase) + ' ｜ scrollY=' + s.scrollY +
      ' ｜ 采样对齐 Δ=' + (s.sampleDeltaT ?? '—') + 'ms</span></div>' +
      '<div class="lb-nav"><button id="lb-prev" class="btn btn-ghost">← 上一张</button><button id="lb-next" class="btn btn-ghost">下一张 →</button><button id="lb-close" class="btn btn-primary">关闭</button></div></div>' +
      '<div class="lb-img-wrap"><img id="lb-img" src="' + imgUrl(shotImg(s)) + '" alt="截图">' +
      '<div class="overlay-layer lb-overlay">' + (state.boxes ? Object.entries(s.boxes || {}).map(([sel, b]) => {
        const vw = s.viewport.w, vh = s.viewport.h, c = REGION_COLORS[sel] || '#ef4444';
        return '<div class="region-box" style="left:' + (b.x / vw * 100) + '%;top:' + (b.y / vh * 100) +
          '%;width:' + (b.w / vw * 100) + '%;height:' + (b.h / vh * 100) + '%;border-color:' + c + '"></div>';
      }).join('') : '') + '</div></div>' +
      '<div class="lb-legend">' + boxes + '</div>';
    $('#lb-close').onclick = closeLightbox;
    $('#lb-prev').onclick = () => { state.lightboxSeq = r.shots[(idx - 1 + r.shots.length) % r.shots.length].seq; renderLightbox(); };
    $('#lb-next').onclick = () => { state.lightboxSeq = r.shots[(idx + 1) % r.shots.length].seq; renderLightbox(); };
  }

  /* ---------------- 用户主动展开专区 ---------------- */
  function renderUserSection() {
    const r = run();
    const userDy = r.procJumpUser ? Math.abs(r.procJumpUser.delta) : 0;
    $('#user-geo-metric').innerHTML = '用户阶段流程区文档位置最大变化：<b class="' + (userDy > 4 ? 'cell-warn' : 'cell-ok') + '">' +
      userDy + ' px</b>' + (r.procJumpUser ? '（' + r.procJumpUser.selector + ' ' + r.procJumpUser.dim + ' @' + r.procJumpUser.t + 'ms，主要来自零件说明卡展开）' : '（无 ≥2px 跳变）');
    const cards = r.actions.map((a) => {
      const d = a.diff;
      return '<div class="action-card">' +
        '<div class="action-head"><b>' + esc(a.label) + '</b><span class="muted">' + a.from.tPage + 'ms → ' + a.to.tPage + 'ms</span></div>' +
        '<div class="action-imgs">' +
        '<figure class="shot-card"><div class="shot-img-wrap"><img loading="lazy" src="' + imgUrl(a.from.img) + '" alt="展开前"></div><figcaption>操作前 · scrollY=' + a.from.scrollY + '</figcaption></figure>' +
        '<div class="arrow">→</div>' +
        '<figure class="shot-card"><div class="shot-img-wrap"><img loading="lazy" src="' + imgUrl(a.to.img) + '" alt="展开后"></div><figcaption>操作后 · scrollY=' + a.to.scrollY + '</figcaption></figure>' +
        '<figure class="shot-card diff-mini"><div class="shot-img-wrap"><img loading="lazy" src="' + imgUrl(d.diffImg) + '" alt="差异"></div><figcaption>差异 ' + pct(d.ratio) + '</figcaption></figure>' +
        '</div></div>';
    }).join('');
    $('#action-cards').innerHTML = cards || '<p class="empty">该场景无操作配对。</p>';

    $('#user-shift-table-body').innerHTML = r.userShifts.length ? r.userShifts.map((s) =>
      '<tr><td class="num">' + s.t + '</td><td class="num">' + s.value.toFixed(4) + '</td>' +
      '<td>' + (s.hadRecentInput ? '是（浏览器已标记近期输入）' : '否') + '</td><td>' + esc(s.region || '—') + '</td>' +
      '<td class="num">' + s.maxDy + ' px</td></tr>').join('')
      : '<tr><td colspan="5" class="empty">用户操作阶段没有触发 LayoutShift 记录（部分浏览器对 details 展开的记录可能并入，几何采样曲线仍记录了高度变化）。</td></tr>';
  }

  /* ---------------- 终态一致性 ---------------- */
  function renderParity() {
    const box = $('#parity-section');
    const groups = D.viewports.map((vp) => {
      const entries = D.cross.filter((c) => c.viewport === vp.key);
      const cards = entries.map((c) => {
        const ok = c.diff.comparable && c.diff.ratio <= 0.002;
        return '<div class="parity-card">' +
          '<div class="parity-head"><b>' + VP_LABEL[vp.key] + ' · ' + (c.trigger === 'settled' ? '初始终态' : '用户操作终态') +
          '：' + VLABEL[c.a] + ' vs ' + VLABEL[c.b] + '</b>' +
          '<span class="badge ' + (ok ? 'badge-ok' : 'badge-warn') + '">' + pct(c.diff.ratio) + '</span></div>' +
          '<div class="triple triple-compact">' +
          '<figure class="shot-card"><div class="shot-img-wrap"><img loading="lazy" src="' + imgUrl(c.aImg) + '"></div><figcaption>' + c.a + '</figcaption></figure>' +
          '<figure class="shot-card"><div class="shot-img-wrap"><img loading="lazy" src="' + imgUrl(c.bImg) + '"></div><figcaption>' + c.b + '</figcaption></figure>' +
          '<figure class="shot-card"><div class="shot-img-wrap"><img loading="lazy" src="' + imgUrl(c.diffImg) + '"></div><figcaption>像素 diff</figcaption></figure>' +
          '</div></div>';
      }).join('');
      return '<h3 class="vp-group-title">' + VP_LABEL[vp.key] + '</h3>' + cards;
    }).join('');
    box.innerHTML = groups;
  }

  /* ---------------- 总渲染与事件绑定 ---------------- */
  function renderExplorer() {
    $$('#vp-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.vp === state.vp));
    $$('#variant-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.variant === state.variant));
    $$('#range-tabs button').forEach((b) => b.classList.toggle('active', Number(b.dataset.range) === state.range));
    renderTimeline();
    renderShiftTable();
    renderAnomaly();
    renderFilmstrip();
    renderUserSection();
  }

  function renderAll() {
    renderBanner();
    renderMetricsTable();
    renderParity();
    renderExplorer();
  }

  document.addEventListener('click', (e) => {
    const vpBtn = e.target.closest('#vp-tabs button');
    if (vpBtn) { state.vp = vpBtn.dataset.vp; renderExplorer(); return; }
    const vBtn = e.target.closest('#variant-tabs button');
    if (vBtn) { state.variant = vBtn.dataset.variant; renderExplorer(); return; }
    const rBtn = e.target.closest('#range-tabs button');
    if (rBtn) { state.range = Number(rBtn.dataset.range); renderTimeline(); return; }
    const fBtn = e.target.closest('#phase-filter button');
    if (fBtn) {
      state.phase = fBtn.dataset.phase;
      $$('#phase-filter button').forEach((b) => b.classList.toggle('active', b === fBtn));
      renderShiftTable();
      return;
    }
    const boxToggle = e.target.closest('#toggle-boxes');
    if (boxToggle) { state.boxes = boxToggle.checked; renderFilmstrip(); if (state.lightboxSeq != null) renderLightbox(); renderAnomaly(); return; }
    const film = e.target.closest('.film-item');
    if (film) { openLightbox(Number(film.dataset.seq)); return; }
    const link = e.target.closest('.link-btn');
    if (link && link.dataset.shotSeq) { openLightbox(Number(link.dataset.shotSeq)); return; }
    if (e.target.id === 'lightbox') closeLightbox();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeLightbox();
    if (state.lightboxSeq == null) return;
    const r = run();
    const idx = r.shots.findIndex((x) => x.seq === state.lightboxSeq);
    if (e.key === 'ArrowLeft') { state.lightboxSeq = r.shots[(idx - 1 + r.shots.length) % r.shots.length].seq; renderLightbox(); }
    if (e.key === 'ArrowRight') { state.lightboxSeq = r.shots[(idx + 1) % r.shots.length].seq; renderLightbox(); }
  });

  renderAll();
})();
