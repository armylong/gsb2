/**
 * 解释索引按需加载器。
 *
 * JSON 以 `?url` 形式交给 Vite 产出独立的哈希化资源；
 * 模块导入与 fetch 刻意拆成两步，避免 Vite 的 JSON 预加载 helper
 * 把整条 promise 链包成 __vitePreload 后改变 resolve 值。
 * 只有首次调用 loadExplanations() 才会发起网络请求，之后复用结果。
 */
let urlPromise = null;
let dataPromise = null;

function assetUrl() {
  if (!urlPromise) {
    urlPromise = import('../data/explanations.json?url').then((mod) => mod.default);
  }
  return urlPromise;
}

export function loadExplanations() {
  if (!dataPromise) {
    dataPromise = assetUrl()
      .then((url) => fetch(url))
      .then((res) => {
        if (!res.ok) throw new Error(`解释索引加载失败：HTTP ${res.status}`);
        return res.json();
      });
  }
  return dataPromise;
}

export function getExplanation(id) {
  return loadExplanations().then(
    (data) => data.records.find((record) => record.id === id) || null
  );
}
