/*
 * 霜桥气象站 · 朴素通道入口包 LEGACY v1（模拟一次真实构建产物，文件名带构建哈希）
 * 故障要点：按需名词 chunk 的地址在构建时硬编码为本版本路径；
 * 发布 v2 时服务器清理了 /legacy/pkg/v1/ 目录，旧标签不刷新就仍执行本文件，
 * 于是第一次（也是每次）点击都会请求已不存在的旧 chunk -> 404。
 */
(function () {
  'use strict';
  const BUILD = Object.freeze({
    channel: 'legacy',
    version: 'v1',
    buildHash: '7d21',
    entry: '/legacy/pkg/v1/app.v1.7d21.js',
    chunkUrl: '/legacy/pkg/v1/chunks/wind-terms.v1.9f3a2c.json',
    chunkName: 'wind-terms.v1.9f3a2c.json',
  });

  const NOTES_KEY = 'frostbridge.legacy.notes';
  const $ = (id) => document.getElementById(id);

  function log(msg, kind) {
    const box = $('trace-log');
    const line = document.createElement('div');
    line.className = 'log-line' + (kind ? ' ' + kind : '');
    line.textContent = `${new Date().toLocaleTimeString('zh-CN', { hour12: false })}  ${msg}`;
    box.prepend(line);
  }

  // 备注即时保存（刷新后仍在）
  const notes = $('notes');
  notes.value = localStorage.getItem(NOTES_KEY) ||
    '【霜桥站 · 朴素通道 v1 备注】\n（这段文字在刷新进入 v2 后仍会保留在本机）';
  notes.addEventListener('input', () => { try { localStorage.setItem(NOTES_KEY, notes.value); } catch {} });

  $('legacy-badge').textContent = `LEGACY 运行版本 ${BUILD.version} · app.${BUILD.buildHash}.js`;
  $('entry-pkg').textContent = BUILD.entry;
  $('chunk-pkg').textContent = BUILD.chunkUrl;

  function renderTerms(data) {
    const grid = $('wind-cards');
    grid.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'term';
    head.style.borderLeftColor = '#9c6b1f';
    head.innerHTML = `<b>数据集：${data.version}</b><div class="meta">${data.spec} · ${data.terms.length} 条</div>`;
    grid.appendChild(head);
    for (const t of data.terms) {
      const div = document.createElement('div');
      div.className = 'term';
      div.innerHTML = '';
      const b = document.createElement('b');
      b.textContent = `${t.code} · ${t.name}${t.alias ? '（' + t.alias + '）' : ''}`;
      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = t.degrees;
      const p = document.createElement('p');
      p.textContent = t.definition;
      div.append(b, meta, p);
      grid.appendChild(div);
    }
  }

  async function openWind() {
    const status = $('wind-status');
    const errBox = $('wind-error');
    errBox.hidden = true;
    status.textContent = `请求按需 chunk：${BUILD.chunkUrl} …`;
    log(`点击风向名词 → fetch ${BUILD.chunkName}`);
    const t0 = performance.now();
    let res;
    try {
      res = await fetch(BUILD.chunkUrl, { headers: { Accept: 'application/json' }, cache: 'default' });
    } catch (networkErr) {
      const rec = { ok: false, kind: 'network-error', error: String(networkErr.message || networkErr), ms: Math.round(performance.now() - t0), url: BUILD.chunkUrl };
      window.__LEGACY_LAB__.state.lastLoad = rec;
      status.textContent = `网络错误：${rec.error}`;
      showError(`请求根本没有得到响应（${rec.error}）。可能是断线或连接被重置；旧包地址：${BUILD.chunkUrl}`);
      log(`chunk 请求网络失败：${rec.error}`, 'bad');
      return rec;
    }

    const ms = Math.round(performance.now() - t0);
    if (!res.ok) {
      let detail = '';
      try { detail = JSON.stringify(await res.json()); } catch { /* 非 JSON */ }
      const rec = { ok: false, kind: 'http-error', status: res.status, ms, url: BUILD.chunkUrl, body: detail };
      window.__LEGACY_LAB__.state.lastLoad = rec;
      status.textContent = `chunk 响应 HTTP ${res.status}（${ms}ms）`;
      let hint = `旧标签仍在运行 ${BUILD.version} 的入口包，它硬编码的名词 chunk 是 ${BUILD.chunkName}，` +
        `但服务器当前发布的已不是 ${BUILD.version}：旧包目录在新包发布时被清理，所以返回 ${res.status}。`;
      if (res.status === 404 && detail.includes('PACKAGE_REMOVED')) {
        hint = `HTTP 404 PACKAGE_REMOVED：你正在看的旧页是 ${BUILD.version}，它的按需 chunk ` +
          `${BUILD.chunkName} 已随新包发布被移除。这就是「发布新包后第一次点开风向名词失败、刷新又能开」的直接原因——` +
          `刷新会重新拉取 /legacy/ 外壳，拿到当前版本的入口包与新 chunk 地址。`;
      }
      showError(hint);
      log(`chunk 加载失败 HTTP ${res.status}：${detail.slice(0, 160)}`, 'bad');
      return rec;
    }

    const data = await res.json();
    const rec = { ok: true, status: 200, ms, url: BUILD.chunkUrl, version: data.version, count: data.terms.length };
    window.__LEGACY_LAB__.state.lastLoad = rec;
    status.textContent = `✓ chunk 加载成功 HTTP 200（${ms}ms）：${data.version}，${data.terms.length} 条`;
    renderTerms(data);
    log(`chunk 成功：${data.version} / ${data.terms.length} 条 / ${ms}ms`, 'ok');
    return rec;
  }

  function showError(text) {
    $('wind-error-text').textContent = text;
    $('wind-error').hidden = false;
  }

  $('wind-btn').addEventListener('click', () => openWind());
  $('btn-retry').addEventListener('click', () => openWind());
  $('btn-refresh').addEventListener('click', () => {
    log('用户点击「刷新页面，进入当前新包」→ location.reload()');
    location.reload();
  });

  // 自动化时间线读取的钩子
  window.__LEGACY_LAB__ = {
    state: { build: { ...BUILD }, lastLoad: null },
    openWind,
  };
  log(`旧页启动：入口 ${BUILD.entry}；名词 chunk 尚未加载（按需）`);
})();
