// 记录“两个功能拿到的 pica 模块命名空间是不是同一个对象”。
// 这是运行时判据：打包器把同一份库拆成两份时，两个 import 指向不同模块记录，
// 命名空间对象也不同；只有解析到同一模块（同一条 chunk URL）时才会相等。
import { bump } from './probe.js';

bump('shared:pica-registry');

const refs = (globalThis.__specimenPicaRefs ||= []);

export function recordPicaModule(feature, namespace) {
  refs.push({ feature, namespace });
  return namespace;
}

export function picaModuleReport() {
  const pairs = refs.map((r) => ({ feature: r.feature, value: r.namespace }));
  const sameObject = pairs.length >= 2 && pairs.every((p) => p.value === pairs[0].value);
  return {
    modules: pairs,
    importedBy: pairs.map((p) => p.feature),
    distinctNamespaces: pairs.length ? new Set(pairs.map((p) => p.value)).size : 0,
    sameNamespaceObject: pairs.length < 2 ? null : sameObject,
  };
}

// 供记录脚本读取；不导出就不影响入口 chunk 的依赖图。
globalThis.__specimenPicaReport = picaModuleReport;
