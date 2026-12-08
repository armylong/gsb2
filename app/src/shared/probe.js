// 极小的共享探针：用来在浏览器里证明“共享模块只执行一次”。
// 这个文件本身也属于共享内容，模块顶层每执行一次就会自增一次计数。
const bag = (globalThis.__specimenModuleExec = globalThis.__specimenModuleExec || {});

export function bump(name) {
  bag[name] = (bag[name] || 0) + 1;
}

export function snapshot() {
  return {
    modules: { ...bag },
    loadedFeatures: globalThis.__specimenFeatureState
      ? Object.keys(globalThis.__specimenFeatureState).filter((k) => globalThis.__specimenFeatureState[k])
      : [],
    featureImports: { ...(globalThis.__specimenFeatureImports || {}) },
    // 由 shared/pica.js 在加载时注册；未打开任何功能时为 null。
    pica: globalThis.__specimenPicaReport ? globalThis.__specimenPicaReport() : null,
  };
}

bump('shared:probe');
globalThis.__specimenProbeState = { bump, snapshot };
