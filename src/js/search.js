/** 标题与图例（含代码、关键词）的本地检索，纯函数便于测试与复用。 */
export function filterSymbols(catalog, term) {
  const q = (term || '').trim().toLowerCase();
  if (!q) return catalog;
  return catalog.filter((item) => {
    const haystack = [
      item.title,
      item.legend,
      item.code,
      item.glyph,
      ...item.keywords,
    ]
      .join(' ')
      .toLowerCase();
    return q.split(/\s+/).every((token) => haystack.includes(token));
  });
}
