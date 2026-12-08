import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  buildAssetIndex, resolveAsset, parseHtmlRefs, inferRequester, findTrigger,
  moduleChunkId, chunkModuleComponents, dependencyChain, normPath,
} from './model.mjs';
import { chunkKindLabel, fileLabel, fmtBytes, fmtPct, shortHash } from './lib.mjs';

const ROOT = process.cwd();
const BUILDS = path.join(ROOT, 'builds');
const CAPTURES = path.join(ROOT, 'captures');

async function readJson(p) {
  return JSON.parse(await fs.readFile(p, 'utf8'));
}

async function readText(p) {
  try { return await fs.readFile(p, 'utf8'); } catch { return null; }
}

async function loadVariant(id) {
  const meta = await readJson(path.join(BUILDS, id, 'build-meta.json'));
  const assetIndex = buildAssetIndex(meta);
  return { id, meta, assetIndex };
}

async function loadCapture(id) {
  return readJson(path.join(CAPTURES, `${id}.json`));
}

function hashBuffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// 传输大小：优先取服务器声明的 content-length（gzip 后的线上字节），否则退回 CDP 的 encodedDataLength
function contentLength(req) {
  const headers = req.responseHeaders || {};
  const key = Object.keys(headers).find((k) => k.toLowerCase() === 'content-length');
  const value = key ? Number(headers[key]) : NaN;
  return Number.isFinite(value) ? value : null;
}
function transferOf(req) {
  return contentLength(req) ?? req.encodedDataLength ?? req.bodyBytes ?? 0;
}
function transferSource(req) {
  return contentLength(req) !== null ? 'content-length' : 'encodedDataLength';
}

async function shaFile(p) {
  try { return hashBuffer(await fs.readFile(p)); } catch { return null; }
}

async function analyzeCapture(capture, variant) {
  const { assetIndex, meta } = variant;
  const htmlPath = path.join(BUILDS, variant.id, 'site', capture.entryHtml);
  const htmlText = await readText(htmlPath);
  const htmlRefs = htmlText ? parseHtmlRefs(htmlText) : [];
  const entryChunk = [...assetIndex.chunks.values()].find((c) => c.facadeModuleId === capture.entryHtml);
  const entryChunkFile = entryChunk ? entryChunk.file : null;

  const rows = [];
  const unknown = [];
  for (const req of capture.requests) {
    const asset = resolveAsset(assetIndex, req.path);
    if (!asset) {
      unknown.push({ path: req.path, status: req.status, resourceType: req.resourceType, bytes: req.bodyBytes || req.encodedDataLength || 0 });
      rows.push({
        requestId: req.requestId,
        sequence: req.sequence,
        path: req.path,
        url: req.url,
        resourceType: req.resourceType,
        status: req.status,
        onDisk: null,
        requested: true,
        transferBytes: req.bodyBytes || req.encodedDataLength || 0,
        encodedBytes: req.encodedDataLength ?? 0,
        decodedBytes: req.bodyBytes ?? null,
        bodySha256: req.bodySha256,
        kind: 'unmapped',
        kindLabel: '不在构建产物里',
        requester: inferRequester(req, assetIndex, htmlRefs, entryChunkFile),
      cssOwner,
        chain: null,
        isDoc: req.resourceType === 'Document',
        hasDiskCopy: false,
        external: !req.path.startsWith('/'),
        startMs: req.startMs,
        endMs: req.endMs,
      });
      continue;
    }
    const isDoc = req.resourceType === 'Document';
    const onDisk = !asset.htmlFacade;
    const kind = asset.kind;
    const trigger = kind === 'async' ? findTrigger(asset, assetIndex, capture) : null;
    let chain = dependencyChain(assetIndex, entryChunkFile, asset.file, assetIndex.triggers, capture);
    let cssOwner = null;
    if (kind === 'css' && !chain) {
      const owner = [...assetIndex.chunks.values()].find((c) => (c.css || []).includes(asset.file));
      // CSS 资源没有 facadeModuleId，不能走 findTrigger
      if (owner) {
        cssOwner = owner.file;
        chain = dependencyChain(assetIndex, entryChunkFile, owner.file, assetIndex.triggers, capture);
        if (chain) {
          chain = { ...chain, target: asset.file, cssOwner: owner.file, hops: [...chain.hops, { node: asset.file, kind: 'asset', label: '样式表', via: '同包样式' }] };
        }
      }
    }
    const requester = inferRequester(req, assetIndex, htmlRefs, entryChunkFile);
    // 静态共用包：虽然不是入口，但被多个入口引用的共享 chunk
    rows.push({
      requestId: req.requestId,
      sequence: req.sequence,
      path: req.path,
      url: req.url,
      resourceType: req.resourceType,
      status: req.status,
      onDisk,
      requested: true,
      transferBytes: transferOf(req),
      bodyBytes: req.bodyBytes ?? null,
      encodedBytes: req.encodedDataLength ?? 0,
      transferSource: transferSource(req),
      bodySha256: req.bodySha256,
      kind,
      kindLabel: isDoc ? '页面文档' : chunkKindLabel(kind),
      size: asset.size ?? asset.bytes ?? 0,
      gzipSize: asset.gzipSize ?? null,
      expandedBytes: asset.expandedBytes ?? null,
      sha256: asset.sha256 ?? null,
      moduleCount: asset.modules?.length ?? 0,
      isEntry: !!asset.isEntry,
      requester,
      chain,
      trigger,
      isDoc,
      hasDiskCopy: onDisk,
      startMs: req.startMs,
      endMs: req.endMs,
      fromDiskCache: req.fromDiskCache,
      failed: req.failed,
      errorText: req.errorText,
      bodyMatchesDisk: req.bodySha256 && asset.sha256 ? req.bodySha256 === asset.sha256 : null,
      initiator: req.initiator,
      initiatorUrl: req.initiatorUrl,
      initiatorLine: req.initiatorLine,
    });
  }

  // 传输成本：同一路径只计一次；分步骤归属
  const clickStep = capture.steps.find((s) => s.type === 'click');
  const clickMs = clickStep?.atMs ?? null;
  const dedupe = [];
  const byPath = new Map();
  for (const row of rows) {
    if (row.isDoc) continue;
    if (byPath.has(row.path)) {
      byPath.get(row.path).references += 1;
      byPath.get(row.path).requestCount += 1;
      continue;
    }
    const record = { ...row, references: 1, requestCount: 1 };
    byPath.set(row.path, record);
    dedupe.push(record);
  }
  // 引用处：HTML 直接引用 + 本次已加载的包静态 import + 指向它的动态触发
  for (const row of dedupe) {
    if (row.cssOwner) {
      row.references = 1;
      continue;
    }
    const target = normPath(row.path);
    let refs = htmlRefs.filter((r) => r.href === target).length;
    for (const other of dedupe) {
      const chunk = assetIndex.chunks.get(normPath(other.path));
      if (!chunk) continue;
      if (chunk.imports.includes(target)) refs += 1;
    }
    for (const t of assetIndex.triggers) {
      if (t.entry === capture.entryId && t.dynamicModule && row.path.includes(t.dynamicModule.split('/').pop().split('.')[0])) refs += 1;
    }
    row.references = Math.max(refs, 1);
  }
  // 若按“每处引用各下载一次”计费会是多少（仅用于对照，不代表浏览器真实行为）
  const naiveTransfer = dedupe.reduce((s, r) => s + (r.transferBytes || 0) * (r.references || 1), 0);
  let transferTotal = dedupe.reduce((s, r) => s + (r.transferBytes || 0), 0);
  let expandedTotal = dedupe.reduce((s, r) => s + (r.expandedBytes || 0), 0);
  let gzipTotal = dedupe.reduce((s, r) => s + (r.gzipSize || 0), 0);

  // 阶段归属：点击前 / 点击后
  const stages = {};
  for (const row of dedupe) {
    const afterClick = clickMs !== null && row.startMs !== null && row.startMs >= clickMs;
    const key = clickMs === null ? 'load' : afterClick ? 'after-click' : 'load';
    stages[key] = stages[key] || { bytes: 0, count: 0, expanded: 0, items: [] };
    stages[key].bytes += row.transferBytes || 0;
    stages[key].expanded += row.expandedBytes || 0;
    stages[key].count += 1;
    stages[key].items.push(row.path);
  }

  const components = [];
  for (const row of dedupe) {
    const chunk = row.path ? assetIndex.chunks.get(row.path.replace(/^\.?\//, '')) : null;
    if (!chunk) continue;
    for (const comp of chunkModuleComponents(chunk)) {
      components.push({ chunk: row.path, ...comp });
    }
  }

  return {
    captureId: capture.id,
    variantId: variant.id,
    entryId: capture.entryId,
    entryLabel: capture.entryLabel,
    entryHtml: capture.entryHtml,
    url: capture.url,
    capturedAt: capture.capturedAt,
    chrome: capture.chrome || null,
    pathId: capture.pathId,
    pathLabel: capture.pathLabel,
    finalState: capture.finalState,
    steps: capture.steps,
    exceptions: capture.exceptions,
    screenshot: capture.screenshot,
    entryChunkFile,
    htmlRefs,
    rows,
    dedupe,
    unknown,
    stages,
    totals: {
      requests: rows.length,
      deduped: dedupe.length,
      transferTotal,
      naiveTransfer,
      dedupeSaved: Math.max(0, naiveTransfer - transferTotal),
      expandedTotal,
      gzipTotal,
      wireEncodedTotal: dedupe.reduce((s, r) => s + (r.transferBytes || 0), 0),
      bodyTotal: dedupe.reduce((s, r) => s + (r.bodyBytes || 0), 0),
      onDiskBytes: [...assetIndex.chunks.values()].reduce((s, c) => s + (c.size || 0), 0) + [...assetIndex.assets.values()].reduce((s, a) => s + (a.bytes || 0), 0),
    },
    components,
    replay: buildReplay(capture, assetIndex, entryChunkFile),
    inventory: buildInventory(capture, assetIndex, rows, entryChunkFile),
  };
}

// 磁盘库存：构建产物里有的每个包，与本段访问是否真的下载对照
function buildInventory(capture, assetIndex, rows, entryChunkFile) {
  const downloaded = new Map();
  for (const row of rows) {
    if (row.isDoc) continue;
    const key = row.path.replace(/^\.?\//, '');
    downloaded.set(key, row);
  }
  const items = [];
  for (const chunk of assetIndex.chunks.values()) {
    const hit = downloaded.get(chunk.file);
    items.push({
      file: chunk.file,
      kind: chunk.kind,
      kindLabel: chunkKindLabel(chunk.kind),
      onDiskBytes: chunk.size,
      gzipBytes: chunk.gzipSize,
      expandedBytes: chunk.expandedBytes,
      sha256: chunk.sha256,
      modules: chunkModuleComponents(chunk).map((c) => c.id),
      downloaded: !!hit,
      transferBytes: hit ? hit.transferBytes : 0,
      requester: hit ? hit.requester.label : null,
      references: hit ? hit.references : 0,
      isEntry: chunk.isEntry,
    });
  }
  for (const asset of assetIndex.assets.values()) {
    const hit = downloaded.get(asset.file);
    items.push({
      file: asset.file,
      kind: 'css',
      kindLabel: '样式表',
      onDiskBytes: asset.bytes,
      gzipBytes: asset.gzipSize ?? null,
      expandedBytes: asset.bytes,
      sha256: asset.sha256,
      modules: [],
      downloaded: !!hit,
      transferBytes: hit ? hit.transferBytes : 0,
      requester: hit ? hit.requester.label : null,
      references: hit ? hit.references : 0,
      isEntry: false,
    });
  }
  return items.sort((x, y) => (y.downloaded - x.downloaded) || x.file.localeCompare(y.file));
}

// 可重放证据：按时间顺序的记录 + 每条的 CDP 发起依据，导出为 HAR 兼容结构
function buildReplay(capture, assetIndex, entryChunkFile) {
  const startedAt = capture.requests.find((r) => r.resourceType === 'Document')?.startedWall ?? null;
  return capture.requests.map((req) => {
    const asset = resolveAsset(assetIndex, req.path);
    return {
      requestId: req.requestId,
      sequence: req.sequence,
      path: req.path,
      atMs: req.startMs,
      endMs: req.endMs,
      startedWall: req.startedWall ? req.startedWall : null,
      method: 'GET',
      url: req.url,
      status: req.status,
      mimeType: req.mimeType,
      resourceType: req.resourceType,
      initiator: req.initiator,
      initiatorUrl: req.initiatorUrl,
      initiatorLine: req.initiatorLine,
      encodedBytes: req.encodedDataLength,
      bodyBytes: req.bodyBytes,
      bodySha256: req.bodySha256,
      chunkFile: asset && !asset.htmlFacade ? asset.file : null,
      fromDiskCache: req.fromDiskCache,
      error: req.failed ? req.errorText : null,
    };
  });
}

function projectModules(chunk) {
  return chunk.modules
    .filter((m) => !m.id.startsWith('\0') && !m.id.startsWith('node_modules/') && !/\.html$/.test(m.id))
    .map((m) => `${m.id}#${m.codeSha256 || `len${m.renderedLength}`}`);
}

function normalizedSources(meta) {
  return new Map((meta.sources || []).map((s) => [s.path, s.sha256]));
}

// 源码改名映射：内容哈希相同的两个路径视为同一份源码
function detectSourceRenames(a, b) {
  const sourceA = normalizedSources(a.meta);
  const sourceB = normalizedSources(b.meta);
  const hashToPath = new Map([...sourceA.entries()].map(([p, h]) => [h, p]));
  const renamed = [];
  for (const [path, hash] of sourceB) {
    if (sourceA.has(path)) continue;
    if (hashToPath.has(hash)) renamed.push({ beforePath: hashToPath.get(hash), afterPath: path });
  }
  return renamed;
}

function moduleIds(chunk, normalize) {
  return chunk.modules
    .filter((m) => !m.id.startsWith('\0') && !m.id.startsWith('node_modules/') && !/\.html$/.test(m.id))
    .map((m) => normalize(m.id))
    .sort();
}

function moduleFingerprint(chunk, normalize) {
  return chunk.modules
    .filter((m) => !m.id.startsWith('\0') && !m.id.startsWith('node_modules/'))
    .map((m) => `${normalize(m.id)}#${m.codeSha256 || `len${m.renderedLength}`}`)
    .sort();
}

function buildCompare(a, b) {
  const sourceRenamed = detectSourceRenames(a, b);
  const renameMap = new Map(sourceRenamed.map((r) => [r.afterPath, r.beforePath]));
  const normalize = (id) => renameMap.get(id) || id;

  const usedA = new Set();
  const usedB = new Set();
  const items = [];

  const pairKeyA = new Map();
  for (const chunkA of a.assetIndex.chunks.values()) {
    pairKeyA.set(moduleIds(chunkA, normalize).join('|'), chunkA);
  }
  // 先按“归一化后的模块集合”配对，认得出改名后的同一个包
  for (const chunkB of b.assetIndex.chunks.values()) {
    const key = moduleIds(chunkB, normalize).join('|');
    const chunkA = pairKeyA.get(key) && !usedA.has(pairKeyA.get(key).file) ? pairKeyA.get(key) : null;
    if (!chunkA) continue;
    usedA.add(chunkA.file);
    usedB.add(chunkB.file);
    const renamed = chunkA.file !== chunkB.file;
    const codeSame = moduleFingerprint(chunkA, normalize).every((v, i) => v === moduleFingerprint(chunkB, normalize)[i]);
    items.push({
      status: renamed ? 'renamed' : 'same',
      beforeFile: chunkA.file,
      afterFile: chunkB.file,
      kind: chunkB.kind,
      modules: moduleIds(chunkB, normalize),
      size: chunkB.size,
      sizeBefore: chunkA.size,
      expandedBytes: chunkB.expandedBytes,
      codeSame,
      draft: false,
      note: renamed
        ? (codeSame ? '文件名变了，模块集合与代码哈希一致' : '文件名变了，模块集合一致；模块源码有改动')
        : '文件名与模块集合均未变',
    });
  }
  for (const chunkB of b.assetIndex.chunks.values()) {
    if (usedB.has(chunkB.file)) continue;
    items.push({ status: 'added', beforeFile: null, afterFile: chunkB.file, kind: chunkB.kind, modules: moduleIds(chunkB, normalize), size: chunkB.size, expandedBytes: chunkB.expandedBytes, draft: true, note: '修好构建新增的包' });
  }
  for (const chunkA of a.assetIndex.chunks.values()) {
    if (usedA.has(chunkA.file)) continue;
    items.push({ status: 'removed', beforeFile: chunkA.file, afterFile: null, kind: chunkA.kind, modules: moduleIds(chunkA, normalize), size: chunkA.size, expandedBytes: chunkA.expandedBytes, draft: false, note: '' });
  }

  // 源码层：新增 / 删除 / 改名 / 修改
  const sourceA = normalizedSources(a.meta);
  const sourceB = normalizedSources(b.meta);
  const sourceAdded = [];
  const sourceRemoved = [];
  const renamedAfter = new Set(sourceRenamed.map((r) => r.afterPath));
  for (const [path, hash] of sourceB) {
    if (sourceA.has(path)) {
      if (sourceA.get(path) !== hash) sourceAdded.push({ path, kind: 'modified' });
      continue;
    }
    if (sourceRenamed.some((r) => r.afterPath === path)) continue;
    sourceAdded.push({ path, kind: 'new' });
  }
  for (const [path, hash] of sourceA) {
    if (sourceB.has(path)) continue;
    if (sourceRenamed.some((r) => r.beforePath === path)) continue;
    sourceRemoved.push({ path, kind: 'deleted' });
  }

  // 真正新增的依赖：模块集合里新出现、且不是源码改名的那些
  const modulesBefore = new Set();
  for (const chunk of a.assetIndex.chunks.values()) for (const m of chunk.modules) if (!m.id.startsWith('\0')) modulesBefore.add(m.id);
  const addedModules = [];
  for (const chunk of b.assetIndex.chunks.values()) {
    for (const m of chunk.modules) {
      if (m.id.startsWith('\0') || /\.html$/.test(m.id)) continue;
      if (modulesBefore.has(m.id)) continue;
      if (renamedAfter.has(m.id)) continue;
      if (!m.codeSha256 && codeBefore.has(m.renderedLength)) continue;
      const trigger = (b.meta.triggers || []).find((t) => t.dynamicModule === m.id) || null;
      addedModules.push({
        id: m.id, chunk: chunk.file, kind: chunk.kind, kindLabel: chunkKindLabel(chunk.kind),
        trigger: trigger ? { id: trigger.id, label: trigger.label, file: trigger.file, entry: trigger.entry } : null,
      });
    }
  }

  const newTriggers = (b.meta.triggers || []).filter((t) => !(a.meta.triggers || []).some((x) => x.id === t.id));

  return {
    items,
    addedModules,
    newTriggers,
    sourceRenamed,
    sourceAdded,
    sourceRemoved,
    summary: {
      added: items.filter((i) => i.status === 'added').length,
      removed: items.filter((i) => i.status === 'removed').length,
      renamed: items.filter((i) => i.status === 'renamed').length,
      same: items.filter((i) => i.status === 'same').length,
    },
  };
}

// 构建报表说的“共用”：哪些入口包引用同一个共享包，以及样本里各段访问是否真的取它
function detectSharedUsage(variants) {
  const out = [];
  const capturesList = capturesCache;
  for (const variant of Object.values(variants)) {
    const entries = [...variant.assetIndex.chunks.values()].filter((c) => c.isEntry);
    for (const chunk of variant.assetIndex.chunks.values()) {
      if (chunk.isEntry) continue;
      const importedBy = entries.filter((entry) => {
        if (entry.imports.includes(chunk.file)) return true;
        return entry.imports.some((dep) => {
          const mid = variant.assetIndex.chunks.get(dep);
          return mid && mid.imports.includes(chunk.file);
        });
      });
      if (importedBy.length < 2) continue;
      const hits = capturesList(variant.id)
        .filter((c) => c.dedupe.some((r) => r.path === `/${chunk.file}`))
        .map((c) => c.pathId);
      out.push({
        variantId: variant.id,
        file: chunk.file,
        kind: chunk.kind,
        kindLabel: chunkKindLabel(chunk.kind),
        entries: importedBy.map((e) => ({ file: e.file, html: e.facadeModuleId })),
        size: chunk.size,
        expandedBytes: chunk.expandedBytes,
        hits,
      });
    }
  }
  return out;
}

// 在分析前先登记 capture 结果，供共享分析查询“哪些路径真的下载了它”
let capturesCache = () => [];
function registerCaptures(list) { capturesCache = (variantId) => list.filter((c) => c.variantId === variantId); }

function detectSameNameModules(variant) {
  const basenames = new Map();
  for (const chunk of variant.assetIndex.chunks.values()) {
    for (const m of chunk.modules) {
      if (m.id.startsWith('\0') || m.id.startsWith('node_modules/')) continue;
      const base = m.id.split('/').pop();
      if (!basenames.has(base)) basenames.set(base, []);
      basenames.get(base).push({ id: m.id, chunk: chunk.file, kind: chunk.kind, bytes: m.originalLength || 0, sha256: m.codeSha256 || null });
    }
  }
  return [...basenames.entries()]
    .filter(([, entries]) => entries.length > 1)
    .map(([basename, entries]) => ({
      basename,
      entries,
      identical: entries.every((e) => e.sha256 === entries[0].sha256),
      entryChunks: [...new Set(entries.map((e) => e.chunk))],
    }))
    .sort((a, b) => b.entries.length - a.entries.length);
}

async function main() {
  const variants = { broken: await loadVariant('broken'), fixed: await loadVariant('fixed') };
  const index = await readJson(path.join(CAPTURES, 'index.json'));
  const captureFiles = await fs.readdir(CAPTURES);
  const captureIds = captureFiles.filter((f) => f.endsWith('.json') && f !== 'index.json').map((f) => f.replace(/\.json$/, ''));
  const captures = [];
  for (const id of captureIds) {
    const capture = await loadCapture(id);
    const variant = variants[capture.variant];
    captures.push(await analyzeCapture(capture, variant));
  }
  captures.sort((x, y) => {
    const order = { broken: 0, fixed: 1 };
    if (order[x.variantId] !== order[y.variantId]) return order[x.variantId] - order[y.variantId];
    return x.captureId.localeCompare(y.captureId);
  });

  registerCaptures(captures);
  const compare = buildCompare(variants.broken, variants.fixed);
  const sameName = detectSameNameModules(variants.fixed);
  const sharedAnalysis = detectSharedUsage(variants);
  const variantsOut = Object.values(variants).map((v) => ({
    id: v.id,
    label: v.meta.label,
    note: v.meta.note,
    builtAt: v.meta.builtAt,
    generatedAt: v.meta.generatedAt,
    chunkCount: v.assetIndex.chunks.size,
    assetCount: v.assetIndex.assets.size,
    diskBytes: [...v.assetIndex.chunks.values()].reduce((s, c) => s + (c.size || 0), 0) + [...v.assetIndex.assets.values()].reduce((s, a) => s + (a.bytes || 0), 0),
    chunks: [...v.assetIndex.chunks.values()].map((c) => ({
      file: c.file,
      kind: c.kind,
      kindLabel: chunkKindLabel(c.kind),
      size: c.size,
      gzipSize: c.gzipSize,
      expandedBytes: c.expandedBytes,
      sha256: c.sha256,
      isEntry: c.isEntry,
      facadeModuleId: c.facadeModuleId,
      modules: chunkModuleComponents(c),
      imports: c.imports,
      dynamicImports: c.dynamicImports,
    })),
    assets: [...v.assetIndex.assets.values()].map((a) => ({ ...a, kind: 'css', kindLabel: '样式表' })),
    triggers: v.meta.triggers,
  }));

  const out = {
    generatedAt: new Date().toISOString(),
    chrome: index.chrome,
    origin: index.origin,
    variants: variantsOut,
    captures,
    compare,
    sameName,
    sharedAnalysis,
    entries: [
      { id: 'home', label: '首页', html: 'index.html' },
      { id: 'materials', label: '材料说明', html: 'materials.html' },
      { id: 'guides', label: '巡检图解', html: 'guides.html' },
    ],
    paths: captureIds
      .filter((id) => id.startsWith('fixed-'))
      .map((id) => {
        const c = captures.find((x) => x.captureId === id);
        return { id: c.pathId, label: c.pathLabel, entryId: c.entryId };
      }),
  };
  await fs.writeFile(path.join(ROOT, 'ledger', 'ledger-data.json'), JSON.stringify(out, null, 2));
  console.log(`ledger data: ${captures.length} captures, ${compare.items.length} compare items, ${compare.addedModules.length} added modules`);
}

main().catch((error) => { console.error(error); process.exit(1); });
