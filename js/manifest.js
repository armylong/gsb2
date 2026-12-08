// manifest.js —— 路由与资源清单：每个路由“该加载什么”都在这里声明，调试面板直接渲染此表
export const MANIFEST = {
  intro: {
    route: '#/',
    title: '静态说明页',
    chunks: ['./js/views/intro.js'],
    assets: [], // 说明页不预取任何动画材料图
  },
  'demo/flat': {
    route: '#/demo/flat',
    title: '平板纸桥（无筋）',
    chunks: ['./js/demos/engine.js', './js/demos/flat.js'],
    assets: ['./assets/paper-texture.svg', './assets/weight.svg'],
  },
  'demo/corrugated': {
    route: '#/demo/corrugated',
    title: '瓦楞纸桥（拱形加强）',
    chunks: ['./js/demos/engine.js', './js/demos/corrugated.js'],
    assets: ['./assets/paper-texture.svg', './assets/corrugation.svg', './assets/weight.svg'],
  },
};

// 静态入口（首屏必然加载，不计入任何 demo 的分包范围）
export const ENTRY_CHUNKS = [
  './js/main.js',
  './js/router.js',
  './js/loader.js',
  './js/telemetry.js',
  './js/manifest.js',
  './js/preload.js',
  './js/views/intro.js',
  './css/styles.css',
];

export function manifestForRoute(routeId) {
  return MANIFEST[routeId] || null;
}

// 给定路由 id，返回其完整加载范围（chunk + 材料图），用于调试面板与测试断言
export function scopeOf(routeId) {
  const m = manifestForRoute(routeId);
  if (!m) return [];
  return [...m.chunks, ...m.assets];
}
