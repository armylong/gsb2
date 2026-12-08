import { defineConfig } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

// BUOY_VARIANT 决定「同一份业务源码」如何被装进生产包：
//   ref   —— 参考版：所有功能静态 import 进主入口，打开页面即全部载入；
//   split —— 拆分版：一级页（录入）静态载入，二级页（导入/复核）走动态 import。
// 两版共用 src/ 下完全相同的业务代码，仅入口装配方式不同。
const variant = process.env.BUOY_VARIANT;
if (!['ref', 'split'].includes(variant)) {
  throw new Error('请设置 BUOY_VARIANT=ref 或 BUOY_VARIANT=split');
}

const root = path.dirname(fileURLToPath(import.meta.url));
const abs = (p) => path.resolve(root, p);

// 构建期把 chunk 结构写进产物目录，供报告回查。
// 注意 Vite 8/rolldown 的 chunk.modules 元信息为空，模块归属以 .map 的 sources 为准。
function buildManifest() {
  return {
    name: 'buoy-build-manifest',
    apply: 'build',
    generateBundle(_options, bundle) {
      const chunks = [];
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type !== 'chunk') continue;
        chunks.push({
          fileName,
          isEntry: item.isEntry,
          isDynamicEntry: item.isDynamicEntry,
          imports: item.imports,
          dynamicImports: item.dynamicImports,
          sizeBytes: Buffer.byteLength(item.code, 'utf8'),
        });
      }
      this.emitFile({
        type: 'asset',
        fileName: 'build-manifest.json',
        source: JSON.stringify({ variant, generatedAt: new Date().toISOString(), chunks }, null, 2),
      });
    },
  };
}

// 入口装配层。两版导出相同函数名，调用方无差别。
function loaderPlugin() {
  const virtualId = 'virtual:buoy-loader';
  const entryPath = JSON.stringify(abs('src/entry/index.js'));
  const secondaryPath = JSON.stringify(abs('src/secondary/index.js'));
  return {
    name: 'buoy-loader',
    resolveId(id) {
      if (id === virtualId) return '\0' + virtualId;
    },
    load(id) {
      if (id !== '\0' + virtualId) return;
      // TODO(ref): 参考版把二级页描述符也放进启动路径，便于「一次构建、两版共用」。
      if (variant === 'ref') {
        return [
          `import * as entryModule from ${entryPath};`,
          `import * as secondaryModule from ${secondaryPath};`,
          `export const loadEntry = async () => entryModule;`,
          `export const loadSecondary = async () => secondaryModule;`,
        ].join('\n');
      }
      return [
        `export const loadEntry = () => import(${entryPath});`,
        `export const loadSecondary = () => import(${secondaryPath});`,
      ].join('\n');
    },
  };
}

export default defineConfig({
  root,
  build: {
    outDir: `dist/${variant}`,
    emptyOutDir: true,
    sourcemap: true,
    minify: false,
    target: 'es2022',
  },
  plugins: [loaderPlugin(), buildManifest()],
});
