import { chunkKind } from './lib.mjs';

export function buildAssetIndex(meta) {
  const chunks = new Map();
  for (const chunk of meta.chunks) {
    chunks.set(chunk.file, { ...chunk, kind: chunkKind(chunk) });
  }
  return {
    chunks,
    assets: new Map(meta.assets.map((a) => [a.file, a])),
    moduleGraph: meta.moduleGraph,
    sourceEdges: meta.sourceEdges,
    triggers: meta.triggers,
    meta,
  };
}

export function resolveAsset(assetIndex, requestPath) {
  const clean = requestPath.split('?')[0].replace(/^\.?\//, '');
  if (assetIndex.chunks.has(clean)) return assetIndex.chunks.get(clean);
  if (assetIndex.assets.has(clean)) return { ...assetIndex.assets.get(clean), kind: 'css', isAsset: true };
  if (clean.endsWith('.html')) {
    const html = clean.split('/').pop();
    const entry = [...assetIndex.chunks.values()].find((c) => c.facadeModuleId === html);
    if (entry) return { ...entry, htmlFacade: true };
  }
  return null;
}

// 页面 HTML 里的 <script> / <link rel=modulepreload|stylesheet> 是本次请求的静态线索
export function normPath(p) {
  return String(p || '').replace(/^\.?\//, '').replace(/^\/+/, '');
}

export function parseHtmlRefs(htmlText) {
  const refs = [];
  const patterns = [
    { kind: 'entry-script', re: /<script[^>]+src="([^"]+)"[^>]*>/g },
    { kind: 'modulepreload', re: /<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"[^>]*>/g },
    { kind: 'stylesheet', re: /<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"[^>]*>/g },
    { kind: 'icon', re: /<link[^>]+rel="icon"[^>]+href="([^"]+)"[^>]*>/g },
  ];
  for (const { kind, re } of patterns) {
    for (const match of htmlText.matchAll(re)) {
      const raw = match[1];
      if (!raw || raw.startsWith('data:')) continue;
      refs.push({ kind, href: normPath(raw) });
    }
  }
  return refs;
}

// 从请求侧的 initiator 推断“谁带进来的”
export function inferRequester(req, assetIndex, htmlRefs, entryChunkFile) {
  if (req.resourceType === 'Document') {
    return { requester: 'navigation', label: '地址栏导航', reason: '这是文档本身，由一次导航发起。' };
  }
  if (req.initiator === 'parser' && req.initiatorUrl) {
    const ref = htmlRefs.find((r) => r.href === normPath(req.path));
    if (ref) {
      if (ref.kind === 'entry-script') return { requester: 'html', label: '页面 HTML 脚本标签', reason: '入口 <script type="module"> 直接引用。' };
      if (ref.kind === 'modulepreload') return { requester: 'html', label: '页面 HTML modulepreload', reason: '浏览器在解析 HTML 时按 modulepreload 预取。' };
      if (ref.kind === 'stylesheet') return { requester: 'html', label: '页面 HTML 样式表', reason: '入口 HTML 的 <link rel="stylesheet">。' };
      if (ref.kind === 'icon') return { requester: 'html', label: '页面 HTML 图标', reason: '浏览器自动请求页头图标。' };
    }
    return { requester: 'html', label: '页面 HTML', reason: '由 HTML 解析器发起。' };
  }
  if (req.initiator === 'script') {
    return { requester: 'script', label: '模块脚本静态 import', reason: '由已加载的模块在解析期静态 import 带入。' };
  }
  return { requester: req.initiator || 'other', label: '其他', reason: '并非由页面模块发起。' };
}

// 把“脚本请求”映射到真实的源码动态 import 触发点
export function findTrigger(asset, assetIndex, capture) {
  const triggers = assetIndex.triggers || [];
  if (!asset?.facadeModuleId) return null;
  const candidates = triggers.filter((t) => t.dynamicModule === asset.facadeModuleId);
  if (candidates.length === 0) return null;
  // 同一模块只被一个点击触发时直接返回；多触发点的只按入口筛
  const entryTriggers = candidates.filter((t) => t.entry === capture.entryId);
  return entryTriggers[0] || candidates[0] || null;
}

export function moduleChunkId(assetIndex, moduleId) {
  for (const chunk of assetIndex.chunks.values()) {
    if (chunk.modules.some((m) => m.id === moduleId)) return chunk.file;
  }
  return null;
}

export function chunkModuleComponents(chunk, projectRoot = '') {
  return chunk.modules
    .filter((m) => !m.id.startsWith('\0'))
    .map((m) => ({
      id: m.id,
      display: m.id.replace(/^.*?\/src\//, 'src/'),
      originalBytes: m.originalLength || 0,
      renderedBytes: m.renderedLength || 0,
    }))
    .sort((a, b) => b.renderedBytes - a.renderedBytes);
}

// 依据静态 import / 动态 import 关系，说明某包“从入口到目标”的依赖依据
function chunkDisplay(chunk) {
  if (!chunk) return '—';
  if (chunk.facadeModuleId) return chunk.facadeModuleId.split('/').pop();
  const file = chunk.file || '';
  const name = file.split('/').pop();
  // 去掉 Vite 的内容哈希段（形如 -AbC12345），保留原文件名
  return name.replace(/-[A-Za-z0-9_-]{8}\.(js|css)$/, '.$1');
}

export function dependencyChain(assetIndex, entryChunkFile, targetChunkFile, triggers, capture) {
  const chunks = assetIndex.chunks;
  const entryChunk = chunks.get(entryChunkFile);
  const target = chunks.get(targetChunkFile);
  if (!target) return null;
  const entryLabel = chunkDisplay(entryChunk);
  if (targetChunkFile === entryChunkFile) {
    return {
      kind: 'entry',
      target: targetChunkFile,
      origin: entryChunkFile,
      hops: [{ kind: 'chunk', label: entryLabel, node: entryChunkFile }],
    };
  }

  const trigger = findTrigger(target, assetIndex, capture);
  if (trigger) {
    const source = trigger.file?.path || null;
    return {
      kind: 'dynamic',
      target: targetChunkFile,
      origin: entryChunkFile,
      trigger,
      hops: [
        { kind: 'chunk', label: entryLabel, node: entryChunkFile },
        { kind: 'source', label: source ? `${source}:${trigger.file.line}` : trigger.label, node: source, via: '页内触发' },
        { kind: 'chunk', label: chunkDisplay(target), node: targetChunkFile, via: 'dynamic import' },
      ],
    };
  }

  if (!target.isEntry && target.facadeModuleId) {
    // 异步入口但触发器未登记：按动态 import 父包说明
    const parent = [...chunks.values()].find((c) => c.dynamicImports.includes(targetChunkFile));
    if (parent) {
      return {
        kind: 'dynamic-unmapped',
        target: targetChunkFile,
        origin: entryChunkFile,
        hops: [
          { kind: 'chunk', label: entryLabel, node: entryChunkFile },
          { kind: 'chunk', label: chunkDisplay(parent), node: parent.file, via: 'dynamic import' },
          { kind: 'chunk', label: chunkDisplay(target), node: targetChunkFile },
        ],
      };
    }
  }

  const parents = new Map();
  for (const chunk of chunks.values()) {
    for (const dep of chunk.imports) {
      if (!parents.has(dep)) parents.set(dep, []);
      parents.get(dep).push(chunk.file);
    }
  }
  const queue = [{ node: targetChunkFile, trail: [] }];
  const seen = new Set();
  while (queue.length) {
    const cur = queue.shift();
    if (seen.has(cur.node)) continue;
    seen.add(cur.node);
    for (const from of parents.get(cur.node) || []) {
      const hop = { kind: 'chunk', label: chunkDisplay(chunks.get(from)), node: from, via: from === entryChunkFile ? null : 'static import' };
      const trail = [...cur.trail, hop];
      if (from === entryChunkFile) {
        return {
          kind: 'static',
          target: targetChunkFile,
          origin: entryChunkFile,
          hops: [
            ...trail,
            { kind: 'chunk', label: chunkDisplay(target), node: targetChunkFile, via: 'static import' },
          ],
        };
      }
      queue.push({ node: from, trail });
    }
  }
  return null;
}

export { chunkDisplay };

export function chunkState(assetIndex, chunkFile) {
  const chunk = assetIndex.chunks.get(chunkFile);
  if (!chunk) return 'unmapped';
  return chunk.kind;
}
