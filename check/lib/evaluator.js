// 预算评估：把引擎产出的资源集合套上尺寸表与门槛。
// 超限清单包含：资源路径、压缩后传输大小、原始大小、引入入口。
import { transferSize, fmt } from './sizes.js';

function resourceRow(file, sizeTable, introducers = []) {
  const entry = sizeTable[file];
  if (!entry) {
    return { file, transfer: null, raw: null, missing: true, introducers };
  }
  return {
    file,
    transfer: transferSize(file, entry),
    raw: entry.raw,
    introducers,
  };
}

export function evaluate(config, engineResult, sizeTable) {
  const routes = [];
  for (const route of config.routes) {
    const er = engineResult[route.id];
    if (!er) throw new Error(`引擎结果缺少路由 ${route.id}`);

    const firstResources = er.firstScreen
      .map((f) => resourceRow(f, sizeTable, er.introducers?.[f]))
      .sort((a, b) => (b.transfer || 0) - (a.transfer || 0));
    const interactionResources = er.interaction
      .map((f) => resourceRow(f, sizeTable, er.introducers?.[f]))
      .sort((a, b) => (b.transfer || 0) - (a.transfer || 0));

    const firstTotal = firstResources.reduce((s, r) => s + (r.transfer || 0), 0);
    const interactionTotal = interactionResources.reduce((s, r) => s + (r.transfer || 0), 0);
    const firstLimit = route.budgets.firstScreenKb * 1024;
    const interactionLimit = route.budgets.interactionKb * 1024;

    routes.push({
      id: route.id,
      path: route.path,
      firstScreen: {
        total: firstTotal,
        limit: firstLimit,
        over: firstTotal > firstLimit,
        resources: firstResources,
      },
      interaction: {
        total: interactionTotal,
        limit: interactionLimit,
        over: interactionTotal > interactionLimit,
        resources: interactionResources,
      },
      engineErrors: er.interactionErrors || [],
    });
  }

  // 孤儿：静态目录里存在、但两个引擎都没在任何路由访问到的文件
  const visited = new Set();
  for (const er of Object.values(engineResult)) {
    er.firstScreen.forEach((f) => visited.add(f));
    er.interaction.forEach((f) => visited.add(f));
  }
  const orphanFiles = Object.keys(sizeTable)
    .filter((f) => !visited.has(f) && !f.startsWith('.vite/'))
    .map((f) => ({ file: f, transfer: transferSize(f, sizeTable[f]), raw: sizeTable[f].raw }))
    .sort((a, b) => b.transfer - a.transfer);

  return {
    routes,
    orphanFiles,
    failed: routes.some((r) => r.firstScreen.over || r.interaction.over),
  };
}

export function renderResources(resources) {
  return resources.map((r) => {
    const size = r.missing ? '尺寸表缺失' : `${fmt(r.transfer)}（原始 ${fmt(r.raw)}）`;
    const via = r.introducers?.length ? `\n      引入: ${r.introducers.join(' -> ')}` : '';
    return `    - ${r.file}  ${size}${via}`;
  });
}
