// 全量构建的日期语言来源：一个朴素的桶导入。
// 页面代码只认识 zh-CN / en-US 两种应用语言，但下面这行会把 date-fns
// 的全部 95 个日期语言模块都拉进依赖图 —— 这就是“构建里明明两种语言、
// 打开任一页却拖进几十份语言文件”的出处。
import * as ALL_LOCALES from 'date-fns/locale';

// 关键：Object.values 遍历整个命名空间，打包器无法再 tree-shake 掉任何一份日期语言。
// 如果这里只按需取 zhCN/enUS，其余 93 份就会被摇掉——产物反而看不出问题。
const CATALOG = new Map(Object.values(ALL_LOCALES).map((locale) => [locale.code, locale]));

const cache = new Map();

export async function ensure() {
  // 静态导入，切换语言时不会再发请求。
}

export function get(lang) {
  const locale = CATALOG.get(lang);
  if (!locale) throw new Error(`date-fns 没有日期语言 ${lang}`);
  cache.set(lang, locale);
  return locale;
}

export function loaded() {
  return [...cache.keys()];
}

// 供页面体检面板展示：这份产物里究竟打进了多少份日期语言。
export function catalogSize() {
  return CATALOG.size;
}
