// 按语言构建的日期语言来源：入口只静态带自己的日期语言，另一种在切换时取。
export function createSplitDateLocales({ ownLang, ownLocale, dynamic }) {
  const cache = new Map([[ownLang, ownLocale]]);

  async function ensure(lang) {
    if (cache.has(lang)) return;
    const loader = dynamic[lang];
    if (!loader) throw new Error(`没有 ${lang} 的日期语言来源`);
    const mod = await loader();
    cache.set(lang, mod.default ?? mod);
  }

  return {
    ensure,
    get: (lang) => cache.get(lang),
    loaded: () => [...cache.keys()],
    catalogSize: () => 1, // 这个入口只带一份日期语言
  };
}
