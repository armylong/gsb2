// 页面入口：这里刻意不 import 任何图像库。
// 两个功能模块都通过动态 import 在首次点击时才加载。
// 构建审计脚本会核对：入口 chunk 的 static/dynamic import 关系与这一约定一致。
import { normalizeFeatureId } from './features/router.js';

const state = {
  zoom: null,
  export: null,
};

// 记录脚本只读这一份状态，避免为了测量而多引入模块。
globalThis.__specimenFeatureState = state;

const loaders = {
  zoom: () => import('./features/zoom.js'),
  export: () => import('./features/export-panel.js'),
};

/** 打开（或聚焦）一个功能。任意顺序、重复调用都安全。 */
export async function openFeature(id) {
  const featureId = normalizeFeatureId(id);
  if (!featureId) throw new Error(`未知功能: ${id}`);
  if (!state[featureId]) {
    // 同一个功能只 import 一次；第二次点击直接复用已加载模块。
    state[featureId] = loaders[featureId]().then((mod) => mod.mount());
    document.dispatchEvent(new CustomEvent('specimen:feature-requested', { detail: { feature: featureId } }));
  }
  const mounted = await state[featureId];
  document.dispatchEvent(new CustomEvent('specimen:feature-opened', { detail: { feature: featureId } }));
  mounted.focus();
  return mounted;
}

function bindEntries() {
  const bindings = [
    ['zoom', '.thumb'],
    ['export', '[data-action="export"]'],
  ];
  for (const [feature, selector] of bindings) {
    for (const el of document.querySelectorAll(selector)) {
      // 两个入口都是原生 <button>：键盘激活（Enter / 空格）由浏览器直接触发 click，
      // 这里不额外监听 keydown，避免同一次按键打开两次。
      el.addEventListener('click', (event) => {
        event.preventDefault();
        openFeature(feature);
      });
    }
  }
}

// 供浏览器记录脚本与手工排查使用：不暴露任何库对象，只暴露已加载的功能名。
window.__specimenDemo = {
  open: (id) => openFeature(id),
  loadedFeatures: () => Object.keys(state).filter((k) => state[k]),
  version: '1.0.0',
};

// 记录脚本在“冷开、未点任何入口”时也要能读到一份空快照；
// 这里只是页面侧的一个惰性读取器，不引入模块、不发请求。
window.__specimenSnapshot = () => ({
  modules: { ...(globalThis.__specimenModuleExec || {}) },
  loadedFeatures: Object.keys(state).filter((k) => state[k]),
  featureImports: { ...(globalThis.__specimenFeatureImports || {}) },
  pica: globalThis.__specimenPicaReport ? globalThis.__specimenPicaReport() : null,
});

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bindEntries);
} else {
  bindEntries();
}
