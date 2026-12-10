import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { copyLegacyDependencyResidual, listBuildOutputs } from '../shared/plugins';

const scenarioDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scenarioDir, '../..');
const outDir = path.join(repoRoot, 'dist/scenarios/04-dep-residual');
const scenarioId = '04-dep-residual';

/**
 * 场景 04 · 依赖残留与本机路径泄漏
 * 泄漏根因：
 *   业务自身不生成 sourcemap（sourcemap: false），但保修查询页引用了遗留第三方包
 *   @med/legacy-widget；该包发布产物中带有 legacy-widget.js.map，
 *   且其 map.sources 是构建工程师机器上的绝对路径
 *   （/Users/zhangzelong/works/.../packages/legacy-med-widget/src/widget.ts）。
 *   copyLegacyDependencyResidual 插件在构建后把整个 vendor dist 拷入
 *   assets/vendor/legacy-widget/，模拟“依赖源码映射残留在公开静态目录”的事故。
 * 审计器据此命中 SM_DEPENDENCY_MAP_RESIDUAL + SM_ABSOLUTE_PATH。
 */
export default defineConfig({
  root: repoRoot,
  envDir: scenarioDir,
  define: {
    __SCENARIO_ID__: JSON.stringify(scenarioId),
    __SCENARIO_TITLE__: JSON.stringify('场景 04 · 依赖残留与本机路径泄漏'),
  },
  build: {
    outDir,
    emptyOutDir: true,
    // 业务包本身不产映射（对照：泄漏完全来自残留的第三方依赖映射）
    sourcemap: false,
    target: 'es2019',
    chunkSizeWarningLimit: 4000,
  },
  plugins: [
    // 【泄漏根因】把含 source map 与绝对路径 sources 的遗留依赖产物拷入发布目录
    copyLegacyDependencyResidual(repoRoot, outDir),
    listBuildOutputs(outDir),
  ],
});
