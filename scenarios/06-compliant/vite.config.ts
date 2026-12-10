import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { listBuildOutputs } from '../shared/plugins';

const scenarioDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scenarioDir, '../..');
const outDir = path.join(repoRoot, 'dist/scenarios/06-compliant');
const scenarioId = '06-compliant';

/**
 * 场景 06 · 严格隔离的生产合规版（目标基线）
 * 合规措施：
 *   1) build.sourcemap = 'hidden'：仍生成高质量 .map 供内部排障，
 *      但 Vite 不会在 JS 中追加任何 sourceMappingURL 引用；
 *   2) 构建后由 tools/finalize-internal-maps.ts 把 *.map 全部移出 dist，
 *      归档到仓库内 internal-maps/06-compliant/（离线、单独保管、禁止部署），
 *      并生成 manifest；
 *   3) 本场景 .env 不含任何密钥类变量；
 *   4) 巡检服务器使用 --profile strict 下发安全响应头且不提供任何 .map。
 * 结果：浏览器产物中零映射引用 / 零源码片段 / 零密钥；
 *      离线堆栈还原工具用 internal-maps 中的映射可把压缩堆栈 100% 还原到 TS 行列。
 */
export default defineConfig({
  root: repoRoot,
  envDir: scenarioDir,
  define: {
    __SCENARIO_ID__: JSON.stringify(scenarioId),
    __SCENARIO_TITLE__: JSON.stringify('场景 06 · 严格隔离的生产合规版'),
  },
  build: {
    outDir,
    emptyOutDir: true,
    // 【合规基线】hidden：产出 map 文件但不在 JS 中写入引用注释
    sourcemap: 'hidden',
    target: 'es2019',
    minify: 'esbuild',
    chunkSizeWarningLimit: 4000,
  },
  // 生产包移除 debugger（console 保留，便于售后面板输出；敏感信息由构建配置与 env 隔离保证）
  esbuild: {
    drop: ['debugger'],
  },
  plugins: [listBuildOutputs(outDir)],
});
