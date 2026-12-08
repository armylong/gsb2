import { build } from 'vite';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { toBroken, renameSharedFormat, VARIANT_INFO } from '../scenario/variants.mjs';
import { TRIGGERS } from '../scenario/triggers.mjs';
import gzipSize from '../scenario/gzip-size.mjs';

const ROOT = process.cwd();
const WORK = path.join(ROOT, '.work');
const BUILD_DIR = path.join(ROOT, 'builds');

async function readSourceTree() {
  const files = {};
  const roots = ['src', 'index.html', 'materials.html', 'guides.html'];
  async function walk(abs) {
    const stat = await fs.stat(abs);
    if (stat.isDirectory()) {
      for (const entry of await fs.readdir(abs)) await walk(path.join(abs, entry));
      return;
    }
    const rel = path.relative(ROOT, abs).split(path.sep).join('/');
    files[rel] = await fs.readFile(abs, 'utf8');
  }
  for (const rel of roots) await walk(path.join(ROOT, rel));
  return files;
}

async function materialize(variant, files) {
  const dir = path.join(WORK, variant);
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  for (const [rel, code] of Object.entries(files)) {
    if (rel.endsWith('.svg')) continue;
    const target = path.join(dir, rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, code, 'utf8');
  }
  await fs.mkdir(path.join(dir, 'node_modules'), { recursive: true });
  for (const entry of await fs.readdir(path.join(ROOT, 'node_modules'))) {
    const source = path.join(ROOT, 'node_modules', entry);
    const dest = path.join(dir, 'node_modules', entry);
    try { await fs.symlink(source, dest); } catch {}
  }
  await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }, null, 2));
  return dir;
}

function normId(id) {
  if (!id) return null;
  const marker = id.indexOf('/src/');
  if (marker >= 0) return `src/${id.slice(marker + 5).split('/src/')[0]}`;
  if (id.startsWith('\0')) return id;
  if (id.includes('/node_modules/')) return `node_modules/${id.split('/node_modules/')[1]}`;
  if (/\.html$/.test(id)) return id.slice(id.lastIndexOf('/') + 1);
  return id;
}

function metaPlugin(bucket) {
  return {
    name: 'ledger-build-meta',
    async generateBundle(_, bundle) {
      const moduleGraph = {};
      for (const [file, item] of Object.entries(bundle)) {
        if (item.type === 'chunk') {
          const code = item.code ?? '';
          const moduleIds = Object.keys(item.modules).map((id) => {
            const mod = item.modules[id];
            const code = typeof mod.code === 'string' ? mod.code : null;
            return {
              id: normId(id),
              renderedLength: mod.renderedLength,
              originalLength: mod.originalLength ?? null,
              codeSha256: code ? crypto.createHash('sha256').update(code).digest('hex') : null,
            };
          });
          bucket.chunks.push({
            file,
            name: item.name,
            isEntry: item.isEntry,
            facadeModuleId: normId(item.facadeModuleId),
            imports: [...item.imports],
            dynamicImports: [...item.dynamicImports],
            css: [...(item.viteMetadata?.importedCss || [])],
            size: Buffer.byteLength(code),
            gzipSize: gzipSize(code),
            sha256: null,
            codeLength: Buffer.byteLength(code),
            moduleIds,
          });
          for (const id of moduleIds) {
            const info = this.getModuleInfo(Object.keys(item.modules).find((raw) => normId(raw) === id.id));
            if (!info) continue;
            moduleGraph[id.id] = {
              id: id.id,
              isEntry: !!info.isEntry,
              isDynamicEntry: !!info.isDynamicEntry,
              importedIds: (info.importedIds || []).map(normId),
              dynamicallyImportedIds: (info.dynamicallyImportedIds || []).map(normId),
              importers: (info.importers || []).map(normId),
              dynamicImporters: (info.dynamicImporters || []).map(normId),
              chunkFile: file,
              renderedLength: id.renderedLength,
              originalLength: id.originalLength,
              codeSha256: id.codeSha256,
            };
          }
        } else {
          const buf = Buffer.isBuffer(item.source) ? item.source : Buffer.from(String(item.source));
          bucket.assets.push({
            file,
            name: item.name,
            type: item.type,
            bytes: buf.length,
            gzipSize: gzipSize(buf),
            sha256: crypto.createHash('sha256').update(buf).digest('hex'),
            expandedBytes: buf.length,
          });
        }
      }
      bucket.moduleGraph = moduleGraph;
    },
  };
}

async function buildVariant(variant, files) {
  const dir = await materialize(variant, files);
  const outDir = path.join(BUILD_DIR, variant, 'site');
  await fs.rm(outDir, { recursive: true, force: true });
  const bucket = { chunks: [], assets: [] };
  await build({
    root: dir,
    configFile: false,
    base: './',
    logLevel: 'warn',
    publicDir: false, 
    plugins: [metaPlugin(bucket)],
    resolve: { alias: { '@shared': '/src/shared' } },
    build: {
      outDir,
      emptyOutDir: true,
      manifest: true,
      rollupOptions: {
        input: {
          home: path.join(dir, 'index.html'),
          materials: path.join(dir, 'materials.html'),
          guides: path.join(dir, 'guides.html'),
        },
      },
    },
  });

  const manifest = JSON.parse(await fs.readFile(path.join(outDir, '.vite/manifest.json'), 'utf8'));
  const sourceEdges = collectSourceEdges(files);
  for (const chunk of bucket.chunks) {
    const abs = path.join(outDir, chunk.file);
    const buf = await fs.readFile(abs);
    chunk.sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    chunk.size = buf.length;
    chunk.gzipSize = gzipSize(buf);
    chunk.modules = chunk.moduleIds;
    delete chunk.moduleIds;
    chunk.expandedBytes = chunk.modules.reduce((sum, m) => sum + (m.originalLength || 0), 0);
  }
  const sources = [];
  for (const [rel, code] of Object.entries(files)) {
    if (rel.endsWith('.svg')) continue;
    sources.push({ path: rel, sha256: crypto.createHash('sha256').update(code).digest('hex'), bytes: Buffer.byteLength(code) });
  }
  const meta = {
    variant,
    sources,
    builtAt: VARIANT_INFO[variant].builtAt,
    label: VARIANT_INFO[variant].label,
    note: VARIANT_INFO[variant].note,
    generatedAt: new Date().toISOString(),
    chunks: bucket.chunks,
    assets: bucket.assets,
    moduleGraph: bucket.moduleGraph,
    sourceEdges,
    triggers: TRIGGERS
      .filter((t) => files[t.dynamicModule])
      .map((t) => ({ ...t, file: locateFile(t.file, files, t.dynamicModule, t.entry, t) }))
      .filter((t) => t.file && t.file.line !== null),
    manifest,
  };
  await fs.mkdir(path.join(BUILD_DIR, variant), { recursive: true });
  await fs.writeFile(path.join(BUILD_DIR, variant, 'build-meta.json'), JSON.stringify(meta, null, 2));
  console.log(`built ${variant} -> ${path.relative(ROOT, outDir)}`);
}

async function main() {
  await fs.mkdir(WORK, { recursive: true });
  const fixedFiles = await readSourceTree();
  await buildVariant('broken', toBroken(fixedFiles));
  await buildVariant('fixed', renameSharedFormat(fixedFiles));
  await fs.writeFile(
    path.join(BUILD_DIR, 'variants.json'),
    JSON.stringify(VARIANT_INFO, null, 2),
  );
}

main().catch((error) => { console.error(error); process.exit(1); });

function locateFile(rel, files, dynamicModule, entryId, T = {}) {
  if (!files[rel]) return null;
  const lines = files[rel].split('\n');
  const moduleName = dynamicModule ? dynamicModule.split('/').pop() : null;
  // 优先找含该动态模块文件名的 import() 调用行
  let found = -1;
  lines.forEach((line, index) => {
    if (found >= 0) return;
    if (moduleName && line.includes('import(') && line.includes(moduleName)) found = index + 1;
    else if (!moduleName && line.includes('document.querySelector') && line.includes(entryId)) found = index + 1;
  });
  if (found < 0) {
    const search = T.search || moduleName;
    if (search) {
      lines.forEach((line, index) => {
        if (found >= 0) return;
        if (line.includes(search)) found = index + 1;
      });
    }
  }
  return { path: rel, line: found < 0 ? null : found };
}

function collectSourceEdges(files) {
  const edges = [];
  for (const [rel, code] of Object.entries(files)) {
    if (!/\.(js|mjs)$/.test(rel)) continue;
    const lines = code.split('\n');
    lines.forEach((line, index) => {
      const match = line.match(/^\s*(?:import|export)\s+(?:[\s\S]*?)\s+from\s+'([^']+)'/) ||
        line.match(/^\s*import\s+'([^']+)'/);
      if (match && match[1]) {
        edges.push({ from: rel, line: index + 1, specifier: match[1], kind: 'static', to: resolveRelative(rel, match[1]) });
      }
      const dyn = line.match(/import\(\s*'([^']+)'\s*\)/);
      if (dyn && dyn[1]) {
        edges.push({ from: rel, line: index + 1, specifier: dyn[1], kind: 'dynamic', to: resolveRelative(rel, dyn[1]) });
      }
    });
  }
  return edges;
}

function resolveRelative(from, spec) {
  if (!spec.startsWith('.')) return spec;
  const base = path.dirname(from).split(path.sep).join('/');
  let target = `${base}/${spec}`;
  target = target.replace(/^\.\//, '').replace(/^(src)\//, 'src/');
  const parts = target.split('/').filter(Boolean);
  const normalized = [];
  for (const part of parts) {
    if (part === '.') continue;
    if (part === '..') normalized.pop();
    else normalized.push(part);
  }
  if (normalized[0] === 'src') return normalized.join('/');
  return `src/${normalized.join('/')}`;
}
