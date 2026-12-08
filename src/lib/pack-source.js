// 统一的语言包仓库接口。全量构建两种包都是静态的；
// 按语言构建只有入口语言是静态的，另一种通过动态 import 取回。
export function createPackSource({ staticPacks = {}, dynamicPacks = {} } = {}) {
  const packs = new Map(Object.entries(staticPacks));
  const pending = new Map();
  // 记录每个包是怎么来的：'entry' 表示随入口静态到达，'dynamic' 表示运行时请求。
  const origin = new Map(Object.keys(staticPacks).map((lang) => [lang, 'entry']));

  function has(lang) {
    return packs.has(lang);
  }

  function get(lang) {
    return packs.get(lang);
  }

  async function load(lang) {
    if (packs.has(lang)) return packs.get(lang);
    if (!dynamicPacks[lang]) throw new Error(`没有 ${lang} 的语言包来源`);
    if (!pending.has(lang)) {
      pending.set(
        lang,
        Promise.resolve(dynamicPacks[lang]())
          .then((mod) => {
            const pack = mod.default ?? mod[Object.keys(mod)[0]];
            packs.set(lang, pack);
            origin.set(lang, 'dynamic');
            return pack;
          })
          .finally(() => pending.delete(lang)),
      );
    }
    return pending.get(lang);
  }

  function loaded() {
    return [...packs.keys()];
  }

  function originOf(lang) {
    return origin.get(lang) ?? null;
  }

  return { has, get, load, loaded, originOf };
}
