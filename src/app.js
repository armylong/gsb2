import './styles.css';
import { TAG } from './data/tag.js';
import { DEFAULT_LANG, SUPPORTED_LANGS, USED_KEYS, LANG_LABEL, createResolver } from './lib/i18n.js';
import { formatDate, formatMoney, pluralCategory } from './lib/format.js';

const ESCAPE = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value) => String(value).replace(/[&<>"']/g, (ch) => ESCAPE[ch]);
const langLabel = (lang) => LANG_LABEL[lang] ?? lang;

function sourceLabel(resolver, source) {
  if (source === 'placeholder') return resolver.resolve('source.placeholderLabel');
  return resolver.resolve('source.defaultLabel', { lang: source });
}

function badgeFor(resolver, key) {
  const record = resolver.provenance.get(key);
  if (!record || record.source === resolver.lang) return '';
  return `<span class="badge">${esc(
    resolver.resolve('badge.fallback', { source: sourceLabel(resolver, record.source) }),
  )}</span>`;
}

function field({ resolver, labelKey, value, note = '', span = 1, badgeKeys = [], noteBadgeKeys = [] }) {
  const badges = badgeKeys.map((key) => badgeFor(resolver, key)).filter(Boolean).join(' ');
  const noteBadges = noteBadgeKeys.map((key) => badgeFor(resolver, key)).filter(Boolean).join(' ');
  return `
    <div class="field" data-span="${span}">
      <span class="field-label">${esc(resolver.resolve(labelKey))} ${badges}</span>
      <span class="field-value${value.numeric ? ' num' : ''}"${value.amount ? ` data-amount="${esc(value.amount)}"` : ''}>${value.html}</span>
      ${note ? `<span class="field-note">${note} ${noteBadges}</span>` : ''}
    </div>`;
}

function buildTag({ resolver, dateLocales }) {
  const pack = resolver.pack;
  const stockText = resolver.resolve(TAG.stock.unitKey, { count: TAG.stock.count });
  const minOrderText = resolver.resolve(TAG.minOrder.unitKey, { count: TAG.minOrder.count });
  const money = formatMoney(TAG.unitPricePerSheet, pack);
  const date = formatDate(new Date(TAG.effectiveDate), dateLocales.get(resolver.lang));

  const fields = [
    field({
      resolver,
      labelKey: 'label.sku',
      value: { html: esc(resolver.resolve(TAG.skuKey)) },
      badgeKeys: [TAG.skuKey],
    }),
    field({
      resolver,
      labelKey: 'label.product',
      value: { html: esc(resolver.resolve(TAG.productKey)) },
      span: 2,
      badgeKeys: [TAG.productKey],
    }),
    field({
      resolver,
      labelKey: 'label.stock',
      value: { html: esc(stockText) },
      note: esc(resolver.resolve('unit.plural', { count: TAG.stock.count, category: pluralCategory(TAG.stock.count, pack.intlLocale) })),
      badgeKeys: [TAG.stock.unitKey],
      noteBadgeKeys: ['unit.plural'],
    }),
    field({
      resolver,
      labelKey: 'label.minOrder',
      value: { html: esc(minOrderText) },
      note: esc(resolver.resolve('unit.plural', { count: TAG.minOrder.count, category: pluralCategory(TAG.minOrder.count, pack.intlLocale) })),
      badgeKeys: [TAG.minOrder.unitKey],
      noteBadgeKeys: ['unit.plural'],
    }),
    field({
      resolver,
      labelKey: 'label.unitPrice',
      value: { html: esc(money), numeric: true, amount: TAG.unitPricePerSheet },
      note: [
        esc(resolver.resolve('unit.price', { currency: pack.currency })),
        esc(resolver.resolve('unit.decimal', { digits: pack.decimals })),
      ].join(' · '),
      span: 2,
      badgeKeys: ['unit.price', 'unit.decimal'],
    }),
    field({
      resolver,
      labelKey: 'label.effective',
      value: { html: esc(date) },
      note: esc(resolver.resolve('note.dateLocale', { lang: resolver.lang })),
      span: 2,
      badgeKeys: ['note.dateLocale'],
    }),
    field({
      resolver,
      labelKey: 'label.provenance',
      value: { html: esc(resolver.resolve(TAG.provenanceKey)) },
      span: 2,
      badgeKeys: [TAG.provenanceKey, 'label.provenance'],
    }),
  ];

  return `
    <article class="tag" aria-labelledby="tag-title">
      <header class="tag-head">
        <span class="tag-kicker">${esc(resolver.resolve('page.lede'))}</span>
        <h1 class="tag-title" id="tag-title">${esc(resolver.resolve('page.title'))}</h1>
        <p class="tag-sub">${esc(resolver.resolve('currency.name'))}</p>
      </header>
      <div class="tag-body">${fields.join('')}</div>
      <ul class="notes">
        <li><span>${esc(resolver.resolve('note.unit'))}</span> ${badgeFor(resolver, 'note.unit')}</li>
        <li><span>${esc(resolver.resolve('note.currencyDisplayOnly'))}</span> ${badgeFor(resolver, 'note.currencyDisplayOnly')}</li>
      </ul>
    </article>`;
}

function buildFallbackList(resolver) {
  const entries = resolver.fallbackEntries();
  if (entries.length === 0) {
    return `<p class="fallback-empty">${esc(resolver.resolve('diag.fallbackNone'))}</p>`;
  }
  return `<ul class="fallback-list">${entries
    .map(
      (entry) =>
        `<li><code>${esc(entry.key)}</code> ${esc(
          resolver.resolve('diag.fallbackLine', { key: entry.key, source: sourceLabel(resolver, entry.source) }),
        )}</li>`,
    )
    .join('')}</ul>`;
}

function packLine(packSource, resolver, lang) {
  const origin = packSource.originOf(lang);
  return `${lang} · ${resolver.resolve(origin === 'entry' ? 'origin.entry' : 'origin.dynamic')}`;
}

function buildDiagnostics({ resolver, mode, initialLang, packSource, dateLocales }) {
  return `
    <section class="diag" id="diag">
      <h2>${esc(resolver.resolve('diag.title'))}</h2>
      <dl>
        <dt>${esc(resolver.resolve('diag.mode'))}</dt>
        <dd>${esc(resolver.resolve(mode === 'full' ? 'mode.full' : 'mode.split', { lang: langLabel(resolver.lang) }))}</dd>
        <dt>${esc(resolver.resolve('diag.entry'))}</dt>
        <dd>${esc(`${langLabel(initialLang)} · /${mode}/${initialLang}/`)}</dd>
        <dt>${esc(resolver.resolve('diag.packs'))}</dt>
        <dd>${esc(packSource.loaded().map((lang) => packLine(packSource, resolver, lang)).join(' · '))}</dd>
        <dt>${esc(resolver.resolve('diag.catalog', { count: dateLocales.catalogSize() }))}</dt>
        <dd>${esc(`${dateLocales.loaded().join(' · ') || '—'}（${resolver.resolve('diag.catalogNote', { count: dateLocales.catalogSize() })}）`)}</dd>
      </dl>
      <p class="diag-sub">${esc(resolver.resolve('diag.fallbackTitle'))}</p>
      ${buildFallbackList(resolver)}
      <p class="diag-hint">${esc(resolver.resolve('diag.filesHint'))}</p>
    </section>`;
}

function buildCompare({ resolver, mode, initialLang, entries }) {
  // 「当前入口」指你打开的那个 URL，不随页内切换语言而改变。
  const links = entries
    .map((entry) => {
      const current = entry.mode === mode && entry.lang === initialLang;
      const label = `${LANG_LABEL[entry.lang] ?? entry.lang} · ${resolver.resolve(entry.mode === 'full' ? 'entry.full' : 'entry.split')}`;
      return `<a class="entry-link" href="${esc(entry.url)}"${current ? ' aria-current="page"' : ''}>${esc(label)}</a>`;
    })
    .join('');

  return `
    <section class="compare">
      <h2>${esc(resolver.resolve('compare.title'))}</h2>
      <p class="compare-hint">${esc(resolver.resolve('compare.hint'))}</p>
      <div class="entry-links">${links}</div>
    </section>`;
}

function buildView({ resolver, mode, initialLang, packSource, dateLocales, entries }) {
  const buttons = SUPPORTED_LANGS.map((lang) => {
    const current = lang === resolver.lang;
    return `<button class="lang-btn" type="button" data-lang="${esc(lang)}" aria-pressed="${current}">${esc(LANG_LABEL[lang])}</button>`;
  }).join('');

  return `
    <div class="shell">
      <div class="topline">
        <div class="brand"><span class="brand-mark">纸</span><span>${esc(resolver.resolve('page.lede'))}</span></div>
        <div class="lang-switch" role="group" aria-label="${esc(resolver.resolve('switch.label'))}">
          <span class="lang-switch-label">${esc(resolver.resolve('switch.label'))}</span>
          ${buttons}
        </div>
      </div>
      <div class="status" aria-live="polite">
        <span class="status-dot"></span><span id="status-text">${esc(resolver.resolve('status.ready', { lang: langLabel(resolver.lang) }))}</span>
      </div>
      <p class="switch-note">${esc(resolver.resolve('switch.note'))}</p>
      <div class="card-row">
        ${buildTag({ resolver, dateLocales })}
        <div class="side">
          ${buildDiagnostics({ resolver, mode, initialLang, packSource, dateLocales })}
          ${buildCompare({ resolver, mode, initialLang, entries })}
        </div>
      </div>
    </div>`;
}

export function createApp({ mode, initialLang, packSource, dateLocales, entries }) {
  const root = document.getElementById('app');
  if (!root) throw new Error('缺少 #app 容器');
  let currentLang = null;
  let currentResolver = null;
  let busy = false;

  function setStatus(resolver, text) {
    const node = document.getElementById('status-text');
    if (node && text) node.textContent = text;
    document.body.dataset.ready = resolver ? 'true' : 'false';
  }

  function bindButtons(lang) {
    for (const button of root.querySelectorAll('.lang-btn')) {
      button.addEventListener('click', () => {
        if (button.dataset.lang !== currentLang) activate(button.dataset.lang);
      });
    }
    const active = root.querySelector(`.lang-btn[data-lang="${lang}"]`);
    if (active) active.focus({ preventScroll: true });
  }

  async function activate(lang) {
    if (busy) return;
    busy = true;
    document.body.dataset.ready = 'false';

    // 切换期间旧页保持可读：只改状态行，不动 #app 内容。
    if (currentResolver) {
      setStatus(currentResolver, currentResolver.resolve('status.loading', { lang: langLabel(lang) }));
    }

    try {
      // 渲染前先把「当前语言」与「默认回退语言」都备齐。
      // 按语言构建里直接进 en-US 时，回退来源 zh-CN 会在这步被动态取回。
      await packSource.load(lang);
      if (!packSource.has(DEFAULT_LANG)) await packSource.load(DEFAULT_LANG);
      await dateLocales.ensure(lang);

      const resolver = createResolver(lang, packSource, USED_KEYS);
      // 先在游离的 template 里完整构建新语言视图，再一次性替换 DOM 子树。
      const template = document.createElement('template');
      template.innerHTML = buildView({ resolver, mode, initialLang, packSource, dateLocales, entries }).trim();

      root.replaceChildren(...[...template.content.children]);
      document.documentElement.lang = lang;
      currentLang = lang;
      currentResolver = resolver;
      document.body.dataset.ready = 'true';
      document.body.dataset.lang = lang;
      delete document.body.dataset.error;
      bindButtons(lang);
    } catch (error) {
      console.error(error);
      // 失败时页面留在上一语言，状态行说明原因。
      setStatus(currentResolver, currentResolver
        ? currentResolver.resolve('status.error', { lang: langLabel(lang) })
        : `加载 ${lang} 失败：${error.message}`);
      document.body.dataset.error = String(error.message ?? error);
    } finally {
      busy = false;
    }
  }

  return {
    start: () => activate(initialLang),
    get lang() {
      return currentLang;
    },
  };
}
