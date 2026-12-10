import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { stripSourceMappingUrlComments, listBuildOutputs } from '../shared/plugins';

const scenarioDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scenarioDir, '../..');
const outDir = path.join(repoRoot, 'dist/scenarios/03-header-map');
const scenarioId = '03-header-map';

/**
 * 场景 03 · 响应头隐式指向映射
 * 泄漏根因链（两处配置/部署共同造成）：
 *   1) build.sourcemap = true 仍生成公开可下载的 .map；
 *   2) stripSourceMappingUrlComments 插件把 JS 内的 sourceMappingURL 注释剥掉，
 *      造成“脚本里没有映射引用”的假象；
 *   3) 巡检服务器 tools/serve-dist.ts --profile source-map-header
 *      对每个 .js 响应附加 SourceMap / X-SourceMap 响应头，隐式告知映射地址。
 * 真实浏览器网络流量审计（CDP）会捕获该响应头并继续拉取映射验证。
 */
export default defineConfig({
  root: repoRoot,
  envDir: scenarioDir,
  define: {
    __SCENARIO_ID__: JSON.stringify(scenarioId),
    __SCENARIO_TITLE__: JSON.stringify('场景 03 · 响应头隐式指向映射'),
  },
  build: {
    outDir,
    emptyOutDir: true,
    // 【泄漏根因-1】仍然生成外部映射文件
    sourcemap: true,
    target: 'es2019',
    chunkSizeWarningLimit: 4000,
  },
  plugins: [
    // 【泄漏根因-2】剥除脚本内引用注释（但保留 .map 文件）
    stripSourceMappingUrlComments(outDir),
    listBuildOutputs(outDir),
  ],
});
