// 语言包的最小接口：一个模块导出 { code, intlLocale, currency, decimals, strings }。
// strings 的值要么是字符串，要么是复数表 { one, other, ... }，占位符用 {name}。

export const DEFAULT_LANG = 'zh-CN';
export const SUPPORTED_LANGS = ['zh-CN', 'en-US'];

export const LANG_LABEL = {
  'zh-CN': '中文（简体）',
  'en-US': 'English (US)',
};

// 页面实际用到的全部键。准备语言时只针对这批键检查缺口，
// 这样就能在提交渲染之前把回退语言准备好，避免出现“半新半旧”的页面。
export const USED_KEYS = [
  'page.title',
  'page.lede',
  'mode.full',
  'mode.split',
  'switch.label',
  'switch.note',
  'status.ready',
  'status.loading',
  'status.error',
  'diag.title',
  'diag.mode',
  'diag.entry',
  'diag.packs',
  'diag.fallbackTitle',
  'diag.fallbackNone',
  'diag.fallbackLine',
  'diag.catalog',
  'diag.catalogNote',
  'diag.filesHint',
  'badge.fallback',
  'source.defaultLabel',
  'source.placeholderLabel',
  'origin.entry',
  'origin.dynamic',
  'label.sku',
  'label.product',
  'label.stock',
  'label.minOrder',
  'label.unitPrice',
  'label.effective',
  'label.provenance',
  'value.product',
  'value.sku',
  'value.provenance',
  'stock.count',
  'minOrder.count',
  'currency.name',
  'note.unit',
  'note.currencyDisplayOnly',
  'unit.price',
  'unit.decimal',
  'unit.plural',
  'note.dateLocale',
  'compare.title',
  'compare.hint',
  'entry.full',
  'entry.split',
];

export function hasKey(pack, key) {
  return Object.prototype.hasOwnProperty.call(pack.strings, key);
}

function fill(template, params) {
  return template.replace(/\{(\w+)\}/g, (_, name) =>
    params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : `{${name}}`,
  );
}

function renderValue(value, params, locale) {
  if (typeof value === 'string') return fill(value, params);
  const count = Number(params?.count ?? 0);
  const category = new Intl.PluralRules(locale).select(count);
  const chosen = value[category] ?? value.other;
  return fill(chosen, params);
}

// 解析一次页面所需的全部文案；每个键记录它来自哪个语言包。
// 回退链：当前语言 → 默认语言（zh-CN）→ 键名占位。
export function createResolver(lang, packs, requestedKeys) {
  const current = packs.get(lang);
  const fallback = packs.get(DEFAULT_LANG);
  if (!current) throw new Error(`语言包 ${lang} 尚未装载`);
  const provenance = new Map();

  function resolve(key, params) {
    if (hasKey(current, key)) {
      provenance.set(key, { source: lang, reason: 'current' });
      return renderValue(current.strings[key], params, current.intlLocale);
    }
    if (fallback && hasKey(fallback, key)) {
      provenance.set(key, { source: DEFAULT_LANG, reason: 'missing-in-current' });
      return renderValue(fallback.strings[key], params, fallback.intlLocale);
    }
    provenance.set(key, { source: 'placeholder', reason: 'missing-everywhere' });
    return `⟦${key}⟧`;
  }

  function fallbackEntries() {
    // 只列本次渲染真正解析过、且最终不是取自当前语言的键；
    // 未解析的键没有记录，不能当作回退条目。
    return requestedKeys
      .filter((key) => provenance.has(key) && provenance.get(key).source !== lang)
      .map((key) => ({ key, ...provenance.get(key) }));
  }

  return { lang, pack: current, resolve, fallbackEntries, provenance };
}
