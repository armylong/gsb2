import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { listBuildOutputs } from '../shared/plugins';

const scenarioDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scenarioDir, '../..');
const scenarioId = '02-inline-map';

/**
 * 场景 02 · 内联编码映射暴露
 * 泄漏根因：
 *   build.sourcemap = 'inline' → 不产出独立 .map 文件，
 *   而是把完整 source map（含 sourcesContent 中的全部 TS 源码）
 *   以 base64 data URI 形式追加到每个 JS 末尾：
 *   //# sourceMappingURL=data:application/json;base64,<...>
 *   审计器解码 data URI 即可还原全部原始源码。
 */
export default defineConfig({
  root: repoRoot,
  envDir: scenarioDir,
  define: {
    __SCENARIO_ID__: JSON.stringify(scenarioId),
    __SCENARIO_TITLE__: JSON.stringify('场景 02 · 内联编码映射暴露'),
  },
  build: {
    outDir: path.join(repoRoot, 'dist/scenarios/02-inline-map'),
    emptyOutDir: true,
    // 【泄漏根因】映射以内联 base64 data URI 写进脚本本身
    sourcemap: 'inline',
    target: 'es2019',
    chunkSizeWarningLimit: 8000,
  },
  plugins: [listBuildOutputs(path.join(repoRoot, 'dist/scenarios/02-inline-map'))],
});
