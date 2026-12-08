// 功能路由：把点击源归一成 'zoom' | 'export'。
// 该文件位于 features/ 下但被入口静态引用，属于“入口必需”的小代码，不属于任一功能库。

export const FEATURES = ['zoom', 'export'];

export function normalizeFeatureId(id) {
  const key = String(id || '').trim();
  return FEATURES.includes(key) ? key : null;
}

export function featureLabel(id) {
  return id === 'zoom' ? '放大' : '导出';
}
