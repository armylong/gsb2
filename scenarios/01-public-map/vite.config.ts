import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { listBuildOutputs } from '../shared/plugins';

// 场景目录与仓库根（本文件位于 scenarios/01-public-map/）
const scenarioDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scenarioDir, '../..');
const scenarioId = '01-public-map';

/**
 * 场景 01 · 公开映射暴露
 * 泄漏根因（审计器会定位到下面这一行）：
 *   build.sourcemap = true  → Vite/Rollup 在 assets/ 输出 *.js.map，
 *   并在 JS 末尾写入 //# sourceMappingURL=index-[hash].js.map，
 *   而 dist 目录被整体当作公开静态目录发布，映射文件任何人可直接下载。
 */
export default defineConfig({
  root: repoRoot,
  envDir: scenarioDir, // 从本目录 .env 读取（由 scripts/build-all.ts 按 registry 生成）
  define: {
    __SCENARIO_ID__: JSON.stringify(scenarioId),
    __SCENARIO_TITLE__: JSON.stringify('场景 01 · 公开映射暴露'),
  },
  build: {
    outDir: path.join(repoRoot, 'dist/scenarios/01-public-map'),
    emptyOutDir: true,
    // 【泄漏根因】生成独立外部 source map，并在产物 JS 中追加公开引用注释
    sourcemap: true,
    target: 'es2019',
    chunkSizeWarningLimit: 4000,
  },
  plugins: [listBuildOutputs(path.join(repoRoot, 'dist/scenarios/01-public-map'))],
});
