// 连续构建三个本地版本：
//   v1 基线
//   v2 只改介绍文案（intro.js），图例/动画/外壳保持不动
//   v3 在 v2 基础上真改图例模块（legend.js 新增一级），介绍保持 v2 的文案
// 每个版本输出到 releases/vN/，并生成带 SHA-256 与角色标注的 manifest.json。
import { build, defineConfig } from 'vite';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const releasesDir = join(root, 'releases');

const INTRO_SRC = resolve(root, 'src/shared/intro.js');
const LEGEND_SRC = resolve(root, 'src/shared/legend.js');

const PATCHES = {
  v1: null,
  v2: {
    intro: `// [v2 补丁] 只改介绍文案
export const INTRO = {
  heading: '风，从哪里来（图文修订版）',
  body: '风是大气压力差驱动的空气流动。修订版补充：海陆温差是局地风向昼夜反转的常见成因。',
  tagline: '更新提示：当前为 v2，仅介绍文案发生变化。',
};
`,
  },
  v3: {
    // v3 沿用 v2 的文案
    intro: `// [v3 补丁] 沿用 v2 的介绍文案
export const INTRO = {
  heading: '风，从哪里来（图文修订版）',
  body: '风是大气压力差驱动的空气流动。修订版补充：海陆温差是局地风向昼夜反转的常见成因。',
  tagline: '更新提示：当前为 v2，仅介绍文案发生变化。',
};
`,
    legend: `// [v3 补丁] 图例模块真实改动：新增“烈风”一级
const LEVELS = [
  { cls: 'l1', label: '无风 / 软风（0–1 级）' },
  { cls: 'l2', label: '轻风（2–3 级）' },
  { cls: 'l3', label: '和风（4–5 级）' },
  { cls: 'l4', label: '强风（6 级以上）' },
  { cls: 'l5', label: '烈风（8 级以上）· v3 新增' },
];

export function legendHTML() {
  return \`
    <section class="card" data-testid="legend">
      <h2>常用图例：风力等级</h2>
      <ul class="legend">
        \${LEVELS.map((l) => \`<li><span class="dot \${l.cls}"></span>\${l.label}</li>\`).join('')}
      </ul>
    </section>
  \`;
}
`,
  },
};

// 虚拟模块补丁：把对 intro.js / legend.js 的加载替换为补丁内容，不修改磁盘源码
function patchPlugin(patch) {
  return {
    name: 'handoff-patch',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer) return null;
      if (source.endsWith('shared/intro.js') || source.endsWith('shared/legend.js')) {
        return { id: source.endsWith('intro.js') ? INTRO_SRC : LEGEND_SRC };
      }
      return null;
    },
    load(id) {
      if (patch && id === INTRO_SRC && patch.intro) return patch.intro;
      if (patch && id === LEGEND_SRC && patch.legend) return patch.legend;
      return null;
    },
  };
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

// 根据产物文件名/来源标注角色，报告据此解释“谁变了、为什么变”
function classify(src, file) {
  const base = file.split('/').pop();
  if (base.startsWith('animation-')) return 'lazy:animation 懒加载动画块';
  if (base.startsWith('intro-')) return 'shared:intro 介绍文案块';
  if (base.startsWith('legend-')) return 'shared:legend 图例块（两条路径共用）';
  if (base.startsWith('layout-')) return 'shared:layout 外壳块（两条路径共用）';
  if (base.endsWith('.css')) return 'css:wind 样式表';
  if (src?.endsWith('wind/main.js') || (src?.endsWith('wind/index.html') && base.endsWith('.js')))
    return 'entry:wind 入口块';
  if (src?.endsWith('climate/main.js') || (src?.endsWith('climate/index.html') && base.endsWith('.js')))
    return 'entry:climate 入口块';
  if (file.endsWith('.html')) return 'html:文档（无哈希，协商缓存）';
  // Vite 的 modulepreload polyfill，两个入口共享；内容随 Vite 版本固定，预期始终可缓存。
  // 它在 manifest 里没有真实源文件（src 为 null 或 Vite 合成的 "_wind-xxxx.js"）。
  if (base.startsWith('wind-') && (src == null || src.startsWith('_')))
    return 'shared:preload 预加载垫片块（两条路径共用）';
  return 'other';
}

async function walkBuild(version) {
  const outDir = join(releasesDir, version);
  await rm(outDir, { recursive: true, force: true });
  const cfg = defineConfig({
    root: resolve(root, 'src'),
    base: './',
    logLevel: 'warn',
    plugins: [patchPlugin(PATCHES[version])],
    build: {
      outDir,
      emptyOutDir: true,
      manifest: true,
      rollupOptions: {
        input: {
          wind: resolve(root, 'src/wind/index.html'),
          climate: resolve(root, 'src/climate/index.html'),
        },
        output: {
          entryFileNames: 'assets/[name]-[hash].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
          // 让共享块的文件名自带角色，报告里无需猜测哪个哈希对应哪个模块
          manualChunks(id) {
            if (id.endsWith('shared/intro.js')) return 'intro';
            if (id.endsWith('shared/legend.js')) return 'legend';
            if (id.endsWith('shared/layout.js')) return 'layout';
            if (id.endsWith('wind/animation.js')) return 'animation';
            return undefined;
          },
        },
      },
    },
  });
  await build(cfg);
  return outDir;
}

async function makeManifest(version, outDir) {
  const viteManifest = JSON.parse(await readFile(join(outDir, '.vite/manifest.json'), 'utf8'));
  const files = new Map();

  for (const [file, meta] of Object.entries(viteManifest)) {
    const collect = (f, src, isEntry, isDynamic) => {
      if (!f || files.has(f)) return;
      files.set(f, { file: f, src, isEntry, isDynamic });
    };
    collect(meta.file, meta.src ?? file, !!meta.isEntry, false);
    for (const css of meta.css ?? []) collect(css, `${meta.src ?? file} -> ${css}`, false, false);
    for (const imp of meta.imports ?? []) {
      const child = viteManifest[imp];
      if (child) collect(child.file, child.src, !!child.isEntry, false);
    }
    for (const dyn of meta.dynamicImports ?? []) {
      const child = viteManifest[dyn];
      if (child) collect(child.file, child.src, false, true);
    }
  }

  const artifacts = [];
  for (const item of files.values()) {
    const abs = join(outDir, item.file);
    const buf = await readFile(abs);
    artifacts.push({
      file: item.file,
      basename: item.file.split('/').pop(),
      src: item.src,
      role: classify(item.src, item.file),
      isEntry: item.isEntry,
      isDynamic: item.isDynamic,
      bytes: buf.length,
      sha256: sha256(buf),
    });
  }

  // HTML 文档本身（无哈希，走协商缓存）
  for (const html of ['wind/index.html', 'climate/index.html']) {
    const buf = await readFile(join(outDir, html));
    artifacts.push({
      file: html,
      basename: html,
      src: html,
      role: 'html:文档（无哈希，协商缓存）',
      isEntry: false,
      isDynamic: false,
      bytes: buf.length,
      sha256: sha256(buf),
    });
  }

  artifacts.sort((a, b) => a.file.localeCompare(b.file));
  return {
    version,
    builtAt: new Date().toISOString(),
    root: 'releases/' + version,
    artifacts,
  };
}

async function main() {
  await rm(releasesDir, { recursive: true, force: true });
  await mkdir(releasesDir, { recursive: true });
  const manifests = {};
  for (const version of ['v1', 'v2', 'v3']) {
    const outDir = await walkBuild(version);
    const manifest = await makeManifest(version, outDir);
    manifests[version] = manifest;
    await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    const assetCount = (await readdir(join(outDir, 'assets'))).length;
    console.log(`[build] ${version}: ${manifest.artifacts.length} 个产物（assets/ 下 ${assetCount} 个文件）`);
  }
  await writeFile(join(releasesDir, 'manifests.json'), JSON.stringify(manifests, null, 2));
  console.log('[build] 完成 → releases/{v1,v2,v3}，汇总见 releases/manifests.json');
  // 供后续脚本以 import 方式读取绝对路径
  console.log(pathToFileURL(join(releasesDir, 'manifests.json')).href);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
