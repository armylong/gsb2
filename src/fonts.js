// 按语言加载字体与样式。
//
// - 英文是入口语言，notice-en.css 随主包静态加载，不在这里重复取。
// - 切成中文时才动态 import notice-zh.css（Vite 会拆成独立 chunk，
//   其中的 @font-face 此时才触发 notice-zh.woff2 请求）。
// - loadedLocales 记录已就绪的语言：回切时直接命中，import 有模块缓存、
//   字体已在 document.fonts 里，都不会再发网络请求。
// - switchToken 是切换代际号：上一次语言的 CSS/字体晚到时，代际已过期，
//   不再触碰 documentElement.dataset.locale，当前公告的样式和高度不受影响。

const localeCssLoaders = {
  en: () => Promise.resolve(),
  zh: () => import('./styles/notice-zh.css'),
}

const loadedLocales = new Set(['en'])
let switchToken = 0

export async function applyLocale(locale) {
  const token = ++switchToken

  if (!loadedLocales.has(locale)) {
    await localeCssLoaders[locale]()
    loadedLocales.add(locale)
  }

  if (token !== switchToken) {
    // 等待期间用户又切了语言：本次结果作废，绝不用旧语言覆盖当前状态
    return false
  }
  document.documentElement.dataset.locale = locale
  return true
}

export function isLocaleLoaded(locale) {
  return loadedLocales.has(locale)
}
