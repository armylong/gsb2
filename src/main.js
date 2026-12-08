import './styles.css';
import { CATALOG } from './data/catalog.js';
import { filterSymbols } from './js/search.js';
import { getRoute, navigate, replaceQuery, subscribe } from './js/router.js';
import { loadExplanations } from './js/explanations.js';

const app = document.querySelector('#app');
const state = {
  term: '',
  explanationOpen: {}, // id -> boolean
  explanationData: null,
  explanationStatus: 'idle', // idle | loading | ready | error
  explanationError: '',
};

function esc(value) {
  return String(value).replace(
    /[&<>"']/g,
    (ch) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])
  );
}

function hrefFor(symbol, explain = false) {
  const base = `/symbol/${symbol.id}`;
  const suffix = explain ? '?explain=1' : '';
  return getRoute().mode === 'hash' ? `#${base}${suffix}` : `${base}${suffix}`;
}

function shell(inner) {
  return `
    <header class="topbar">
      <a class="brand" href="${getRoute().mode === 'hash' ? '#/' : '/'}" data-nav="/">
        <span class="brand-mark" aria-hidden="true">!</span>
        课堂虚构标记速查
      </a>
      <p class="brand-note">所有符号均为虚构教学道具，不对应任何现实危险品标识</p>
    </header>
    <main id="view">${inner}</main>
    <footer class="footer">
      发布检查小样 · 解释索引仅在打开详情时按需加载 · 数据为确定性生成
    </footer>`;
}

function renderHome() {
  const results = filterSymbols(CATALOG, state.term);
  const cards = results
    .map(
      (item) => `
      <li class="card">
        <a class="card-link" href="${hrefFor(item)}" data-nav="/symbol/${item.id}"
           aria-label="查看 ${esc(item.title)} 的详情">
          <span class="glyph" style="--glyph-color:${esc(item.color)}" aria-hidden="true">${esc(item.glyph)}</span>
          <span class="card-body">
            <span class="card-title">${esc(item.title)} <code>${esc(item.code)}</code></span>
            <span class="card-legend">${esc(item.legend)}</span>
          </span>
        </a>
      </li>`
    )
    .join('');

  return `
    <section class="home" aria-labelledby="search-heading">
      <h1 id="search-heading">搜索虚构课堂符号</h1>
      <form id="search-form" role="search">
        <label class="search-label" for="search-input">按标题或图例搜索（也支持代码、关键词）</label>
        <div class="search-row">
          <input
            id="search-input"
            type="search"
            value="${esc(state.term)}"
            placeholder="例如：粉笔、涟漪、CK-B"
            autocomplete="off"
            aria-describedby="result-count"
          />
          <button type="submit">搜索</button>
        </div>
      </form>
      <p id="result-count" role="status">命中 ${results.length} / ${CATALOG.length} 个符号</p>
      <ul class="card-grid" aria-label="符号列表">
        ${cards || '<li class="empty">没有匹配的虚构符号，换个关键词试试。</li>'}
      </ul>
    </section>`;
}

function explanationPanel(symbol) {
  const open = state.explanationOpen[symbol.id];
  if (!open) {
    return `
      <div class="explain-closed">
        <p>解释索引是独立的按需资源，尚未加载。</p>
        <button type="button" data-action="open-explain" data-id="${esc(symbol.id)}">
          打开解释（首次会触发按需加载）
        </button>
      </div>`;
  }
  if (state.explanationStatus === 'loading') {
    return '<p class="explain-state" role="status" aria-live="polite">解释索引加载中…（这是本页面唯一的按需大资源）</p>';
  }
  if (state.explanationStatus === 'error') {
    return `
      <div class="explain-state">
        <p role="alert">加载失败：${esc(state.explanationError)}</p>
        <button type="button" data-action="retry-explain" data-id="${esc(symbol.id)}">重试</button>
      </div>`;
  }
  const record = state.explanationData?.records?.find((r) => r.id === symbol.id);
  if (!record) {
    return '<p class="explain-state">解释索引中没有该符号的条目。</p>';
  }
  return `
    <div class="explain-ready" aria-live="polite">
      <p class="explain-summary">${esc(record.summary)}</p>
      ${record.sections
        .map(
          (section) => `
        <article class="explain-section">
          <h3>${esc(section.heading)}</h3>
          <p>${esc(section.text)}</p>
        </article>`
        )
        .join('')}
    </div>`;
}

function renderDetail(symbol) {
  if (!symbol) {
    return `
      <section class="notfound">
        <h1>找不到这个虚构符号</h1>
        <p>请回到列表重新选择。</p>
        <a class="back-link" href="${getRoute().mode === 'hash' ? '#/' : '/'}" data-nav="/">返回符号列表</a>
      </section>`;
  }
  return `
    <article class="detail" data-symbol-id="${esc(symbol.id)}">
      <a class="back-link" href="${getRoute().mode === 'hash' ? '#/' : '/'}" data-nav="/">← 返回列表</a>
      <div class="detail-head">
        <span class="glyph large" style="--glyph-color:${esc(symbol.color)}" aria-hidden="true">${esc(symbol.glyph)}</span>
        <div>
          <h1>${esc(symbol.title)} <code>${esc(symbol.code)}</code></h1>
          <p class="detail-legend">图例：${esc(symbol.legend)}</p>
          <p class="detail-keywords">关键词：${symbol.keywords.map(esc).join('、')}</p>
        </div>
      </div>
      <section class="explain" aria-labelledby="explain-heading">
        <h2 id="explain-heading">讲解索引</h2>
        ${explanationPanel(symbol)}
      </section>
    </article>`;
}

async function ensureExplanation(id) {
  state.explanationOpen[id] = true;
  state.explanationStatus = 'loading';
  render();
  try {
    // 存整份索引数据，渲染层再按 id 取单条；getExplanation 仅作为对外的单条便捷 API
    state.explanationData = await loadExplanations();
    state.explanationStatus = 'ready';
  } catch (err) {
    state.explanationStatus = 'error';
    state.explanationError = err.message || String(err);
  }
  render();
}

function render() {
  const route = getRoute();
  if (route.name === 'home') {
    state.term = route.query.get('q') || '';
    app.innerHTML = shell(renderHome());
  } else if (route.name === 'detail') {
    const symbol = CATALOG.find((item) => item.id === route.params.id);
    app.innerHTML = shell(renderDetail(symbol));
    if (symbol && route.query.get('explain') === '1' && !state.explanationOpen[symbol.id]) {
      void ensureExplanation(symbol.id);
      return;
    }
  } else {
    app.innerHTML = shell(renderDetail(null));
  }
}

app.addEventListener('click', (event) => {
  const navEl = event.target.closest('[data-nav]');
  if (navEl) {
    event.preventDefault();
    navigate(navEl.dataset.nav);
    return;
  }
  const actionEl = event.target.closest('[data-action]');
  if (actionEl) {
    const { action, id } = actionEl.dataset;
    if (action === 'open-explain' || action === 'retry-explain') {
      void ensureExplanation(id);
    }
  }
});

app.addEventListener('submit', (event) => {
  if (event.target.id !== 'search-form') return;
  event.preventDefault();
  const term = document.querySelector('#search-input').value;
  state.term = term;
  const query = new URLSearchParams(term ? { q: term } : '');
  replaceQuery('/', query);
  render();
});

// 输入即过滤；刷新/深链接带回 q 参数时同样生效（render 时从路由回填）
app.addEventListener('input', (event) => {
  if (event.target.id !== 'search-input') return;
  state.term = event.target.value;
  const query = new URLSearchParams(state.term ? { q: state.term } : '');
  replaceQuery('/', query);
  render();
  // render 会重建 input，需还原焦点与光标位置
  const input = document.querySelector('#search-input');
  if (input) {
    input.focus();
    const pos = input.value.length;
    input.setSelectionRange(pos, pos);
  }
});

subscribe(() => render());
render();
