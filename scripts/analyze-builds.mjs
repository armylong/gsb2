// 构建审计：把两套构建产物按“模块”归类，回答三个问题：
//   1. 哪些代码是放大与导出共用的（shared）
//   2. 哪些只在打开某个功能时才加载（feature-only）
//   3. 同一个图片库是否被打成了两份（duplicate packages）
//
// 数据来源只有一个：vite build 的 generateBundle 里记录下来的
// chunk.modules / chunk.imports / chunk.dynamicImports（见 scripts/build.mjs）。
import { readFileSync, writeFileSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../vite.config.base.js';

const buildsDir = path.join(repoRoot, 'measurements/builds');
const outDir = path.join(repoRoot, 'measurements');
const repoPrefix = repoRoot + path.sep;

const BUILDS = ['before', 'after'];
const FEATURE_MARKERS = {
  zoom: 'features/zoom.js',
  export: 'features/export-panel.js',
};

function readReport(id) {
  const file = path.join(buildsDir, id, 'build-report.json');
  if (!existsSync(file)) throw new Error(`缺少构建报告 ${file}，请先运行 node scripts/build.mjs`);
  return JSON.parse(readFileSync(file, 'utf8'));
}

function chunkMap(report) {
  return new Map(report.chunks.map((c) => [c.fileName, c]));
}

function relId(moduleId) {
  return moduleId.startsWith(repoPrefix) ? moduleId.slice(repoPrefix.length) : moduleId.replace(/^\0/, '');
}

/**
 * 从入口出发做两次不同的遍历：
 * - staticClosure：不穿过动态 import（= 打开任何功能之前所需的代码）
 * - featureClosure(featureChunk)：从该功能 chunk 出发，沿静态 import 走到底
 */
function classify(report) {
  const chunks = chunkMap(report);
  const entry = report.chunks.find((c) => c.isEntry);
  if (!entry) throw new Error('找不到入口 chunk');

  const staticClosure = (startFile) => {
    const seen = new Set();
    const stack = [startFile];
    while (stack.length) {
      const file = stack.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      const chunk = chunks.get(file);
      if (!chunk) continue;
      for (const imp of chunk.imports) stack.push(imp);
    }
    return seen;
  };

  const dynamicTargets = new Map();
  for (const file of entry.dynamicImports) {
    const chunk = chunks.get(file);
    if (!chunk) continue;
    const modules = (chunk.modules || []).map((m) => relId(m.id));
    const feature = Object.entries(FEATURE_MARKERS).find(([, marker]) =>
      modules.some((id) => id.includes(marker)),
    );
    if (feature) dynamicTargets.set(feature[0], file);
  }

  const entryChunks = staticClosure(entry.fileName);
  const featureChunks = new Map();
  for (const [feature, file] of dynamicTargets) featureChunks.set(feature, staticClosure(file));

  // 每个 chunk 属于哪几组闭包
  const chunkGroups = new Map();
  for (const file of chunks.keys()) {
    const groups = [];
    if (entryChunks.has(file)) groups.push('entry');
    for (const [feature, set] of featureChunks) if (set.has(file)) groups.push(feature);
    chunkGroups.set(file, groups);
  }

  // 汇总每个模块可被哪些入口到达
  const moduleReach = new Map();
  for (const [file, chunk] of chunks) {
    const groups = chunkGroups.get(file) || [];
    for (const mod of chunk.modules || []) {
      const id = relId(mod.id);
      const slot = moduleReach.get(id) || {
        id,
        renderedLength: 0,
        chunks: new Set(),
        entry: false,
        zoom: false,
        export: false,
      };
      slot.renderedLength = Math.max(slot.renderedLength, mod.renderedLength || 0);
      slot.chunks.add(file);
      if (groups.includes('entry')) slot.entry = true;
      if (groups.includes('zoom')) slot.zoom = true;
      if (groups.includes('export')) slot.export = true;
      moduleReach.set(id, slot);
    }
  }

  const modules = [...moduleReach.values()].map((m) => ({
    id: m.id,
    renderedLength: m.renderedLength,
    chunks: [...m.chunks].sort(),
    reachableBeforeFeature: m.entry,
    zoom: m.zoom,
    export: m.export,
    classification: m.entry && !m.zoom && !m.export
      ? 'entry-only'
      : m.zoom && m.export
        ? 'shared-by-both-features'
        : m.zoom
          ? 'zoom-only'
          : m.export
            ? 'export-only'
            : 'unreachable',
  }));

  const shared = modules.filter((m) => m.classification === 'shared-by-both-features');
  const entryOnly = modules.filter((m) => m.classification === 'entry-only');
  const zoomOnly = modules.filter((m) => m.classification === 'zoom-only');
  const exportOnly = modules.filter((m) => m.classification === 'export-only');

  // 第三方包去重检查：同一包出现多个模块 id，且分别被不同功能到达 → 重复
  const packages = new Map();
  for (const m of modules) {
    if (!m.id.startsWith('node_modules/')) continue;
    const pkg = m.id.slice('node_modules/'.length).split('/')[0];
    const slot = packages.get(pkg) || { package: pkg, modules: [] };
    slot.modules.push({ id: m.id, renderedLength: m.renderedLength, zoom: m.zoom, export: m.export });
    packages.set(pkg, slot);
  }
  const duplicatePackages = [...packages.values()]
    .map((p) => {
      const distinctModuleIds = new Set(p.modules.map((m) => m.id));
      const usedOnlyByZoom = p.modules.filter((m) => m.zoom && !m.export);
      const usedOnlyByExport = p.modules.filter((m) => m.export && !m.zoom);
      const duplicatedCopy =
        distinctModuleIds.size > 1 && usedOnlyByZoom.length > 0 && usedOnlyByExport.length > 0;
      return {
        package: p.package,
        distinctModuleIds: [...distinctModuleIds],
        duplicatedAcrossFeatures: duplicatedCopy,
        totalRenderedLength: p.modules.reduce((sum, m) => sum + m.renderedLength, 0),
        copies: p.modules.map((m) => ({
          id: m.id,
          renderedLength: m.renderedLength,
          usedBy: m.zoom && m.export ? 'both' : m.zoom ? 'zoom' : 'export',
        })),
      };
    })
    .filter((p) => p.duplicatedAcrossFeatures || p.distinctModuleIds.size > 1)
    .sort((a, b) => b.totalRenderedLength - a.totalRenderedLength);

  // 各场景在磁盘上的实际字节（不压缩；静态服务器也不压缩，便于与请求字节对账）
  const fileBytes = (file) => {
    const disk = path.join(buildsDir, report.id, file);
    return existsSync(disk) ? statSync(disk).size : null;
  };
  const chunkBytes = ([...chunks.values()].map((c) => ({ file: c.fileName, bytes: fileBytes(c.fileName) })));
  const sizesFor = (files) =>
    [...files].reduce((sum, file) => sum + (fileBytes(file) ?? 0), 0);

  const scenarios = {
    coldOpen: {
      chunks: [...entryChunks],
      bytes: sizesFor(entryChunks),
    },
    zoomOnly: {
      chunks: [...new Set([...entryChunks, ...(featureChunks.get('zoom') || [])])],
      bytes: sizesFor(new Set([...entryChunks, ...(featureChunks.get('zoom') || [])])),
    },
    exportOnly: {
      chunks: [...new Set([...entryChunks, ...(featureChunks.get('export') || [])])],
      bytes: sizesFor(new Set([...entryChunks, ...(featureChunks.get('export') || [])])),
    },
    bothFeatures: {
      chunks: [
        ...new Set([
          ...entryChunks,
          ...(featureChunks.get('zoom') || []),
          ...(featureChunks.get('export') || []),
        ]),
      ],
      bytes: sizesFor(
        new Set([...entryChunks, ...(featureChunks.get('zoom') || []), ...(featureChunks.get('export') || [])]),
      ),
    },
  };

  return {
    id: report.id,
    label: report.label,
    entryChunk: entry.fileName,
    featureChunks: Object.fromEntries(featureChunks),
    chunks: [...chunks.values()].map((c) => ({
      file: c.fileName,
      isEntry: c.isEntry,
      isDynamicEntry: c.isDynamicEntry,
      bytes: fileBytes(c.fileName),
      groups: chunkGroups.get(c.fileName),
      imports: c.imports,
      dynamicImports: c.dynamicImports,
      modules: (c.modules || []).map((m) => relId(m.id)),
    })),
    moduleCounts: {
      total: modules.length,
      entryOnly: entryOnly.length,
      sharedByBoth: shared.length,
      zoomOnly: zoomOnly.length,
      exportOnly: exportOnly.length,
    },
    sharedModules: shared,
    entryModules: entryOnly,
    zoomModules: zoomOnly,
    exportOnlyModules: exportOnly,
    duplicatePackages,
    scenarios,
    chunkBytes,
  };
}

const analyses = BUILDS.map((id) => classify(readReport(id)));

// 额外：两套构建里，导出功能实际需要的库字节对比
const summarize = (a) => {
  const dup = a.duplicatePackages.find((p) => p.package === 'pica');
  return {
    id: a.id,
    coldOpenBytes: a.scenarios.coldOpen.bytes,
    zoomOnlyBytes: a.scenarios.zoomOnly.bytes,
    exportOnlyBytes: a.scenarios.exportOnly.bytes,
    bothBytes: a.scenarios.bothFeatures.bytes,
    picaCopies: dup ? dup.distinctModuleIds.length : 0,
    picaModuleIds: dup ? dup.distinctModuleIds : [],
    sharedModules: a.sharedModules.map((m) => ({ id: m.id, bytes: m.renderedLength })),
  };
};

const result = {
    generatedAt: new Date().toISOString(),
    note: '字节数均为构建产物未压缩大小；静态服务器同样不压缩，浏览器 encodedBodySize 应与之对应。',
    builds: analyses,
    summary: analyses.map(summarize),
};

writeFileSync(path.join(outDir, 'build-analysis.json'), JSON.stringify(result, null, 2));

// 生成便于人读的 markdown 摘要
const lines = [];
lines.push('# 构建审计摘要', '');
lines.push('由 `node scripts/build.mjs && node scripts/analyze-builds.mjs` 自动生成。', '');
lines.push('## 场景字节（未压缩，构建产物）', '');
lines.push('| 构建 | 冷开(不点) | 只开放大 | 只开导出 | 两个都开 | pica 副本数 |');
lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
for (const s of result.summary) {
  lines.push(
    `| ${s.id} | ${s.coldOpenBytes} | ${s.zoomOnlyBytes} | ${s.exportOnlyBytes} | ${s.bothBytes} | ${s.picaCopies} |`,
  );
}
lines.push('');
lines.push('## 两个功能共用（只在加载任一功能时各出现一次）', '');
for (const s of result.summary) {
  lines.push(`### ${s.id}`);
  for (const m of s.sharedModules) lines.push(`- \`${m.id}\` — ${m.bytes} B（源模块未压缩长度）`);
  lines.push('');
}
lines.push('## 仅随单个功能加载', '');
for (const a of analyses) {
  lines.push(`### ${a.id}`);
  lines.push(`- 放大独占：${a.zoomModules.filter((m) => m.id.startsWith('node_modules')).map((m) => `\`${m.id}\``).join('、') || '无'}`);
  lines.push(`- 导出独占：${a.exportOnlyModules.filter((m) => m.id.startsWith('node_modules')).map((m) => `\`${m.id}\``).join('、') || '无'}`);
  lines.push('');
}
lines.push('## 重复依赖检查', '');
for (const a of analyses) {
  lines.push(`### ${a.id}`);
  if (!a.duplicatePackages.length) lines.push('- 未检测到同一包多副本');
  for (const p of a.duplicatePackages) {
    lines.push(
      `- \`${p.package}\`：${p.distinctModuleIds.length} 个模块 id，重复=${p.duplicatedAcrossFeatures}，合计 ${p.totalRenderedLength} B`,
    );
    for (const c of p.copies) lines.push(`  - \`${c.id}\` — ${c.renderedLength} B，被 ${c.usedBy} 使用`);
  }
  lines.push('');
}
writeFileSync(path.join(outDir, 'build-analysis.md'), lines.join('\n'));

console.log(JSON.stringify(result.summary, null, 2));

// 供 README 与人工核对：把“构建事实”与“Chrome 记录”合并成一张总表。
// 先跑 record 再跑 analyze，这张表就是最新数据；README 的数字以它为准。
const chromeFile = path.join(outDir, 'chrome/records.json');
if (existsSync(chromeFile)) {
  const records = JSON.parse(readFileSync(chromeFile, 'utf8'));
  const rows = [];
  rows.push('# 汇总（构建 + 请求）', '');
  rows.push(`Chrome：\`${records.chromeVersion}\``, '');
  rows.push('| 构建 | 场景 | 构建产物字节 | 服务端请求 | 服务端字节 | 浏览器 encodedBodySize |');
  rows.push('| --- | --- | ---: | ---: | ---: | ---: |');
  for (const build of analyses) {
    for (const scen of ['cold', 'zoom-only', 'export-only', 'both-zoom-export', 'both-export-zoom']) {
      const run = records.runs.find((r) => r.build === build.id && r.scenario === scen);
      if (!run) continue;
      const buildBytes = {
        cold: build.scenarios.coldOpen.bytes,
        'zoom-only': build.scenarios.zoomOnly.bytes,
        'export-only': build.scenarios.exportOnly.bytes,
        'both-zoom-export': build.scenarios.bothFeatures.bytes,
        'both-export-zoom': build.scenarios.bothFeatures.bytes,
      }[scen];
      rows.push(
        `| ${build.id} | ${scen} | ${buildBytes} | ${run.serverTotals.requests} | ${run.serverTotals.bytes} | ${run.resourceTotals.encodedBodySize} |`,
      );
    }
  }
  rows.push('');
  rows.push('## 功能结果');
  rows.push('| 构建 | 场景 | 放大尺寸 | 放大指纹 | 导出尺寸 | 导出字节 | 导出 SHA-256(前12) |');
  rows.push('| --- | --- | --- | --- | --- | ---: | --- |');
  for (const run of records.runs) {
    const zoom = run.zoom ? `${run.zoom.width}×${run.zoom.height}` : '—';
    const fp = run.zoom ? run.zoom.pixelFingerprint : '—';
    const size = run.exported ? `${run.exported.width}×${run.exported.height}` : '—';
    const bytes = run.exported ? run.exported.bytes : '—';
    const sha = run.exported ? run.exported.sha256.slice(0, 12) : '—';
    rows.push(`| ${run.build} | ${run.scenario} | ${zoom} | ${fp} | ${size} | ${bytes} | ${sha} |`);
  }
  writeFileSync(path.join(outDir, 'SUMMARY.md'), rows.join('\n'));
}
