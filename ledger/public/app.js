const DATA = await fetch('./ledger-data.json').then((r) => r.json());

const state = {
  variant: 'fixed',
  entryId: 'guides',
  pathId: 'guides-atlas',
  view: 'ledger',
};

const PATHS_BY_ENTRY = {
  home: ['home-load', 'home-detail'],
  materials: ['materials-load'],
  guides: ['guides-load', 'guides-atlas'],
};
const DEFAULT_PATH_BY_ENTRY = {
  home: 'home-detail',
  materials: 'materials-load',
  guides: 'guides-atlas',
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function fmtBytes(v) {
  if (!Number.isFinite(v) || v <= 0) return '0 B';
  if (v < 1024) return `${v} B`;
  if (v < 1048576) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / 1048576).toFixed(2)} MB`;
}
function fmtInt(v) { return new Intl.NumberFormat('zh-CN').format(v); }
function pct(part, total) { return total ? `${Math.round((part / total) * 100)}%` : '0%'; }
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function modulesShort(ids) {
  return ids.filter((id) => !id.startsWith('\0') && !id.startsWith('node_modules/')).map((id) => id.replace(/^src\//, ''));
}

const KIND_TONE = { entry: 'info', shared: 'muted', async: 'ok', css: 'warn', unmapped: 'danger' };

function variantById(id) { return DATA.variants.find((v) => v.id === id); }
function captureBy(variantId, pathId) {
  return DATA.captures.find((c) => c.variantId === variantId && c.pathId === pathId);
}

function ensureValidState() {
  const paths = PATHS_BY_ENTRY[state.entryId] || [];
  if (!paths.includes(state.pathId)) state.pathId = DEFAULT_PATH_BY_ENTRY[state.entryId];
}

/* ---------- 头部 ---------- */
function renderHeader() {
  const nav = $('#tabs');
  for (const tab of [
    { id: 'ledger', label: '访问账本' },
    { id: 'compare', label: '产物比较' },
    { id: 'evidence', label: '请求证据' },
  ]) {
    const b = document.createElement('button');
    b.className = `tab${state.view === tab.id ? ' active' : ''}`;
    b.textContent = tab.label;
    b.onclick = () => { state.view = tab.id; renderAll(); };
    nav.append(b);
  }
  $('#meta-chrome').textContent = DATA.chrome || '—';
  $('#meta-generated').textContent = new Date(DATA.generatedAt).toLocaleString('zh-CN');
}

/* ---------- 选择器 ---------- */
function renderControls() {
  const host = $('#controls');
  host.replaceChildren();

  const variantGroup = document.createElement('div');
  variantGroup.className = 'seg';
  for (const v of DATA.variants) {
    const b = document.createElement('button');
    b.className = `seg-btn${state.variant === v.id ? ' on' : ''}`;
    b.innerHTML = `<strong>${esc(v.label)}</strong><span>${esc(v.note)}</span>`;
    b.onclick = () => { state.variant = v.id; renderAll(); };
    variantGroup.append(b);
  }

  const entryGroup = document.createElement('div');
  entryGroup.className = 'entry-list';
  for (const entry of DATA.entries) {
    const paths = PATHS_BY_ENTRY[entry.id] || [];
    const anyBroken = paths.some((id) => captureBy(state.variant, id)?.finalState.state === 'broken');
    const b = document.createElement('button');
    b.className = `entry-btn${state.entryId === entry.id ? ' on' : ''}${anyBroken ? ' has-broken' : ''}`;
    b.innerHTML = `<span class="entry-label">${esc(entry.label)}</span><span class="entry-html mono">${esc(entry.html)}</span>`;
    b.onclick = () => {
      state.entryId = entry.id;
      state.pathId = DEFAULT_PATH_BY_ENTRY[entry.id];
      renderAll();
    };
    entryGroup.append(b);
  }

  const pathGroup = document.createElement('div');
  pathGroup.className = 'path-list';
  const visiblePaths = DATA.paths.filter((p) => (PATHS_BY_ENTRY[state.entryId] || []).includes(p.id));
  for (const p of visiblePaths) {
    const c = captureBy(state.variant, p.id);
    const b = document.createElement('button');
    const broken = c && c.finalState.state === 'broken';
    b.className = `path-btn${state.pathId === p.id ? ' on' : ''}${broken ? ' broken' : ''}`;
    b.innerHTML = `<span class="path-label">${esc(p.label)}</span><span class="path-meta">${c ? `${c.totals.deduped} 个包 · ${fmtBytes(c.totals.transferTotal)}` : ''}${broken ? ' · 出错' : ''}</span>`;
    b.onclick = () => { state.pathId = p.id; renderAll(); };
    pathGroup.append(b);
  }

  host.append(
    fieldset('构建产物', variantGroup),
    fieldset('入口', entryGroup),
    fieldset('访问路径', pathGroup),
  );
}

function fieldset(legend, node) {
  const fs = document.createElement('fieldset');
  fs.className = 'fs';
  fs.innerHTML = `<legend>${esc(legend)}</legend>`;
  fs.append(node);
  return fs;
}

/* ---------- 主账本 ---------- */
function renderLedger() {
  const cap = captureBy(state.variant, state.pathId);
  const v = variantById(state.variant);
  if (!cap) return fallback('该组合没有捕获记录');

  const host = $('#main');
  host.replaceChildren();

  // 概要
  const dedupe = cap.dedupe;
  const entry = DATA.entries.find((e) => e.id === cap.entryId);
  const clickStep = cap.steps.find((s) => s.type === 'click');
  const stageLoad = cap.stages.load || { bytes: 0, count: 0, expanded: 0 };
  const stageClick = cap.stages['after-click'] || { bytes: 0, count: 0, expanded: 0 };

  const hero = document.createElement('section');
  hero.className = 'hero';
  hero.innerHTML = `
    <div class="hero-top">
      <div>
        <p class="kicker">${esc(v.label)} · ${esc(entry.label)} → ${esc(cap.pathLabel)}</p>
        <h2>${esc(cap.pathLabel)}</h2>
        <p class="sub">捕获于 ${escapeDateTime(cap.capturedAt)}，${cap.totals.requests} 条请求，去重后 ${cap.totals.deduped} 个包；只有确实下载的才计入传输成本。参考值：若按引用处重复计费会记 ${fmtBytes(cap.totals.naiveTransfer)}，本账本只记 ${fmtBytes(cap.totals.transferTotal)}。</p>
      </div>
      <div class="hero-figures">
        <div class="fig"><span class="fig-label">传输成本</span><span class="fig-value">${fmtBytes(cap.totals.transferTotal)}</span><span class="fig-note">去重 · 每包一次</span></div>
        <div class="fig"><span class="fig-label">展开后代码</span><span class="fig-value">${fmtBytes(cap.totals.expandedTotal)}</span><span class="fig-note">源码原始字节合计</span></div>
        <div class="fig"><span class="fig-label">磁盘上的产物</span><span class="fig-value">${fmtBytes(cap.totals.onDiskBytes)}</span><span class="fig-note">整个站点 dist 目录</span></div>
      </div>
    </div>
    <div class="status-strip">
      <span class="status ${cap.finalState.state === 'ready' ? 'ok' : 'danger'}">${cap.finalState.state === 'ready' ? '页面正常' : '页面出错'}</span>
      ${cap.finalState.error ? `<span class="status-err">${esc(cap.finalState.error)}</span>` : ''}
      ${clickStep ? `<span class="muted">点击发生在第 ${clickStep.atMs} ms，点击前后拆开计费</span>` : '<span class="muted">本条路径不含点击</span>'}
    </div>
  `;
  host.append(hero);

  // 阶段条：点击前/后
  host.append(renderStages(cap));

  // 依赖依据 + 磁盘/下载
  host.append(renderRows(cap));

  // 构建报表说的“共用”
  host.append(renderShared(cap, v));

  // 同名模块分组
  host.append(renderSameName(cap));

  // 尺寸展开
  host.append(renderBreakdown(cap));

  // 未映射
  if (cap.unknown.length) host.append(renderUnknown(cap));
}

function escapeDateTime(iso) {
  const d = new Date(iso);
  return d.toLocaleString('zh-CN', { hour12: false });
}

function renderStages(cap) {
  const wrap = document.createElement('section');
  wrap.className = 'card';
  const stages = [
    { key: 'load', label: '打开页面时下载', tone: 'load' },
    { key: 'after-click', label: '点击之后下载', tone: 'click' },
  ].filter((s) => cap.stages[s.key]);
  if (!cap.stages['after-click']) {
    wrap.innerHTML = `<h3>传输成本按阶段拆分</h3><p class="hint">这条路径没有点击，全部成本属于页面加载。</p>`;
  } else {
    wrap.innerHTML = `<h3>传输成本按阶段拆分</h3><p class="hint">同一条访问里，点击前与点击后分开计；每段只算确实发生的请求。</p>`;
  }
  const bar = document.createElement('div');
  bar.className = 'stage-bar';
  const total = cap.totals.transferTotal || 1;
  for (const s of stages) {
    const st = cap.stages[s.key];
    const seg = document.createElement('div');
    seg.className = `stage-seg ${s.tone}`;
    seg.style.width = `${Math.max((st.bytes / total) * 100, st.bytes ? 1.2 : 0)}%`;
    seg.title = `${s.label}：${fmtBytes(st.bytes)} / ${st.count} 个包`;
    bar.append(seg);
  }
  const legend = document.createElement('div');
  legend.className = 'stage-legend';
  for (const s of stages) {
    const st = cap.stages[s.key];
    legend.append(tag(`${s.label}`, `dot ${s.tone}`, `${fmtBytes(st.bytes)} · ${pct(st.bytes, total)} · ${st.count} 个包`));
  }
  wrap.append(bar, legend);
  return wrap;
}

function tag(label, dotClass, value) {
  const el = document.createElement('span');
  el.className = 'legend-item';
  el.innerHTML = `<span class="${dotClass}"></span><span>${esc(label)}</span><strong>${esc(value)}</strong>`;
  return el;
}

function renderRows(cap) {
  const wrap = document.createElement('section');
  wrap.className = 'card';
  const total = cap.totals.transferTotal || 1;

  const head = `
    <div class="card-head">
      <div>
        <h3>从入口到目标资源</h3>
        <p class="hint">第三列是依赖依据：静态共用包沿 import 链回溯到入口；按需包标出点击触发点。第四列区分磁盘上有、还是这次确实下载。「N 处引用」= 页面 HTML 与本次已加载包中指向它的 import 处数，浏览器只请求一次。</p>
      </div>
      <div class="filters">
        <label><input type="checkbox" id="only-downloaded" checked> 只看本次下载</label>
      </div>
    </div>`;
  wrap.innerHTML = head;

  const table = document.createElement('div');
  table.className = 'row-table';
  table.innerHTML = `
    <div class="row-head">
      <span>资源</span><span>类型</span><span>依赖依据</span><span>磁盘 / 下载</span><span class="r">传输（gzip）</span><span class="r">展开（未压缩）</span>
    </div>`;

  const list = document.createElement('div');
  list.className = 'row-body';
  const build = (filterDownloaded) => {
    list.replaceChildren();
    const rows = cap.dedupe.filter((r) => (filterDownloaded ? r.transferBytes > 0 : true));
    for (const row of rows) list.append(renderRow(row, total));
    if (!filterDownloaded) {
      for (const item of cap.inventory.filter((i) => !i.downloaded)) {
        list.append(renderInventoryGhost(item, total));
      }
    }
    if (!list.children.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = '没有符合筛选的资源。';
      list.append(empty);
    }
  };
  build(true);
  table.append(list);
  wrap.append(table);

  $('#only-downloaded', wrap).addEventListener('change', (e) => build(e.target.checked));

  const toggle = document.createElement('details');
  toggle.className = 'more';
  const notDownloaded = cap.inventory.filter((i) => !i.downloaded);
  toggle.innerHTML = `<summary>磁盘上还有 ${notDownloaded.length} 个包本次没有下载（勾掉“只看本次下载”可在下表看到它们）</summary>`;
  const inner = document.createElement('div');
  inner.className = 'not-downloaded';
  for (const item of notDownloaded) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.title = item.modules.map((m) => m.id).join('\n');
    chip.innerHTML = `<span class="chip-kind ${KIND_TONE[item.kind] || 'muted'}">${esc(item.kindLabel)}</span> ${esc(item.file.split('/').pop())} <span class="muted">${fmtBytes(item.onDiskBytes)}</span>`;
    inner.append(chip);
  }
  toggle.append(inner);
  wrap.append(toggle);

  return wrap;
}

function renderInventoryGhost(item, total) {
  const el = document.createElement('div');
  el.className = 'row ghost';
  el.innerHTML = `
    <div class="cell res">
      <span class="file">${esc(item.file.split('/').pop())}</span>
      <span class="path mono">${esc('/' + item.file)}</span>
    </div>
    <div class="cell"><span class="badge ${KIND_TONE[item.kind] || 'muted'}">${esc(item.kindLabel)}</span></div>
    <div class="cell chain"><span class="muted">本段访问未取，构建产物里存在；入口触达时才按需下载。</span></div>
    <div class="cell disk">
      <span class="badge dl-no">仅磁盘</span>
      <span class="mono muted">${fmtBytes(item.onDiskBytes)}</span>
    </div>
    <div class="cell r"><span class="mono muted">—</span><span class="meter"><i style="width:0"></i></span></div>
    <div class="cell r"><span class="mono muted">${item.expandedBytes ? fmtBytes(item.expandedBytes) : '—'}</span></div>
  `;
  return el;
}

function renderRow(row, total) {
  const el = document.createElement('div');
  el.className = `row${row.transferBytes ? '' : ' ghost'}${row.failed ? ' failed' : ''}`;
  const chain = row.chain;
  const chainHtml = chain ? chainText(chain) : (row.isDoc ? '<span class="muted">文档本身</span>' : '<span class="muted">本次未见依赖边</span>');
  const downloadTone = row.transferBytes > 0 ? 'dl-yes' : 'dl-no';
  el.innerHTML = `
    <div class="cell res">
      <span class="file">${esc(row.path.split('/').pop())}</span>
      <span class="path mono">${esc(row.path)}</span>
    </div>
    <div class="cell"><span class="badge ${KIND_TONE[row.kind] || 'muted'}">${esc(row.kindLabel)}</span>${row.references > 1 ? `<span class="refs" title="本段访问中被引用的处数">${row.references} 处引用 · 1 次请求</span>` : ''}</div>
    <div class="cell chain">${chainHtml}</div>
    <div class="cell disk">
      <span class="badge ${downloadTone}">${row.transferBytes > 0 ? '已下载' : '仅磁盘'}</span>
      <span class="mono muted">${fmtBytes(row.onDiskBytes ?? row.size ?? 0)}</span>
    </div>
    <div class="cell r">
      <span class="mono">${row.transferBytes > 0 ? fmtBytes(row.transferBytes) : '—'}</span>
      <span class="meter"><i style="width:${Math.min(100, ((row.transferBytes || 0) / total) * 100)}%"></i></span>
    </div>
    <div class="cell r"><span class="mono muted">${row.expandedBytes ? fmtBytes(row.expandedBytes) : '—'}</span></div>
  `;
  return el;
}

function chainText(chain) {
  if (!chain.hops) return '';
  const parts = chain.hops.map((h, i) => {
    const label = h.kind === 'source'
      ? `<span class="src" title="${esc(h.label)}">${esc(h.label)}</span>`
      : `<span class="hop" title="${esc(h.node || '')}">${esc(h.label)}</span>`;
    const via = h.via && i > 0 ? `<span class="via">${esc(h.via)}</span>` : '';
    return `${label}${via}`;
  });
  const kindTag = chain.kind === 'dynamic'
    ? `<span class="badge ok">按需</span>`
    : chain.kind === 'entry'
      ? `<span class="badge info">入口</span>`
      : `<span class="badge muted">静态</span>`;
  const trigger = chain.trigger
    ? `<div class="chain-note"><span class="trig">${esc(chain.trigger.label)}</span> · ${esc(chain.trigger.step)}</div>`
    : '';
  return `<div class="chain-line">${kindTag} ${parts.join('<span class="arrow">→</span>')}</div>${trigger}`;
}

function shortName(file) {
  if (!file) return '—';
  const name = file.split('/').pop();
  return name.replace(/-[A-Za-z0-9_-]{6,}\.js$/, '.js');
}

function renderShared(cap, variant) {
  const groups = DATA.sharedAnalysis.filter((g) => g.variantId === variant.id);
  if (!groups.length) return null;
  const wrap = document.createElement('section');
  wrap.className = 'card';
  wrap.innerHTML = `<h3>构建报表说的“共用”</h3><p class="hint">被多个入口包静态引用的包；账本按本段访问核实它是否真的被取。同一段访问只计一次传输，展开大小单独列。</p>`;
  for (const g of groups) {
    const localHit = g.hits.includes(cap.pathId);
    const row = document.createElement('div');
    row.className = `shared-row${localHit ? ' hit' : ''}`;
    row.innerHTML = `
      <span class="mono file">${esc(shortName(g.file))}</span>
      <span class="badge muted">${esc(g.kindLabel)}</span>
      <span class="muted">被 ${g.entries.length} 个入口引用：${g.entries.map((e) => esc(e.html)).join('、')}</span>
      <span class="muted">本段访问 ${localHit ? '<strong class="hit-mark">确实取了</strong>' : '没有取'}</span>
      <span class="mono muted">磁盘 ${fmtBytes(g.size)} · 展开 ${fmtBytes(g.expandedBytes)}</span>
      <span class="muted">${g.hits.length} / ${DATA.paths.length} 条样本路径命中</span>`;
    wrap.append(row);
  }
  return wrap;
}

function renderSameName(cap) {
  const wrap = document.createElement('section');
  wrap.className = 'card';
  const groups = DATA.sameName.filter((g) => g.entries.some((e) => cap.dedupe.some((r) => r.path.includes(e.chunk))));
  if (!groups.length) return null;
  wrap.innerHTML = `<h3>同名模块被打进不同入口</h3><p class="hint">这些文件在源码里同名，但分别落在不同入口包中；内容不一致时，说明它们不是同一份代码，浏览器要各下载一次。</p>`;
  for (const g of DATA.sameName) {
    const block = document.createElement('div');
    block.className = 'same-name';
    block.innerHTML = `<div class="sn-head"><span class="mono">${esc(g.basename)}</span><span class="badge ${g.identical ? 'muted' : 'warn'}">${g.identical ? '各入口内容相同' : '各入口内容不同'}</span><span class="muted">${g.entries.length} 个入口各存一份</span></div>`;
    const rows = document.createElement('div');
    rows.className = 'sn-rows';
    for (const e of g.entries) {
      const hit = cap.inventory.find((i) => i.file === e.chunk);
      const r = document.createElement('div');
      r.className = `sn-row${hit && hit.downloaded ? ' hit' : ''}`;
      r.innerHTML = `<span class="mono srcpath">${esc(e.id)}</span>
        <span class="muted">进入</span><span class="hop">${esc(shortName(e.chunk))}</span>
        <span class="badge ${KIND_TONE[e.kind] || 'muted'}">${e.kind === 'entry' ? '入口包' : e.kind === 'shared' ? '共用包' : '按需包'}</span>
        <span class="mono muted">${fmtBytes(e.bytes)} · ${e.sha256 ? e.sha256.slice(0, 8) : '—'}</span>
        ${hit && hit.downloaded ? '<span class="badge ok">本次已下载</span>' : '<span class="badge muted">本次未下载</span>'}`;
      rows.append(r);
    }
    block.append(rows);
    wrap.append(block);
  }
  return wrap;
}

function renderBreakdown(cap) {
  const wrap = document.createElement('section');
  wrap.className = 'card';
  wrap.innerHTML = `<h3>包的构成与展开后大小</h3><p class="hint">点击条目标签看模块明细；传输大小取本轮服务器声明的 gzip 长度（与 Chrome 记录一致），展开后是源码未压缩字节。</p>`;
  const list = document.createElement('div');
  list.className = 'bd-list';
  const sorted = [...cap.dedupe].sort((a, b) => (b.transferBytes || 0) - (a.transferBytes || 0));
  const max = Math.max(...sorted.map((r) => r.transferBytes || 0), 1);
  for (const row of sorted) {
    if (!row.transferBytes) continue;
    const comps = cap.components.filter((c) => c.chunk === row.path);
    const note = row.moduleCount === 0 ? '<span class="muted">样式表，无 JS 模块</span>' : '';
    const el = document.createElement('details');
    el.className = 'bd';
    el.innerHTML = `
      <summary>
        <span class="bd-name mono">${esc(row.path.replace('/assets/', ''))}</span>
        <span class="bd-bar"><i style="width:${(row.transferBytes / max) * 100}%"></i></span>
        <span class="bd-num mono">${fmtBytes(row.transferBytes)}</span>
        <span class="bd-num mono muted">展开 ${fmtBytes(row.expandedBytes)}</span>
        <span class="bd-num mono muted">${row.moduleCount} 个模块</span>
      </summary>`;
    const body = document.createElement('div');
    body.className = 'bd-body';
    for (const c of comps) {
      const line = document.createElement('div');
      line.className = 'bd-line';
      line.innerHTML = `<span class="bd-mod mono">${esc(c.id)}</span><span class="bd-modnum mono muted">源码 ${fmtBytes(c.originalBytes)} · 产物 ${fmtBytes(c.renderedBytes)}</span>`;
      body.append(line);
    }
    el.append(body);
    list.append(el);
  }
  wrap.append(list);
  return wrap;
}

function renderUnknown(cap) {
  const wrap = document.createElement('section');
  wrap.className = 'card';
  wrap.innerHTML = `<h3>不在构建产物里的请求</h3><p class="hint">HTML 文档与外部资源单独列出，不参与包成本。</p>`;
  const ul = document.createElement('ul');
  ul.className = 'plain';
  for (const u of cap.unknown) {
    const li = document.createElement('li');
    li.className = 'mono';
    li.textContent = `${u.path} · ${u.status ?? '失败'} · ${fmtBytes(u.bytes)}`;
    ul.append(li);
  }
  wrap.append(ul);
  return wrap;
}

function fallback(msg) {
  const host = $('#main');
  host.innerHTML = `<div class="card empty">${esc(msg)}</div>`;
}

/* ---------- 比较 ---------- */
function renderCompare() {
  const host = $('#main');
  host.replaceChildren();
  const c = DATA.compare;
  const hero = document.createElement('section');
  hero.className = 'hero';
  hero.innerHTML = `
    <div class="hero-top">
      <div>
        <p class="kicker">坏构建 → 修好构建</p>
        <h2>两次产物比较</h2>
        <p class="sub">先按“模块集合 + 代码哈希”认内容，文件名只是外壳；改名不算新增。新增依赖单独列出，并标出触发它的入口或点击。</p>
      </div>
      <div class="hero-figures">
        <div class="fig"><span class="fig-label">新增的包</span><span class="fig-value">${c.summary.added}</span><span class="fig-note">修好构建才有</span></div>
        <div class="fig"><span class="fig-label">改名后仍是同一组</span><span class="fig-value">${c.summary.renamed}</span><span class="fig-note">内容未变或仅依赖改名</span></div>
        <div class="fig"><span class="fig-label">真正新增的依赖</span><span class="fig-value">${c.addedModules.length}</span><span class="fig-note">模块级</span></div>
      </div>
    </div>`;
  host.append(hero);

  // 源码改名
  if (c.sourceRenamed.length) {
    const card = document.createElement('section');
    card.className = 'card';
    card.innerHTML = `<h3>源码改名</h3><p class="hint">路径变了但内容哈希一致，比较时按同一份源码处理，不计入新增。</p>`;
    for (const r of c.sourceRenamed) {
      const row = document.createElement('div');
      row.className = 'rename-row';
      row.innerHTML = `<span class="mono">${esc(r.beforePath)}</span><span class="arrow">→</span><span class="mono">${esc(r.afterPath)}</span><span class="badge ok">同内容</span>`;
      card.append(row);
    }
    host.append(card);
  }

  const card = document.createElement('section');
  card.className = 'card';
  card.innerHTML = `<h3>包级对照</h3><p class="hint">状态按内容身份判定：同 / 改名 / 新增 / 移除。点击展开看它包含哪些模块。</p>`;
  const list = document.createElement('div');
  list.className = 'cmp-list';
  for (const item of c.items) {
    const el = document.createElement('div');
    el.className = `cmp ${item.status}`;
    el.innerHTML = `
      <span class="cmp-status ${item.status}">${statusLabel(item.status)}</span>
      <span class="cmp-files">
        ${item.beforeFile ? `<span class="mono muted">${esc(item.beforeFile.replace('/assets/', ''))}</span>` : '<span class="muted">—</span>'}
        <span class="arrow">→</span>
        ${item.afterFile ? `<span class="mono">${esc(item.afterFile.replace('/assets/', ''))}</span>` : '<span class="muted">—</span>'}
      </span>
      <span class="badge ${KIND_TONE[item.kind] || 'muted'}">${kindLabel(item.kind)}</span>
      <span class="cmp-note muted">${esc(item.note || '')}</span>
      <span class="cmp-size mono muted">${item.sizeBefore ? `${fmtBytes(item.sizeBefore)} → ` : ''}${item.size ? fmtBytes(item.size) : ''}</span>
      <details class="cmp-mods"><summary>${item.modules.length} 个模块</summary><div class="mods">${item.modules.map((m) => `<div class="mono">${esc(m)}</div>`).join('')}</div></details>
    `;
    list.append(el);
  }
  card.append(list);
  host.append(card);

  const added = document.createElement('section');
  added.className = 'card';
  added.innerHTML = `<h3>真正新增的依赖</h3><p class="hint">模块级新增，排除源码改名；同时给出触发入口，方便对照访问账本。</p>`;
  if (!c.addedModules.length) added.innerHTML += '<p class="empty">没有新增依赖。</p>';
  for (const m of c.addedModules) {
    const row = document.createElement('div');
    row.className = 'add-row';
    row.innerHTML = `
      <span class="mono">${esc(m.id)}</span>
      <span class="badge ${KIND_TONE[m.kind] || 'muted'}">${esc(m.kindLabel)}</span>
      <span class="mono muted">${esc(m.chunk.replace('/assets/', ''))}</span>
      ${m.trigger ? `<span class="badge info">${esc(m.trigger.label)}</span><span class="mono muted">${esc(m.trigger.file?.path || '')}:${m.trigger.file?.line ?? ''}</span>` : '<span class="muted">由入口加载</span>'}
    `;
    added.append(row);
  }
  host.append(added);

}

function statusLabel(s) {
  return { same: '同', renamed: '改名', added: '新增', removed: '移除' }[s] || s;
}
function kindLabel(k) {
  return { entry: '入口包', shared: '静态共用包', async: '按需包', css: '样式包' }[k] || k;
}

/* ---------- 证据 ---------- */
function renderEvidence() {
  const host = $('#main');
  host.replaceChildren();

  // 首页结果与点开图解后的结果各看一侧
  const pair = [
    { pathId: 'home-load', title: '首页结果', note: '打开首页、不点任何按钮' },
    { pathId: 'guides-atlas', title: '点开图解后的结果', note: '打开巡检图解并点开图集' },
  ];
  const nav = document.createElement('section');
  nav.className = 'card evidence-nav';
  nav.innerHTML = `<h3>两段证据分开看</h3><p class="hint">同一构建下，首页与点开图解的结果各自有独立的请求序列和页面状态。点下面切换到对应的一段。</p>`;
  const grid = document.createElement('div');
  grid.className = 'ev-pair';
  for (const item of pair) {
    const c = captureBy(state.variant, item.pathId);
    const b = document.createElement('button');
    b.className = `ev-card${state.pathId === item.pathId ? ' on' : ''}${c && c.finalState.state === 'broken' ? ' broken' : ''}`;
    b.innerHTML = `<span class="ev-title">${esc(item.title)}</span><span class="ev-note">${esc(item.note)}</span>
      <span class="ev-stats"><span class="status ${c && c.finalState.state === 'broken' ? 'danger' : 'ok'}">${c && c.finalState.state === 'broken' ? '出错' : '正常'}</span><span class="muted">${c ? c.totals.requests : 0} 条请求 · ${c ? fmtBytes(c.totals.transferTotal) : '—'}</span></span>`;
    b.onclick = () => { state.pathId = item.pathId; renderAll(); };
    grid.append(b);
  }
  nav.append(grid);
  host.append(nav);

  const cap = captureBy(state.variant, state.pathId);
  if (!cap) return fallback('该组合没有捕获记录');

  const card = document.createElement('section');
  card.className = 'card';
  const broken = cap.finalState.state === 'broken';
  const screenshotFile = `${cap.captureId}.jpg`;
  card.innerHTML = `
    <h3>Chrome 请求证据 · ${esc(cap.pathLabel)}</h3>
    <p class="hint">来源：Chrome ${esc(cap.chrome || DATA.chrome || '')}，CDP Network/Page 事件，静态服务器 ${esc(DATA.origin)}。可整段重放：<code>node tools/build-scenarios.mjs</code> → <code>node tools/capture.mjs</code> → <code>node ledger/analyze.mjs</code>。</p>
    <div class="ev-summary">
      <span class="status ${broken ? 'danger' : 'ok'}">${broken ? '本次以错误结束' : '页面正常'}</span>
      ${cap.exceptions.length ? `<span class="status danger">${cap.exceptions.length} 个页内异常</span>` : ''}
      <span class="muted">${cap.totals.requests} 条请求</span>
      <span class="muted">包传输 ${fmtBytes(cap.totals.transferTotal)}</span>
    </div>
    <div class="ev-shot"><img src="../captures/${esc(screenshotFile)}" alt="${esc(cap.pathLabel)} 的页面截图" loading="lazy"></div>`;
  if (cap.finalState.error) {
    const p = document.createElement('div');
    p.className = 'err-box';
    p.innerHTML = `<strong>页面状态：</strong>${esc(cap.finalState.error)}`;
    card.append(p);
  }
  for (const ex of cap.exceptions) {
    const p = document.createElement('div');
    p.className = 'err-box mono';
    p.textContent = `${ex.atMs}ms · ${ex.description.split('\n')[0]}`;
    card.append(p);
  }

  const timeline = document.createElement('div');
  timeline.className = 'timeline';
  const maxMs = Math.max(...cap.replay.map((r) => r.endMs || r.atMs || 0), 1);
  const clickStep = cap.steps.find((s) => s.type === 'click');
  let dividerPlaced = false;
  for (const r of cap.replay) {
    if (clickStep && !dividerPlaced && r.atMs !== null && r.atMs >= clickStep.atMs) {
      const divider = document.createElement('div');
      divider.className = 'tl-divider';
      divider.innerHTML = `<span>点击「${esc(clickStep.selector)}」 · ${clickStep.atMs} ms</span>`;
      timeline.append(divider);
      dividerPlaced = true;
    }
    const after = clickStep && r.atMs !== null && r.atMs >= clickStep.atMs;
    const el = document.createElement('div');
    el.className = `tl-row${after ? ' after' : ''}${r.status && r.status >= 400 ? ' bad' : ''}`;
    const left = ((r.atMs || 0) / maxMs) * 100;
    const width = Math.max(((r.endMs || r.atMs || 0) - (r.atMs || 0)) / maxMs * 100, 0.6);
    el.innerHTML = `
      <span class="tl-name mono" title="${esc(r.url)}">${esc(r.path)}</span>
      <span class="tl-track"><i style="left:${left}%;width:${width}%"></i></span>
      <span class="mono muted tl-time">${r.atMs ?? '—'} ms</span>
      <span class="badge ${r.status && r.status < 400 ? 'ok' : 'danger'}">${r.status ?? '失败'}</span>
      <span class="tl-init muted">${esc(initiatorText(r))}</span>
      <span class="mono muted tl-size">${fmtBytes(r.encodedBytes)}</span>`;
    timeline.append(el);
  }
  card.append(timeline);
  host.append(card);

  // 证据 JSON 下载
  const dl = document.createElement('section');
  dl.className = 'card';
  dl.innerHTML = `<h3>导出</h3><p class="hint">这段证据已随仓库保存为 captures/${esc(cap.captureId)}.json；下面是同内容的 HAR 兼容片段。</p>`;
  const har = toHar(cap);
  const pre = document.createElement('pre');
  pre.className = 'json';
  pre.textContent = JSON.stringify(har, null, 2);
  dl.append(pre);
  host.append(dl);
}

function initiatorText(r) {
  if (r.resourceType === 'Document') return '导航';
  if (r.initiator === 'parser') return `HTML 解析器 · ${r.initiatorUrl || ''}`;
  if (r.initiator === 'script') return '模块脚本';
  return r.initiator || 'other';
}

function toHar(cap) {
  return {
    log: {
      version: '1.2',
      creator: { name: 'ledger-capture', version: '1.0' },
      entries: cap.replay.map((r) => ({
        startedDateTime: r.startedWall ? new Date(r.startedWall * 1000).toISOString() : null,
        time: r.endMs != null && r.atMs != null ? r.endMs - r.atMs : -1,
        request: { method: r.method, url: r.url },
        response: { status: r.status, content: { mimeType: r.mimeType, size: r.bodyBytes ?? 0 } },
        _resourceType: r.resourceType,
        _initiator: { type: r.initiator, url: r.initiatorUrl || undefined, lineNumber: r.initiatorLine ?? undefined },
        _transferSize: r.encodedBytes,
        _error: r.error || undefined,
      })),
    },
  };
}

/* ---------- 组装 ---------- */
function renderAll() {
  ensureValidState();
  renderControls();
  $$('#tabs .tab').forEach((b, i) => {
    b.classList.toggle('active', ['ledger', 'compare', 'evidence'][i] === state.view);
  });
  if (state.view === 'ledger') renderLedger();
  else if (state.view === 'compare') renderCompare();
  else renderEvidence();
}

renderHeader();
renderAll();
