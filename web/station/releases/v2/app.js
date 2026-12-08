/* 霜桥气象站 · 正规通道说明页逻辑（v2 构建）
 * 与 v1 使用同一份应用逻辑；仅 BUILD 元数据不同，视觉差异在 styles.css。
 * 所有包地址都通过 document.baseURI（<base> 钉在 /station/releases/v2/）解析。
 */
(function () {
  'use strict';

  const BUILD = Object.freeze({
    version: 'v2',
    buildId: 'v2-20261201',
    spec: '十六方位与现代风场术语规范（2026 修订版）',
    releasedAt: '2026-12-01',
  });

  const NOTES_KEY = 'frostbridge.station.notes';      // 刻意不带版本号：跨版本保住备注
  const PENDING_KEY = 'frostbridge.station.pendingUpgrade';
  const DISMISS_KEY = 'frostbridge.station.dismissedVersion';
  const TERMS_URL = new URL('wind-terms.json', document.baseURI).href;
  const ASSETS = ['version.json', 'styles.css', 'app.js', 'wind-terms.json'];

  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const DEFAULT_NOTES = [
    '【霜桥站 · 北脊观测点】观测备注（v2 页面首次打开的默认内容；若你从 v1 升级而来，这里会显示你在 v1 写的备注）',
    '07:40 接班巡检：桥面有薄霜，气温 -2.1℃，能见度约 6 km。',
    '08:05 风向按 2026 规范复核：10 秒平均 NNE 24°，与旧手册的「东北风/条风」区间口径不同，已改录 16 方位编码。',
    '09:10 设备：wind-logger-07 电量 82%，超声三维正常；名词包已更新为 v2-20261201（含阵风/风向突变）。',
  ].join('\n');

  /* ---------------- 状态（同时挂到 window 供自动化时间线读取） ---------------- */
  const state = {
    build: { ...BUILD },
    published: null,          // 服务器当前发布版本
    release: null,            // /api/release 完整载荷
    online: navigator.onLine,
    swController: Boolean(navigator.serviceWorker && navigator.serviceWorker.controller),
    notes: { savedAt: null, length: 0 },
    wind: { status: 'idle', url: TERMS_URL, count: 0, source: null, ms: null, at: null, error: null, dataset: null },
    upgrade: { phase: 'idle', target: null, intent: false, files: [], missing: [], message: '' },
    cache: [],
  };
  window.__STATION_LAB__ = {
    state,
    async openWind() { return loadWind(); },
    async reloadWind() { return loadWind(true); },
    async enterUpgrade() { return startUpgrade(state.published || 'v2', { intent: true }); },
    async prefetch(target) { return prefetchVersion(target || state.published || 'v2'); },
    dismiss() { dismissVersion(); },
    setNotes(text) { const ta = $('notes'); ta.value = text; ta.dispatchEvent(new Event('input', { bubbles: true })); },
    async refreshCachePanel() { return refreshCachePanel(); },
  };

  /* ---------------- 小工具 ---------------- */
  function log(msg, kind) {
    const box = $('event-log');
    const line = document.createElement('div');
    line.className = 'log-line' + (kind ? ' ' + kind : '');
    line.textContent = `${new Date().toLocaleTimeString('zh-CN', { hour12: false })}  ${msg}`;
    box.prepend(line);
    while (box.children.length > 30) box.lastChild.remove();
  }

  function setNetDot() {
    const dot = $('net-dot');
    dot.textContent = state.online ? '在线' : '离线（缓存仍可读）';
    dot.classList.toggle('offline', !state.online);
  }

  /* ---------------- 备注：即时保存 ---------------- */
  const notesEl = $('notes');
  try {
    notesEl.value = localStorage.getItem(NOTES_KEY) || DEFAULT_NOTES;
  } catch { notesEl.value = DEFAULT_NOTES; }
  state.notes.length = notesEl.value.length;
  if (localStorage.getItem(NOTES_KEY)) {
    $('notes-saved').textContent = '已恢复本机备注';
  }
  notesEl.addEventListener('input', () => {
    try { localStorage.setItem(NOTES_KEY, notesEl.value); } catch { /* 隐私模式等 */ }
    state.notes.savedAt = new Date().toISOString();
    state.notes.length = notesEl.value.length;
    $('notes-saved').textContent = '已即时保存 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
  });
  // 跨标签页同步备注（同一 origin 的另一个旧标签也能看到）
  window.addEventListener('storage', (e) => {
    if (e.key === NOTES_KEY && typeof e.newValue === 'string' && document.activeElement !== notesEl) {
      notesEl.value = e.newValue;
      state.notes.length = notesEl.value.length;
      $('notes-saved').textContent = '已从另一标签同步 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
    }
  });

  /* ---------------- 风向名词：按需加载 ---------------- */
  function renderWindMeta() {
    const w = state.wind;
    const meta = $('wind-meta');
    if (w.status === 'idle') { meta.hidden = true; return; }
    meta.hidden = false;
    const sourceText = w.source === 'service-worker-cache'
      ? 'Service Worker 缓存命中（请求未到达服务器）'
      : w.source === 'network'
        ? '网络到达服务器（响应已写入 SW 缓存）'
        : '—';
    meta.innerHTML = '';
    meta.appendChild(document.createTextNode(
      `包: ${w.url}\n结果: ${w.status === 'ok' ? '成功' : '失败'} · ${w.count} 条名词 · 来源: ${sourceText}` +
      (w.ms != null ? ` · 耗时 ${w.ms}ms` : '') + (w.error ? ` · 错误: ${w.error}` : ''),
    ));
    meta.style.whiteSpace = 'pre-wrap';
  }

  function renderWindError() {
    const box = $('wind-error');
    const w = state.wind;
    if (w.status !== 'error') { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = '';
    const strong = document.createElement('strong');
    strong.textContent = '风向名词说明加载失败';
    const p = document.createElement('p');
    p.textContent = `本页（${BUILD.version}）请求版本化名词包失败：${w.error}。` +
      ' 正规通道下包地址钉在 /station/releases/' + BUILD.version + '/，且 SW 已缓存过的包离线仍可读；' +
      '若你在朴素通道看到 404 PACKAGE_REMOVED，则是旧包被新发布清理的典型现象。';
    const retry = document.createElement('button');
    retry.className = 'btn secondary';
    retry.type = 'button';
    retry.textContent = '重试加载';
    retry.addEventListener('click', () => loadWind(true));
    box.append(strong, p, retry);
  }

  function renderTerms(data) {
    const grid = $('wind-cards');
    grid.innerHTML = '';
    const banner = document.createElement('div');
    banner.className = 'dataset-banner';
    banner.innerHTML = '';
    const b = document.createElement('b');
    b.textContent = `当前解释数据集：${data.version}｜${data.spec}`;
    banner.append(b, document.createElement('br'), document.createTextNode(data.namingRule || ''));
    if (data.differenceFromV2) {
      banner.append(document.createElement('br'), document.createTextNode('版本差异：' + data.differenceFromV2));
    }
    grid.appendChild(banner);

    for (const t of data.terms) {
      const card = document.createElement('article');
      card.className = 'term-card';
      card.style.animationDelay = Math.min(120 + data.terms.indexOf(t) * 45, 600) + 'ms';

      const top = document.createElement('div');
      top.className = 'term-top';
      const code = document.createElement('span');
      code.className = 'term-code';
      code.textContent = t.code;
      const name = document.createElement('span');
      name.className = 'term-name';
      name.textContent = t.name;
      top.append(code, name);
      if (t.alias) {
        const alias = document.createElement('span');
        alias.className = 'term-alias';
        alias.textContent = '别名：' + t.alias;
        top.appendChild(alias);
      }

      const deg = document.createElement('div');
      deg.className = 'term-deg';
      deg.textContent = '方位区间 ' + t.degrees;

      const def = document.createElement('p');
      def.className = 'term-def';
      def.textContent = t.definition;

      const obs = document.createElement('div');
      obs.className = 'term-obs';
      obs.textContent = '观测要点：' + t.observation;

      card.append(top, deg, def, obs);
      grid.appendChild(card);
    }
  }

  async function loadWind() {
    if (state.wind.status === 'loading') return state.wind;
    state.wind.status = 'loading';
    state.wind.error = null;
    $('wind-btn').disabled = true;
    $('wind-btn').textContent = '正在加载名词包…';
    renderWindError();
    renderWindMeta();
    log(`请求风向名词包: ${TERMS_URL}`);

    // 先查 Cache Storage 作为「本次是否会命中 SW 缓存」的旁证（权威标记以 DevTools/CDP 为准）
    let cachedBefore = false;
    try {
      if ('caches' in window) cachedBefore = Boolean(await caches.match(TERMS_URL));
    } catch { /* noop */ }

    const t0 = performance.now();
    try {
      const res = await fetch(TERMS_URL, { headers: { Accept: 'application/json' } });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} ${res.statusText}`);
        err.status = res.status;
        throw err;
      }
      const data = await res.json();
      const ms = Math.round(performance.now() - t0);
      state.wind = {
        status: 'ok', count: Array.isArray(data.terms) ? data.terms.length : 0,
        source: cachedBefore ? 'service-worker-cache' : 'network',
        ms, at: new Date().toISOString(), error: null, url: TERMS_URL, dataset: data.version,
      };
      renderTerms(data);
      renderWindMeta();
      $('wind-reload').hidden = false;
      log(`名词包就绪：${data.version}，${state.wind.count} 条；来源=${state.wind.source}；${ms}ms`, 'ok');
      refreshCachePanel();
    } catch (err) {
      state.wind.status = 'error';
      state.wind.error = err.message || String(err);
      renderWindMeta();
      renderWindError();
      log(`名词包失败: ${state.wind.error}`, 'warn');
    } finally {
      $('wind-btn').disabled = false;
      $('wind-btn').textContent = state.wind.status === 'ok' ? '收起 / 重新打开风向名词说明' : '重试打开风向名词说明';
    }
    return state.wind;
  }

  $('wind-btn').addEventListener('click', () => {
    if (state.wind.status === 'ok') {
      // 已加载过：再次点击直接重新请求（演示缓存），而不是折叠
      loadWind();
    } else {
      loadWind();
    }
  });
  $('wind-reload').addEventListener('click', () => loadWind());
  $('terms-url').textContent = TERMS_URL;

  /* ---------------- 发布指针轮询 + 升级流程 ---------------- */
  const bar = $('publish-bar');
  const statusBox = $('upgrade-status');

  function renderPublishBar() {
    const published = state.published;
    const dismissed = (() => { try { return localStorage.getItem(DISMISS_KEY); } catch { return null; } })();
    const hasNew = published && published !== BUILD.version;
    bar.hidden = !(hasNew && dismissed !== published);
    if (hasNew) {
      $('published-text').textContent = `服务器当前发布 ${published}（本页仍运行 ${BUILD.version}）`;
      const meta = state.release?.versions?.[published];
      $('published-detail').textContent = meta
        ? `${meta.buildId} · ${meta.spec} · 发布于 ${meta.releasedAt}。旧标签无需关闭：本页名词包仍钉在 ${BUILD.version} 目录。`
        : '';
      $('btn-upgrade').textContent = `进入 ${published}（保留备注）`;
      $('btn-prefetch').textContent = `仅预下载 ${published} 资源`;
    }
    renderUpgradeStatus();
  }

  function renderUpgradeStatus() {
    const u = state.upgrade;
    if (u.phase === 'idle') { statusBox.hidden = true; return; }
    statusBox.hidden = false;
    statusBox.className = 'upgrade-status ' + (u.phase === 'blocked' ? 'blocked' : u.phase === 'ready' ? 'ready' : 'downloading');
    statusBox.textContent = '';
    const p = document.createElement('p');
    p.style.margin = '0';
    p.textContent = u.message;
    statusBox.appendChild(p);
    if (u.files.length) {
      const ul = document.createElement('ul');
      for (const f of u.files) {
        const li = document.createElement('li');
        li.style.color = f.ok ? 'var(--ok)' : 'var(--bad)';
        li.textContent = `${f.ok ? '✓ 已下载/缓存' : '✗ 失败'} ${f.file}（${f.url}${f.error ? ' — ' + f.error : ''}）`;
        ul.appendChild(li);
      }
      statusBox.appendChild(ul);
    }
  }

  async function pollRelease() {
    try {
      const res = await fetch('/api/release', { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const wasOffline = !state.online;
      state.release = data;
      state.published = data.published;
      state.online = true;
      setNetDot();
      renderPublishBar();
      if (wasOffline) log('与发布指针的连接恢复', 'ok');
      // 断线前已明确要求升级且停在 blocked：联网后按「当前发布版本」自动继续
      if (state.upgrade.intent && state.upgrade.phase === 'blocked' && state.published) {
        log(`联网恢复，按当前发布版本 ${state.published} 继续升级`);
        startUpgrade(state.published, { intent: true, auto: true });
      }
    } catch (err) {
      state.online = false;
      setNetDot();
      log('发布指针不可达（疑似断线）：' + (err.message || err), 'warn');
    }
  }

  async function prefetchVersion(ver) {
    const meta = state.release?.versions?.[ver];
    const base = meta?.base || `/station/releases/${ver}/`;
    const files = meta?.files || ASSETS;
    const results = [];
    for (const file of files) {
      const url = base + file;
      const t0 = performance.now();
      try {
        const res = await fetch(url, { headers: { Accept: '*/*' } });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        await res.arrayBuffer(); // 确保包体真正下载完成
        results.push({ file, url, ok: true, ms: Math.round(performance.now() - t0) });
        log(`预取成功 ${file}（${results[results.length - 1].ms}ms）`);
      } catch (err) {
        results.push({ file, url, ok: false, error: err.message || String(err) });
        log(`预取失败 ${file}: ${err.message || err}`, 'warn');
      }
      refreshCachePanel();
    }
    return results;
  }

  async function startUpgrade(ver, opts = {}) {
    ver = ver || state.published;
    if (!ver) { log('还不知道服务器发布版本，稍后再试'); return; }
    state.upgrade = { phase: 'downloading', target: ver, intent: opts.intent !== false, files: [], missing: [], message: `正在按当前发布版本 ${ver} 预取版本化资源（页面壳 + 样式 + 脚本 + 名词包）…` };
    renderUpgradeStatus();
    bar.hidden = false;
    $('btn-upgrade').disabled = true;
    $('btn-prefetch').disabled = true;

    const files = await prefetchVersion(ver);
    const missing = files.filter((f) => !f.ok);
    state.upgrade.files = files;
    state.upgrade.missing = missing.map((f) => f.file);

    if (missing.length === 0) {
      state.upgrade.phase = 'ready';
      state.upgrade.message = `✓ ${ver} 的全部 ${files.length} 个包都已在本机缓存。即将进入 ${ver}：页面、脚本与风向解释将同属一个版本；观测备注保留。`;
      renderUpgradeStatus();
      try { localStorage.setItem(PENDING_KEY, ver); } catch { /* noop */ }
      log(`升级就绪：1.2s 后导航到 /station/（服务器当前发布 ${ver}）`, 'ok');
      await sleep(1200);
      try { localStorage.removeItem(PENDING_KEY); } catch { /* noop */ }
      window.location.assign(`/station/?entered=${ver}&t=${Date.now()}`);
      return;
    }

    state.upgrade.phase = 'blocked';
    state.upgrade.message =
      `当前发布链路不可达：${ver} 有 ${missing.length}/${files.length} 个包从未成功下载（见清单），` +
      `不能在离线状态进入 ${ver}。与此同时，本页 ${BUILD.version} 的脚本与名词包已在 Service Worker 缓存中，` +
      `旧版风向解释现在仍可离线打开。恢复联网后会自动按当前发布版本 ${ver} 继续；也可点上方按钮重试。`;
    renderUpgradeStatus();
    try { localStorage.setItem(PENDING_KEY, ver); } catch { /* noop */ }
    log(`升级被阻断：${missing.length} 个新包缺失，旧版资源仍可读`, 'warn');
    $('btn-upgrade').disabled = false;
    $('btn-prefetch').disabled = false;
  }

  function dismissVersion() {
    try { localStorage.setItem(DISMISS_KEY, state.published || BUILD.version); } catch { /* noop */ }
    bar.hidden = true;
    log(`已选择留在 ${BUILD.version}；旧标签将持续读取同版本解释`);
  }

  $('btn-upgrade').addEventListener('click', () => startUpgrade(state.published, { intent: true }));
  $('btn-prefetch').addEventListener('click', async () => {
    const ver = state.published;
    $('btn-prefetch').disabled = true;
    state.upgrade = { phase: 'downloading', target: ver, intent: false, files: [], missing: [], message: `仅预取 ${ver} 资源，不立即进入…` };
    renderUpgradeStatus();
    const files = await prefetchVersion(ver);
    const missing = files.filter((f) => !f.ok);
    state.upgrade.files = files;
    state.upgrade.missing = missing.map((f) => f.file);
    state.upgrade.phase = missing.length ? 'blocked' : 'ready';
    state.upgrade.message = missing.length
      ? `预取完成但 ${missing.length} 个包失败（可能断线）：${missing.map((f) => f.file).join('、')}。`
      : `✓ ${ver} 资源已全部缓存，现在可以点「进入 ${ver}」。`;
    renderUpgradeStatus();
    $('btn-prefetch').disabled = false;
  });
  $('btn-dismiss').addEventListener('click', dismissVersion);

  window.addEventListener('online', () => { state.online = true; setNetDot(); pollRelease(); });
  window.addEventListener('offline', () => { state.online = false; setNetDot(); });

  /* ---------------- 缓存面板 / 重置 ---------------- */
  async function refreshCachePanel() {
    const info = $('cache-info');
    if (!('caches' in window)) { info.textContent = '当前浏览器不支持 Cache Storage'; return; }
    try {
      const names = await caches.keys();
      const all = [];
      for (const name of names) {
        const cache = await caches.open(name);
        const reqs = await cache.keys();
        for (const r of reqs) all.push({ cache: name, url: new URL(r.url).pathname });
      }
      state.cache = all;
      if (!all.length) { info.textContent = '（暂无缓存条目：打开一次风向名词包或预取新版本后出现）'; return; }
      info.innerHTML = '';
      const summary = document.createElement('div');
      summary.textContent = `Cache Storage 共 ${names.length} 个缓存、${all.length} 个条目：`;
      info.appendChild(summary);
      for (const e of all) {
        const span = document.createElement('span');
        span.className = 'cache-url';
        span.textContent = `[${e.cache}] ${e.url}`;
        info.appendChild(span);
      }
    } catch (err) {
      info.textContent = '读取缓存失败: ' + err.message;
    }
  }

  $('btn-clear-cache').addEventListener('click', async () => {
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
      localStorage.removeItem(DISMISS_KEY);
      log('已注销 SW 并清空 Cache Storage，1 秒后重载（备注保留）…', 'ok');
      setTimeout(() => location.reload(), 800);
    } catch (err) {
      alert('清理失败: ' + err.message);
    }
  });

  /* ---------------- SW 注册 ---------------- */
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/station/sw.js').then((reg) => {
      log('Service Worker 已注册，作用域 ' + (reg.scope || '/station/'));
      if (navigator.serviceWorker.controller) { state.swController = true; }
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        state.swController = true;
        log('Service Worker 已接管本页', 'ok');
        refreshCachePanel();
      });
    }).catch((err) => log('SW 注册失败: ' + err.message, 'warn'));
  } else {
    log('浏览器不支持 Service Worker（缓存证据将只剩 HTTP 磁盘缓存）', 'warn');
  }

  /* ---------------- 启动 ---------------- */
  $('build-version').textContent = BUILD.version;
  $('build-id').textContent = `${BUILD.buildId} · ${BUILD.spec}`;
  $('foot-build').textContent = 'build ' + BUILD.buildId;
  document.title = `霜桥气象站 · 风向名词说明（${BUILD.version}）`;
  setNetDot();
  renderPublishBar();
  refreshCachePanel();
  pollRelease();
  setInterval(pollRelease, 4000);

  const entered = new URLSearchParams(location.search).get('entered');
  if (entered) log(`已进入 ${BUILD.version}（导航参数 entered=${entered}）；备注键不带版本号，已从本机恢复`, 'ok');
  if (state.wind.status === 'idle') log(`本页构建 ${BUILD.buildId}；名词包将按需从 ${TERMS_URL} 加载`);
})();
